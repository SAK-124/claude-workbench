use crate::app_data;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{mpsc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};

const VISUAL_PROTOCOL_MAJOR: &str = "1";
const MAX_VISUAL_PACKET_BYTES: usize = 1_600_000;
const MAX_PICKER_SCRIPT_BYTES: usize = 300_000;

fn valid_workspace_id(workspace_id: &str) -> bool {
    !workspace_id.is_empty()
        && workspace_id.len() <= 80
        && workspace_id
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || character == '-')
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
            bridges.drain().map(|(_, runtime)| runtime).collect::<Vec<_>>()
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
    let request_line = lines.next().ok_or_else(|| "Missing request line".to_string())?;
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
    Ok((method, path, headers, bytes[header_end..header_end + content_length].to_vec()))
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
        response(&mut stream, "400 Bad Request", allowed_origin, "Invalid request");
        return;
    };
    let origin = headers.get("origin").map(String::as_str).unwrap_or_default();
    if origin != allowed_origin {
        response(&mut stream, "403 Forbidden", allowed_origin, "Origin rejected");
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
        response(&mut stream, "403 Forbidden", allowed_origin, "Token rejected");
        return;
    }
    if !headers
        .get("content-type")
        .is_some_and(|value| value.to_ascii_lowercase().starts_with("application/json"))
    {
        response(&mut stream, "415 Unsupported Media Type", allowed_origin, "JSON required");
        return;
    }
    let Ok(packet) = serde_json::from_slice::<Value>(&body) else {
        response(&mut stream, "400 Bad Request", allowed_origin, "Invalid JSON");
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
        response(&mut stream, "409 Conflict", allowed_origin, "Protocol or workspace mismatch");
        return;
    }
    let payload = serde_json::json!({ "sessionId": session_id, "packet": packet });
    if app.emit_to("main", "workbench:visual-packet", payload).is_err() {
        response(&mut stream, "503 Service Unavailable", allowed_origin, "Workbench unavailable");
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
    if !valid_workspace_id(&workspace_id) || workspace_root.is_empty() || workspace_root.len() > 32_768 {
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
        .insert(session_id.clone(), PreviewBridgeRuntime { stop: stop_tx, join: Some(join) });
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
}
