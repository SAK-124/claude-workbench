use crate::app_data;
use base64::Engine;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};

const VISUAL_PROTOCOL_MAJOR: &str = "1";
const MAX_VISUAL_PACKET_BYTES: usize = 1_600_000;
const MAX_PICKER_SCRIPT_BYTES: usize = 300_000;
const MAX_SCREENSHOT_BYTES: usize = 700_000;
const MAX_SCREENSHOT_TOTAL_BYTES: usize = 1_250_000;

fn valid_workspace_id(workspace_id: &str) -> bool {
    !workspace_id.is_empty()
        && workspace_id.len() <= 80
        && workspace_id
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || character == '-')
}

#[tauri::command]
pub async fn workbench_preview_validate_cwd(
    workspace_root: String,
    cwd: String,
) -> Result<String, String> {
    let root = fs::canonicalize(workspace_root)
        .map_err(|_| "Workspace root is unavailable".to_string())?;
    let candidate = fs::canonicalize(cwd)
        .map_err(|_| "Preview working directory does not exist".to_string())?;
    if !candidate.is_dir() || !candidate.starts_with(&root) {
        return Err("Preview working directory must stay inside the active workspace".into());
    }
    Ok(candidate.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn workbench_preview_profile_dir(
    app: AppHandle,
    workspace_id: String,
) -> Result<String, String> {
    if !valid_workspace_id(&workspace_id) {
        return Err("Invalid workspace id".into());
    }
    let directory = app_data::app_data_dir(&app)?
        .join("workbench")
        .join("preview-profiles")
        .join(workspace_id);
    fs::create_dir_all(&directory)
        .map_err(|error| format!("Unable to create the preview profile: {error}"))?;
    Ok(directory.to_string_lossy().to_string())
}

fn validated_loopback_url(raw: &str) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(raw).map_err(|_| "Preview URL is invalid".to_string())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("Preview URL must use HTTP or HTTPS".into());
    }
    let Some(host) = url.host_str() else {
        return Err("Preview URL has no host".into());
    };
    if !matches!(
        host.to_ascii_lowercase().as_str(),
        "localhost" | "127.0.0.1" | "::1"
    ) {
        return Err("Preview health checks are limited to localhost".into());
    }
    Ok(url)
}

