use serde::Serialize;
use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};

const MAX_CONFIG_FILES: usize = 200;
const MAX_CONFIG_BYTES: u64 = 512 * 1024;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkbenchClaudeConfigEntry {
    pub kind: String,
    pub name: String,
    pub scope: String,
    pub path: String,
    pub editable: bool,
    pub summary: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub redacted_preview: Option<String>,
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME")
                .filter(|value| !value.is_empty())
                .map(PathBuf::from)
        })
}

fn is_contained(root: &Path, candidate: &Path) -> bool {
    candidate
        .canonicalize()
        .map(|resolved| resolved.starts_with(root))
        .unwrap_or(false)
}

fn kind_for_path(path: &Path) -> &'static str {
    let normalized = path.to_string_lossy().replace('\\', "/");
    if normalized.ends_with("CLAUDE.md") {
        "memory"
    } else if normalized.contains("/.claude/rules/") {
        "rule"
    } else if normalized.contains("/.claude/skills/") {
        "skill"
    } else if normalized.contains("/.claude/agents/") {
        "agent"
    } else if normalized.contains("/.claude/commands/") {
        "command"
    } else if normalized.ends_with("/.mcp.json") {
        "mcp"
    } else {
        "settings"
    }
}

fn summarize_markdown(path: &Path) -> String {
    let Ok(content) = fs::read_to_string(path) else {
        return "Claude project file".into();
    };
    content
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty() && !line.starts_with("---"))
        .unwrap_or("Claude project file")
        .trim_start_matches('#')
        .trim()
        .chars()
        .take(160)
        .collect()
}

fn redacted_mcp_preview(path: &Path) -> Option<String> {
    let raw = fs::read_to_string(path).ok()?;
    let parsed: Value = serde_json::from_str(&raw).ok()?;
    let servers = parsed.get("mcpServers")?.as_object()?;
    let mut safe_servers = Map::new();
    for (name, server) in servers {
        let transport = server
            .get("type")
            .and_then(Value::as_str)
            .or_else(|| server.get("transport").and_then(Value::as_str))
            .unwrap_or_else(|| {
                if server.get("url").is_some() {
                    "http"
                } else {
                    "stdio"
                }
            });
        safe_servers.insert(
            name.clone(),
            json!({
                "transport": transport,
                "command": if server.get("command").is_some() { "[configured]" } else { "[not configured]" },
                "url": if server.get("url").is_some() { "[configured and redacted]" } else { "[not configured]" },
                "arguments": if server.get("args").is_some() { "[configured and redacted]" } else { "[not configured]" },
                "environment": if server.get("env").is_some() { "[configured and redacted]" } else { "[not configured]" }
            }),
        );
    }
    serde_json::to_string_pretty(&json!({ "mcpServers": safe_servers })).ok()
}

fn push_project_file(root: &Path, path: &Path, entries: &mut Vec<WorkbenchClaudeConfigEntry>) {
    if entries.len() >= MAX_CONFIG_FILES || !path.is_file() || !is_contained(root, path) {
        return;
    }
    let Ok(metadata) = fs::metadata(path) else {
        return;
    };
    if metadata.len() > MAX_CONFIG_BYTES {
        return;
    }
    let kind = kind_for_path(path).to_string();
    let is_mcp = kind == "mcp";
    let summary = if is_mcp {
        redacted_mcp_preview(path)
            .and_then(|preview| serde_json::from_str::<Value>(&preview).ok())
            .and_then(|value| {
                value
                    .get("mcpServers")?
                    .as_object()
                    .map(|servers| servers.len())
            })
            .map(|count| {
                format!(
                    "{count} MCP server{}; values are redacted",
                    if count == 1 { "" } else { "s" }
                )
            })
            .unwrap_or_else(|| "MCP configuration; values are redacted".into())
    } else if path.extension().and_then(|value| value.to_str()) == Some("md") {
        summarize_markdown(path)
    } else {
        "Official Claude project settings; edited as the original JSON file".into()
    };
    entries.push(WorkbenchClaudeConfigEntry {
        kind,
        name: path
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| "Claude configuration".into()),
        scope: "project".into(),
        path: path.to_string_lossy().to_string(),
        editable: !is_mcp,
        summary,
        redacted_preview: if is_mcp {
            redacted_mcp_preview(path)
        } else {
            None
        },
    });
}

