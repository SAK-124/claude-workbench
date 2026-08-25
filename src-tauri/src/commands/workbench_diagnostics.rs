use serde::Serialize;
use serde_json::Value;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

const MAX_OUTPUT_BYTES: u64 = 5 * 1024 * 1024;
const CHECK_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkbenchDiagnostic {
    pub path: String,
    pub message: String,
    pub severity: u8,
    pub start_line_number: usize,
    pub start_column: usize,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WorkbenchDiagnosticsResult {
    pub diagnostics: Vec<WorkbenchDiagnostic>,
    pub tools_run: Vec<String>,
    pub unavailable: Vec<String>,
    pub output: String,
}

#[cfg(windows)]
fn hide_console_window(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    command.creation_flags(0x08000000);
}

#[cfg(not(windows))]
fn hide_console_window(_command: &mut Command) {}

fn contained_file(root: &Path, relative: &[&str]) -> Option<PathBuf> {
    let mut path = root.to_path_buf();
    for part in relative {
        path.push(part);
    }
    let canonical = path.canonicalize().ok()?;
    if canonical.is_file() && canonical.starts_with(root) {
        Some(canonical)
    } else {
        None
    }
}

fn read_pipe(pipe: impl Read + Send + 'static) -> thread::JoinHandle<Vec<u8>> {
    thread::spawn(move || {
        let mut output = Vec::new();
        let _ = pipe.take(MAX_OUTPUT_BYTES + 1).read_to_end(&mut output);
        output
    })
}

fn run_local_node_tool(root: &Path, script: &Path, args: &[&str]) -> Result<(i32, String), String> {
    let mut command = Command::new("node");
    command
        .arg(script)
        .args(args)
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_console_window(&mut command);
    let mut child = command
        .spawn()
        .map_err(|error| format!("Unable to start the installed Node.js runtime: {error}"))?;
    let stdout_reader = child.stdout.take().map(read_pipe);
    let stderr_reader = child.stderr.take().map(read_pipe);
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() >= CHECK_TIMEOUT => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("Workspace diagnostics exceeded the 60 second limit.".into());
            }
            Ok(None) => thread::sleep(Duration::from_millis(25)),
            Err(error) => return Err(format!("Unable to monitor workspace diagnostics: {error}")),
        }
    };
    let stdout = stdout_reader
        .and_then(|reader| reader.join().ok())
        .unwrap_or_default();
    let stderr = stderr_reader
        .and_then(|reader| reader.join().ok())
        .unwrap_or_default();
    if stdout.len().saturating_add(stderr.len()) > MAX_OUTPUT_BYTES as usize {
        return Err("Workspace diagnostics produced more than 5 MB of output.".into());
    }
    let mut combined = String::from_utf8_lossy(&stdout).into_owned();
    if !stderr.is_empty() {
        if !combined.is_empty() && !combined.ends_with('\n') {
            combined.push('\n');
        }
        combined.push_str(&String::from_utf8_lossy(&stderr));
    }
    Ok((status.code().unwrap_or(-1), combined))
}

fn parse_typescript_location(line: &str) -> Option<(String, usize, usize, &str)> {
    let marker = "): error TS";
    let marker_index = line.find(marker)?;
    let before = &line[..marker_index];
    let open = before.rfind('(')?;
    let mut location = before[open + 1..].split(',');
    let row = location.next()?.parse().ok()?;
    let column = location.next()?.parse().ok()?;
    let path = before[..open].trim().to_string();
    let message = &line[marker_index + "): error ".len()..];
    Some((path, row, column, message))
}

fn parse_typescript(root: &Path, output: &str) -> Vec<WorkbenchDiagnostic> {
    output
        .lines()
        .filter_map(|line| {
            let (path, row, column, detail) = parse_typescript_location(line)?;
            let (code, message) = detail
                .split_once(':')
                .map(|(code, message)| (Some(code.trim().to_string()), message.trim().to_string()))
                .unwrap_or((None, detail.trim().to_string()));
            let absolute = if Path::new(&path).is_absolute() {
                PathBuf::from(path)
            } else {
                root.join(path)
            };
            Some(WorkbenchDiagnostic {
                path: absolute.to_string_lossy().to_string(),
                message,
                severity: 8,
                start_line_number: row,
                start_column: column,
                source: "TypeScript".into(),
                code,
            })
        })
        .take(2_000)
        .collect()
}