#[tauri::command]
pub async fn workbench_preview_health_check(url: String) -> Result<u16, String> {
    let url = validated_loopback_url(&url)?;
    crate::async_rt::spawn_blocking(move || {
        let client = reqwest::blocking::Client::builder()
            .danger_accept_invalid_certs(true)
            .connect_timeout(Duration::from_millis(900))
            .timeout(Duration::from_millis(1_500))
            .redirect(reqwest::redirect::Policy::limited(5))
            .build()
            .map_err(|error| error.to_string())?;
        client
            .get(url)
            .send()
            .map(|response| response.status().as_u16())
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

fn validated_preview_webview(app: &AppHandle, label: &str) -> Result<tauri::Webview, String> {
    if !label.starts_with("workbench-preview-") || label.len() > 180 {
        return Err("Invalid preview webview label".into());
    }
    app.get_webview(label)
        .ok_or_else(|| "The preview webview is no longer available".to_string())
}

#[tauri::command]
pub async fn workbench_preview_open_devtools(
    app: AppHandle,
    webview_label: String,
) -> Result<(), String> {
    validated_preview_webview(&app, &webview_label)?.open_devtools();
    Ok(())
}

#[tauri::command]
pub async fn workbench_preview_clear_site_data(
    app: AppHandle,
    webview_label: String,
) -> Result<(), String> {
    validated_preview_webview(&app, &webview_label)?
        .clear_all_browsing_data()
        .map_err(|error| format!("Unable to clear preview browsing data: {error}"))
}

#[cfg(windows)]
#[tauri::command]
pub async fn workbench_preview_capture(
    app: AppHandle,
    webview_label: String,
) -> Result<String, String> {
    use std::sync::{Arc, Mutex};
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows::core::HSTRING;

    let webview = validated_preview_webview(&app, &webview_label)?;
    let (sender, receiver) = tokio::sync::oneshot::channel::<Result<String, String>>();
    let sender = Arc::new(Mutex::new(Some(sender)));
    let callback_sender = Arc::clone(&sender);

    webview
        .with_webview(move |platform_webview| {
            let send = |result: Result<String, String>| {
                if let Ok(mut guard) = callback_sender.lock() {
                    if let Some(sender) = guard.take() {
                        let _ = sender.send(result);
                    }
                }
            };
            let result = unsafe {
                platform_webview
                    .controller()
                    .CoreWebView2()
                    .and_then(|core| {
                        let callback_sender = Arc::clone(&callback_sender);
                        core.CallDevToolsProtocolMethod(
                            &HSTRING::from("Page.captureScreenshot"),
                            &HSTRING::from(r#"{"format":"png","fromSurface":true,"captureBeyondViewport":false}"#),
                            &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |status, payload| {
                                let result = status
                                    .map_err(|error| format!("WebView screenshot failed: {error}"))
                                    .and_then(|_| {
                                        serde_json::from_str::<serde_json::Value>(&payload)
                                            .map_err(|error| format!("WebView screenshot response was invalid: {error}"))
                                    })
                                    .and_then(|value| {
                                        value
                                            .get("data")
                                            .and_then(serde_json::Value::as_str)
                                            .filter(|data| !data.is_empty())
                                            .map(|data| format!("data:image/png;base64,{data}"))
                                            .ok_or_else(|| "WebView screenshot response did not contain image data".to_string())
                                    });
                                if let Ok(mut guard) = callback_sender.lock() {
                                    if let Some(sender) = guard.take() {
                                        let _ = sender.send(result);
                                    }
                                }
                                Ok(())
                            })),
                        )
                    })
            };
            if let Err(error) = result {
                send(Err(format!("Unable to capture the rendered preview: {error}")));
            }
        })
        .map_err(|error| format!("Unable to access the preview WebView: {error}"))?;

    receiver
        .await
        .map_err(|_| "The preview screenshot operation ended unexpectedly".to_string())?
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn workbench_preview_capture(
    _app: AppHandle,
    _webview_label: String,
) -> Result<String, String> {
    Err("Rendered preview capture is currently available on Windows only".to_string())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewBridgeInfo {
    session_id: String,
    endpoint: String,
    token: String,
    protocol_version: &'static str,
}

struct PreviewBridgeRuntime {
    stop: mpsc::Sender<()>,
    join: Option<JoinHandle<()>>,
}

#[derive(Default)]
pub struct PreviewBridgeState {
    bridges: Mutex<HashMap<String, PreviewBridgeRuntime>>,
}

impl PreviewBridgeState {
    pub fn stop_all(&self) {
        let runtimes = if let Ok(mut bridges) = self.bridges.lock() {
            bridges
                .drain()
                .map(|(_, runtime)| runtime)
                .collect::<Vec<_>>()
        } else {
            Vec::new()
        };
        for runtime in runtimes {
            stop_runtime(runtime);
        }
    }
}

fn random_hex<const N: usize>() -> String {
    rand::random::<[u8; N]>()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn loopback_origin(raw: &str) -> Result<String, String> {
    let url = reqwest::Url::parse(raw).map_err(|_| "Preview origin is invalid".to_string())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("Preview origin must use HTTP or HTTPS".into());
    }
    if !matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "::1")) {
        return Err("Design Mode is restricted to loopback previews".into());
    }
    Ok(url.origin().ascii_serialization())
}

fn constant_time_equal(left: &str, right: &str) -> bool {
    if left.len() != right.len() {
        return false;
    }
    left.as_bytes()
        .iter()
        .zip(right.as_bytes())
        .fold(0_u8, |difference, (a, b)| difference | (a ^ b))
        == 0
}

fn persist_visual_screenshots(
    app: &AppHandle,
    session_id: &str,
    packet: &mut Value,
) -> Result<(), String> {
    let directory = app_data::app_data_dir(app)?
        .join("workbench")
        .join("evidence")
        .join(session_id);
    fs::create_dir_all(&directory)
        .map_err(|error| format!("Unable to create the evidence directory: {error}"))?;
    let mut retained_bytes = 0_usize;

    fn persist_one(
        directory: &std::path::Path,
        object: &mut serde_json::Map<String, Value>,
        data_key: &str,
        path_key: &str,
        filename: &str,
        retained_bytes: &mut usize,
    ) {
        let Some(raw) = object
            .remove(data_key)
            .and_then(|value| value.as_str().map(str::to_owned))
        else {
            return;
        };
        let Some((header, encoded)) = raw.split_once(',') else {
            return;
        };
        if !matches!(
            header,
            "data:image/jpeg;base64" | "data:image/png;base64" | "data:image/webp;base64"
        ) {
            return;
        }
        let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(encoded) else {
            return;
        };
        if bytes.is_empty()
            || bytes.len() > MAX_SCREENSHOT_BYTES
            || retained_bytes.saturating_add(bytes.len()) > MAX_SCREENSHOT_TOTAL_BYTES
        {
            return;
        }
        let path = directory.join(filename);
        if fs::write(&path, &bytes).is_ok() {
            *retained_bytes += bytes.len();
            object.insert(
                path_key.into(),
                Value::String(path.to_string_lossy().to_string()),
            );
        }
    }

    if let Some(page) = packet.get_mut("page").and_then(Value::as_object_mut) {
        persist_one(
            &directory,
            page,
            "screenshotDataUrl",
            "screenshotPath",
            "page.jpg",
            &mut retained_bytes,
        );
    }
    if let Some(elements) = packet.get_mut("elements").and_then(Value::as_array_mut) {
        for (index, element) in elements.iter_mut().take(12).enumerate() {
            if let Some(object) = element.as_object_mut() {
                persist_one(
                    &directory,
                    object,
                    "elementScreenshotDataUrl",
                    "elementScreenshotPath",
                    &format!("element-{index}.jpg"),
                    &mut retained_bytes,
                );
            }
        }
    }
    Ok(())
}

fn source_line_for_context(line: &str) -> String {
    let lower = line.to_ascii_lowercase();
    let sensitive = [
        "authorization",
        "password",
        "passwd",
        "api_key",
        "apikey",
        "private_key",
        "access_token",
        "refresh_token",
        "client_secret",
    ]
    .iter()
    .any(|marker| lower.contains(marker));
    if sensitive && (line.contains('=') || line.contains(':')) {
        "[redacted source line]".into()
    } else {
        line.chars().take(1_000).collect()
    }
}

fn source_path_in_workspace(root: &Path, raw: &str) -> Option<PathBuf> {
    if raw.is_empty()
        || raw.len() > 32_768
        || raw.starts_with("http:")
        || raw.starts_with("https:")
        || raw.starts_with("webpack:")
    {
        return None;
    }
    let mut normalized = raw
        .strip_prefix("@fs/")
        .or_else(|| raw.strip_prefix("@fs\\"))
        .unwrap_or(raw)
        .to_string();
    #[cfg(target_os = "windows")]
    if normalized.starts_with('/')
        && normalized.as_bytes().get(2) == Some(&b':')
        && normalized
            .as_bytes()
            .get(1)
            .is_some_and(u8::is_ascii_alphabetic)
    {
        normalized.remove(0);
    }
    let requested = PathBuf::from(normalized);
    let candidate = if requested.is_absolute() {
        requested
    } else {
        root.join(requested)
    };
    let canonical = candidate.canonicalize().ok()?;
    if !canonical.starts_with(root) || !canonical.is_file() {
        return None;
    }
    Some(canonical)
}

fn enrich_visual_source_slices(workspace_root: &str, packet: &mut Value) {
    let Ok(root) = PathBuf::from(workspace_root).canonicalize() else {
        return;
    };
    let Some(elements) = packet.get_mut("elements").and_then(Value::as_array_mut) else {
        return;
    };
    for element in elements.iter_mut().take(12) {
        let Some(object) = element.as_object_mut() else {
            continue;
        };
        let Some(source) = object.get("source").and_then(Value::as_object) else {
            continue;
        };
        let Some(raw_path) = source.get("path").and_then(Value::as_str) else {
            continue;
        };
        let line = source
            .get("line")
            .and_then(Value::as_u64)
            .and_then(|value| usize::try_from(value).ok())
            .unwrap_or(1)
            .max(1);
        let Some(path) = source_path_in_workspace(&root, raw_path) else {
            continue;
        };
        let Ok(metadata) = fs::metadata(&path) else {
            continue;
        };
        if metadata.len() > 1024 * 1024 {
            continue;
        }
        let Ok(content) = fs::read_to_string(path) else {
            continue;
        };
        let start = line.saturating_sub(6);
        let end = line.saturating_add(5);
        let slice = content
            .lines()
            .enumerate()
            .filter(|(index, _)| *index >= start && *index < end)
            .map(|(index, text)| format!("{:>5} | {}", index + 1, source_line_for_context(text)))
            .collect::<Vec<_>>()
            .join("\n");
        if !slice.is_empty() {
            object.insert(
                "sourceSlice".into(),
                Value::String(slice.chars().take(12_000).collect()),
            );
        }
    }
}

fn response(stream: &mut TcpStream, status: &str, origin: &str, body: &str) {
    let bytes = body.as_bytes();
    let _ = write!(
        stream,
        "HTTP/1.1 {status}\r\nAccess-Control-Allow-Origin: {origin}\r\nVary: Origin\r\nAccess-Control-Allow-Methods: POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type, X-Workbench-Token\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\n\r\n",
        bytes.len()
    );
    let _ = stream.write_all(bytes);
    let _ = stream.flush();
}

fn read_request(
    stream: &mut TcpStream,
) -> Result<(String, String, HashMap<String, String>, Vec<u8>), String> {
    stream
        .set_read_timeout(Some(Duration::from_secs(2)))
        .map_err(|error| error.to_string())?;
    let mut bytes = Vec::with_capacity(16 * 1024);
    let mut chunk = [0_u8; 8192];
    let header_end = loop {
        let read = stream.read(&mut chunk).map_err(|error| error.to_string())?;
        if read == 0 {
            return Err("Incomplete request".into());
        }
        bytes.extend_from_slice(&chunk[..read]);
        if bytes.len() > MAX_VISUAL_PACKET_BYTES + 32 * 1024 {
            return Err("Request is too large".into());
        }
        if let Some(index) = bytes.windows(4).position(|window| window == b"\r\n\r\n") {
            break index + 4;
        }
    };
    let header_text = std::str::from_utf8(&bytes[..header_end - 4])
        .map_err(|_| "Invalid request headers".to_string())?;
    let mut lines = header_text.split("\r\n");
    let request_line = lines
        .next()
        .ok_or_else(|| "Missing request line".to_string())?;
    let mut request_parts = request_line.split_whitespace();
    let method = request_parts.next().unwrap_or_default().to_string();
    let path = request_parts.next().unwrap_or_default().to_string();
    let mut headers = HashMap::new();
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_string());
        }
    }
    let content_length = headers
        .get("content-length")
        .and_then(|value| value.parse::<usize>().ok())
        .unwrap_or(0);
    if content_length > MAX_VISUAL_PACKET_BYTES {
        return Err("Visual packet exceeds the size limit".into());
    }
    while bytes.len() < header_end + content_length {
        let read = stream.read(&mut chunk).map_err(|error| error.to_string())?;
        if read == 0 {
            return Err("Incomplete request body".into());
        }
        bytes.extend_from_slice(&chunk[..read]);
        if bytes.len() > header_end + MAX_VISUAL_PACKET_BYTES {
            return Err("Visual packet exceeds the size limit".into());
        }
    }
    Ok((
        method,
        path,
        headers,
        bytes[header_end..header_end + content_length].to_vec(),
    ))
}