fn collect_markdown(root: &Path, directory: &Path, entries: &mut Vec<WorkbenchClaudeConfigEntry>) {
    if entries.len() >= MAX_CONFIG_FILES || !directory.is_dir() || !is_contained(root, directory) {
        return;
    }
    let Ok(children) = fs::read_dir(directory) else {
        return;
    };
    for child in children.flatten() {
        if entries.len() >= MAX_CONFIG_FILES {
            break;
        }
        let path = child.path();
        if path.is_dir() {
            collect_markdown(root, &path, entries);
        } else if path.extension().and_then(|value| value.to_str()) == Some("md") {
            push_project_file(root, &path, entries);
        }
    }
}

fn push_global_metadata(path: PathBuf, kind: &str, entries: &mut Vec<WorkbenchClaudeConfigEntry>) {
    if !path.is_file() || entries.len() >= MAX_CONFIG_FILES {
        return;
    }
    entries.push(WorkbenchClaudeConfigEntry {
        kind: kind.into(),
        name: path
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| "Claude configuration".into()),
        scope: "global read-only".into(),
        path: path.to_string_lossy().to_string(),
        editable: false,
        summary: "Owned by the official Claude runtime. Workbench shows its location but does not read credentials or managed values.".into(),
        redacted_preview: Some("Global configuration is intentionally read-only in Workbench. Open it through the official Claude Code configuration workflow.".into()),
    });
}

pub(crate) fn inspect_native(cwd: &Path) -> Result<Vec<WorkbenchClaudeConfigEntry>, String> {
    let root = cwd
        .canonicalize()
        .map_err(|_| "The workspace path does not exist.".to_string())?;
    if !root.is_dir() {
        return Err("The workspace path is not a directory.".into());
    }
    let mut entries = Vec::new();
    for path in [
        root.join("CLAUDE.md"),
        root.join(".claude").join("settings.json"),
        root.join(".claude").join("settings.local.json"),
        root.join(".mcp.json"),
    ] {
        push_project_file(&root, &path, &mut entries);
    }
    for directory in ["rules", "skills", "agents", "commands"] {
        collect_markdown(&root, &root.join(".claude").join(directory), &mut entries);
    }
    if let Some(home) = home_dir() {
        push_global_metadata(
            home.join(".claude").join("settings.json"),
            "settings",
            &mut entries,
        );
        push_global_metadata(
            home.join(".claude").join("CLAUDE.md"),
            "memory",
            &mut entries,
        );
    }
    entries.sort_by(|left, right| {
        left.scope
            .cmp(&right.scope)
            .then(left.kind.cmp(&right.kind))
            .then(left.path.cmp(&right.path))
    });
    Ok(entries)
}

#[tauri::command]
pub async fn workbench_claude_configuration_inspect(
    cwd: String,
) -> Result<Vec<WorkbenchClaudeConfigEntry>, String> {
    crate::async_rt::spawn_blocking(move || inspect_native(Path::new(&cwd)))
        .await
        .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_dir() -> PathBuf {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "claude-workbench-config-{}-{}",
            std::process::id(),
            nonce
        ));
        fs::create_dir_all(&path).expect("create temp directory");
        path
    }

    #[test]
    fn inspection_redacts_mcp_and_lists_project_files() {
        let root = test_dir();
        fs::create_dir_all(root.join(".claude/rules")).expect("rules directory");
        fs::write(
            root.join("CLAUDE.md"),
            "# Project memory\nKeep changes safe.",
        )
        .expect("memory");
        fs::write(root.join(".claude/rules/ui.md"), "# UI rule").expect("rule");
        fs::write(
            root.join(".mcp.json"),
            r#"{"mcpServers":{"private":{"command":"secret-command","args":["token"],"env":{"API_KEY":"secret"}}}}"#,
        )
        .expect("mcp");
        let entries = inspect_native(&root).expect("inspect");
        assert!(entries
            .iter()
            .any(|entry| entry.kind == "memory" && entry.editable));
        assert!(entries
            .iter()
            .any(|entry| entry.kind == "rule" && entry.editable));
        let mcp = entries
            .iter()
            .find(|entry| entry.kind == "mcp")
            .expect("mcp entry");
        assert!(!mcp.editable);
        let preview = mcp.redacted_preview.as_deref().expect("preview");
        assert!(preview.contains("private"));
        assert!(!preview.contains("secret-command"));
        assert!(!preview.contains("API_KEY"));
        fs::remove_dir_all(root).ok();
    }
}