fn parse_eslint(root: &Path, output: &str) -> Vec<WorkbenchDiagnostic> {
    let Ok(Value::Array(files)) = serde_json::from_str::<Value>(output) else {
        return Vec::new();
    };
    let mut diagnostics = Vec::new();
    for file in files {
        let path = file
            .get("filePath")
            .and_then(Value::as_str)
            .map(PathBuf::from)
            .unwrap_or_else(|| root.to_path_buf());
        let Some(messages) = file.get("messages").and_then(Value::as_array) else {
            continue;
        };
        for message in messages {
            if diagnostics.len() >= 2_000 {
                return diagnostics;
            }
            diagnostics.push(WorkbenchDiagnostic {
                path: path.to_string_lossy().to_string(),
                message: message
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("ESLint issue")
                    .to_string(),
                severity: if message.get("severity").and_then(Value::as_u64) == Some(2) {
                    8
                } else {
                    4
                },
                start_line_number: message.get("line").and_then(Value::as_u64).unwrap_or(1)
                    as usize,
                start_column: message.get("column").and_then(Value::as_u64).unwrap_or(1) as usize,
                source: "ESLint".into(),
                code: message
                    .get("ruleId")
                    .and_then(Value::as_str)
                    .map(str::to_string),
            });
        }
    }
    diagnostics
}

pub(crate) fn run_native(cwd: &Path) -> Result<WorkbenchDiagnosticsResult, String> {
    let root = cwd
        .canonicalize()
        .map_err(|_| "The workspace path does not exist.".to_string())?;
    if !root.is_dir() {
        return Err("The workspace path is not a directory.".into());
    }
    let mut result = WorkbenchDiagnosticsResult::default();
    if let Some(tsc) = contained_file(&root, &["node_modules", "typescript", "bin", "tsc"]) {
        let (_status, output) =
            run_local_node_tool(&root, &tsc, &["--noEmit", "--pretty", "false"])?;
        result.diagnostics.extend(parse_typescript(&root, &output));
        result.tools_run.push("TypeScript".into());
        result.output.push_str(&output);
    } else {
        result
            .unavailable
            .push("TypeScript (workspace installation not found)".into());
    }
    if let Some(eslint) = contained_file(&root, &["node_modules", "eslint", "bin", "eslint.js"]) {
        let (_status, output) = run_local_node_tool(&root, &eslint, &[".", "--format", "json"])?;
        result.diagnostics.extend(parse_eslint(&root, &output));
        result.tools_run.push("ESLint".into());
        if !result.output.is_empty() && !result.output.ends_with('\n') {
            result.output.push('\n');
        }
        if parse_eslint(&root, &output).is_empty() && !output.trim_start().starts_with('[') {
            result.output.push_str(&output);
        }
    } else {
        result
            .unavailable
            .push("ESLint (workspace installation not found)".into());
    }
    result.diagnostics.sort_by(|left, right| {
        left.path
            .cmp(&right.path)
            .then(left.start_line_number.cmp(&right.start_line_number))
            .then(left.start_column.cmp(&right.start_column))
    });
    Ok(result)
}

#[tauri::command]
pub async fn workbench_diagnostics_run(cwd: String) -> Result<WorkbenchDiagnosticsResult, String> {
    crate::async_rt::spawn_blocking(move || run_native(Path::new(&cwd)))
        .await
        .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_typescript_diagnostics() {
        let root = Path::new("/project");
        let diagnostics = parse_typescript(
            root,
            "src/app.ts(4,9): error TS2322: Type 'string' is not assignable to type 'number'.",
        );
        assert_eq!(diagnostics.len(), 1);
        assert_eq!(diagnostics[0].start_line_number, 4);
        assert_eq!(diagnostics[0].code.as_deref(), Some("TS2322"));
    }

    #[test]
    fn parses_eslint_diagnostics() {
        let diagnostics = parse_eslint(
            Path::new("/project"),
            r#"[{"filePath":"/project/app.ts","messages":[{"ruleId":"eqeqeq","severity":2,"message":"Expected ===","line":2,"column":3}]}]"#,
        );
        assert_eq!(diagnostics.len(), 1);
        assert_eq!(diagnostics[0].source, "ESLint");
        assert_eq!(diagnostics[0].severity, 8);
    }
}