#[allow(clippy::too_many_arguments)]
fn handle_connection(
    mut stream: TcpStream,
    app: &AppHandle,
    session_id: &str,
    expected_path: &str,
    allowed_origin: &str,
    token: &str,
    workspace_id: &str,
    workspace_root: &str,
) {
    let Ok((method, path, headers, body)) = read_request(&mut stream) else {
        response(
            &mut stream,
            "400 Bad Request",
            allowed_origin,
            "Invalid request",
        );
        return;
    };
    let origin = headers
        .get("origin")
        .map(String::as_str)
        .unwrap_or_default();
    if origin != allowed_origin {
        response(
            &mut stream,
            "403 Forbidden",
            allowed_origin,
            "Origin rejected",
        );
        return;
    }
    if method == "OPTIONS" {
        response(&mut stream, "204 No Content", allowed_origin, "");
        return;
    }
    if method != "POST" || path != expected_path {
        response(&mut stream, "404 Not Found", allowed_origin, "Not found");
        return;
    }
    let supplied_token = headers
        .get("x-workbench-token")
        .map(String::as_str)
        .unwrap_or_default();
    if !constant_time_equal(supplied_token, token) {
        response(
            &mut stream,
            "403 Forbidden",
            allowed_origin,
            "Token rejected",
        );
        return;
    }
    if !headers
        .get("content-type")
        .is_some_and(|value| value.to_ascii_lowercase().starts_with("application/json"))
    {
        response(
            &mut stream,
            "415 Unsupported Media Type",
            allowed_origin,
            "JSON required",
        );
        return;
    }
    let Ok(mut packet) = serde_json::from_slice::<Value>(&body) else {
        response(
            &mut stream,
            "400 Bad Request",
            allowed_origin,
            "Invalid JSON",
        );
        return;
    };
    let compatible = packet
        .get("version")
        .and_then(Value::as_str)
        .and_then(|version| version.split('.').next())
        == Some(VISUAL_PROTOCOL_MAJOR);
    let packet_workspace = packet.get("workspace").and_then(Value::as_object);
    let correct_workspace = packet_workspace
        .and_then(|workspace| workspace.get("id"))
        .and_then(Value::as_str)
        == Some(workspace_id)
        && packet_workspace
            .and_then(|workspace| workspace.get("rootPath"))
            .and_then(Value::as_str)
            == Some(workspace_root);
    if !compatible || !correct_workspace {
        response(
            &mut stream,
            "409 Conflict",
            allowed_origin,
            "Protocol or workspace mismatch",
        );
        return;
    }
    if persist_visual_screenshots(app, session_id, &mut packet).is_err() {
        response(
            &mut stream,
            "500 Internal Server Error",
            allowed_origin,
            "Unable to retain screenshot evidence",
        );
        return;
    }
    enrich_visual_source_slices(workspace_root, &mut packet);
    let payload = serde_json::json!({ "sessionId": session_id, "packet": packet });
    if app
        .emit_to("main", "workbench:visual-packet", payload)
        .is_err()
    {
        response(
            &mut stream,
            "503 Service Unavailable",
            allowed_origin,
            "Workbench unavailable",
        );
        return;
    }
    response(&mut stream, "202 Accepted", allowed_origin, "Accepted");
}

fn stop_runtime(mut runtime: PreviewBridgeRuntime) {
    let _ = runtime.stop.send(());
    if let Some(join) = runtime.join.take() {
        let _ = join.join();
    }
}

#[tauri::command]
pub async fn workbench_preview_bridge_start(
    app: AppHandle,
    state: State<'_, PreviewBridgeState>,
    workspace_id: String,
    workspace_root: String,
    origin: String,
) -> Result<PreviewBridgeInfo, String> {
    if !valid_workspace_id(&workspace_id)
        || workspace_root.is_empty()
        || workspace_root.len() > 32_768
    {
        return Err("Invalid workspace identity".into());
    }
    let origin = loopback_origin(&origin)?;
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|error| format!("Unable to start the visual bridge: {error}"))?;
    listener
        .set_nonblocking(true)
        .map_err(|error| format!("Unable to configure the visual bridge: {error}"))?;
    let port = listener
        .local_addr()
        .map_err(|error| format!("Unable to read the visual bridge address: {error}"))?
        .port();
    let session_id = random_hex::<16>();
    let token = random_hex::<32>();
    let expected_path = format!("/v1/selection/{session_id}");
    let endpoint = format!("http://127.0.0.1:{port}{expected_path}");
    let (stop_tx, stop_rx) = mpsc::channel();
    let thread_app = app.clone();
    let thread_session = session_id.clone();
    let thread_path = expected_path.clone();
    let thread_origin = origin.clone();
    let thread_token = token.clone();
    let thread_workspace_id = workspace_id.clone();
    let thread_workspace_root = workspace_root.clone();
    let join = thread::Builder::new()
        .name(format!("workbench-preview-{}", &session_id[..8]))
        .spawn(move || loop {
            if stop_rx.try_recv().is_ok() {
                break;
            }
            match listener.accept() {
                Ok((stream, _)) => handle_connection(
                    stream,
                    &thread_app,
                    &thread_session,
                    &thread_path,
                    &thread_origin,
                    &thread_token,
                    &thread_workspace_id,
                    &thread_workspace_root,
                ),
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(15));
                }
                Err(_) => break,
            }
        })
        .map_err(|error| format!("Unable to launch the visual bridge: {error}"))?;
    state
        .bridges
        .lock()
        .map_err(|_| "Visual bridge state is unavailable".to_string())?
        .insert(
            session_id.clone(),
            PreviewBridgeRuntime {
                stop: stop_tx,
                join: Some(join),
            },
        );
    Ok(PreviewBridgeInfo {
        session_id,
        endpoint,
        token,
        protocol_version: "1.0.0",
    })
}

#[tauri::command]
pub async fn workbench_preview_bridge_stop(
    state: State<'_, PreviewBridgeState>,
    session_id: String,
) -> Result<(), String> {
    let runtime = state
        .bridges
        .lock()
        .map_err(|_| "Visual bridge state is unavailable".to_string())?
        .remove(&session_id);
    if let Some(runtime) = runtime {
        stop_runtime(runtime);
    }
    Ok(())
}

#[tauri::command]
pub async fn workbench_preview_eval_picker(
    app: AppHandle,
    webview_label: String,
    script: String,
) -> Result<(), String> {
    if !webview_label.starts_with("workbench-preview-")
        || webview_label.len() > 180
        || !webview_label
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_'))
    {
        return Err("Invalid preview webview label".into());
    }
    if script.is_empty() || script.len() > MAX_PICKER_SCRIPT_BYTES {
        return Err("Picker script is empty or exceeds the size limit".into());
    }
    let webview = app
        .get_webview(&webview_label)
        .ok_or_else(|| "Preview webview is no longer available".to_string())?;
    webview
        .eval(script)
        .map_err(|error| format!("Unable to activate Design Mode: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bridge_accepts_only_loopback_origins() {
        assert_eq!(
            loopback_origin("http://127.0.0.1:5173/path").unwrap(),
            "http://127.0.0.1:5173"
        );
        assert_eq!(
            loopback_origin("https://localhost:3000").unwrap(),
            "https://localhost:3000"
        );
        assert!(loopback_origin("https://example.com").is_err());
        assert!(loopback_origin("file:///tmp/index.html").is_err());
    }

    #[test]
    fn health_checks_accept_only_loopback_http_urls() {
        assert!(validated_loopback_url("http://127.0.0.1:5173/").is_ok());
        assert!(validated_loopback_url("https://localhost:3000/").is_ok());
        assert!(validated_loopback_url("https://example.com/").is_err());
        assert!(validated_loopback_url("file:///tmp/index.html").is_err());
    }

    #[test]
    fn bridge_tokens_use_constant_time_content_comparison() {
        assert!(constant_time_equal("abc123", "abc123"));
        assert!(!constant_time_equal("abc123", "abc124"));
        assert!(!constant_time_equal("abc123", "abc"));
    }

    #[test]
    fn workspace_ids_are_narrow_and_predictable() {
        assert!(valid_workspace_id("workspace-123"));
        assert!(!valid_workspace_id("../workspace"));
        assert!(!valid_workspace_id("workspace_name"));
        assert!(!valid_workspace_id(""));
    }

    #[test]
    fn visual_source_slices_are_contained_and_redacted() {
        let base =
            std::env::temp_dir().join(format!("workbench-preview-source-{}", std::process::id()));
        let root = base.join("repo");
        let outside = base.join("outside.ts");
        let inside = root.join("src").join("Card.tsx");
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(inside.parent().unwrap()).unwrap();
        fs::write(
            &inside,
            "const before = 1\nconst api_key = 'do-not-leak'\nexport const Card = () => null\n",
        )
        .unwrap();
        fs::write(&outside, "outside").unwrap();
        let mut packet = serde_json::json!({
            "elements": [
                { "source": { "path": "src/Card.tsx", "line": 3, "column": 1 } },
                { "source": { "path": outside.to_string_lossy(), "line": 1, "column": 1 } }
            ]
        });

        enrich_visual_source_slices(&root.to_string_lossy(), &mut packet);
        let inside_slice = packet["elements"][0]["sourceSlice"].as_str().unwrap();
        assert!(inside_slice.contains("Card"));
        assert!(inside_slice.contains("[redacted source line]"));
        assert!(!inside_slice.contains("do-not-leak"));
        assert!(packet["elements"][1].get("sourceSlice").is_none());
        let _ = fs::remove_dir_all(&base);
    }
}
