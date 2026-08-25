use crate::app_data;
use crate::path_guard::is_sensitive_path;
use crate::subprocess::hide_console_window;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File};
use std::io::{BufReader, Read};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use tauri::AppHandle;

const CHECKPOINT_VERSION: &str = "1.0.0";
const MAX_FILE_BYTES: u64 = 25 * 1024 * 1024;
const MAX_TOTAL_BYTES: u64 = 512 * 1024 * 1024;
const MAX_GIT_OUTPUT_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointFileRecord {
    pub path: String,
    pub operation: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub before_sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after_sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub before_mode: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after_mode: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointManifest {
    pub version: String,
    pub checkpoint_id: String,
    pub workspace_id: String,
    pub root_path: String,
    pub created_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub completed_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub head_commit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub post_head_commit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index_tree: Option<String>,
    pub files: Vec<CheckpointFileRecord>,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manifest: Option<CheckpointManifest>,
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub restored: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub conflicts: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub skipped: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn result_error(message: impl Into<String>) -> CheckpointResult {
    CheckpointResult {
        error: Some(message.into()),
        ..Default::default()
    }
}

fn run_git(root: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let mut command = Command::new("git");
    command
        .arg("-c")
        .arg("core.quotepath=false")
        .args(args)
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_console_window(&mut command);
    let output = command
        .output()
        .map_err(|error| format!("Unable to launch Git: {error}"))?;
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if detail.is_empty() {
            "Git command failed".into()
        } else {
            detail
        });
    }
    if output.stdout.len() > MAX_GIT_OUTPUT_BYTES {
        return Err("Git output exceeded the Workbench safety limit".into());
    }
    Ok(output.stdout)
}

fn git_text(root: &Path, args: &[&str]) -> Result<String, String> {
    String::from_utf8(run_git(root, args)?)
        .map(|value| value.trim().to_string())
        .map_err(|_| "Git returned a path that is not valid UTF-8".into())
}

fn canonical_git_root(requested: &str) -> Result<PathBuf, String> {
    let requested = PathBuf::from(requested)
        .canonicalize()
        .map_err(|_| "Workspace root does not exist".to_string())?;
    if !requested.is_dir() {
        return Err("Workspace root is not a directory".into());
    }
    let root = git_text(&requested, &["rev-parse", "--show-toplevel"])?;
    let root = PathBuf::from(root)
        .canonicalize()
        .map_err(|_| "Unable to resolve the Git repository root".to_string())?;
    if is_sensitive_path(&root.to_string_lossy()) {
        return Err("Checkpoint access denied for this path".into());
    }
    Ok(root)
}

fn safe_relative_path(raw: &str) -> Result<PathBuf, String> {
    if raw.is_empty() {
        return Err("Git returned an empty path".into());
    }
    let path = PathBuf::from(raw);
    if path.is_absolute()
        || path
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err(format!("Unsafe repository path: {raw}"));
    }
    Ok(path)
}

fn visible_files(root: &Path) -> Result<Vec<String>, String> {
    let bytes = run_git(
        root,
        &[
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
        ],
    )?;
    let mut files = Vec::new();
    for raw in bytes
        .split(|byte| *byte == 0)
        .filter(|value| !value.is_empty())
    {
        let value = std::str::from_utf8(raw)
            .map_err(|_| "Repository contains a filename that is not valid UTF-8".to_string())?;
        safe_relative_path(value)?;
        files.push(value.to_string());
    }
    files.sort();
    files.dedup();
    Ok(files)
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let file =
        File::open(path).map_err(|error| format!("Unable to read {}: {error}", path.display()))?;
    let mut reader = BufReader::new(file);
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = reader
            .read(&mut buffer)
            .map_err(|error| format!("Unable to read {}: {error}", path.display()))?;
        if count == 0 {
            break;
        }
        hasher.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

#[cfg(unix)]
fn file_mode(metadata: &fs::Metadata) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    metadata.permissions().mode()
}

#[cfg(not(unix))]
fn file_mode(metadata: &fs::Metadata) -> u32 {
    if metadata.permissions().readonly() {
        0o444
    } else {
        0o666
    }
}

#[cfg(unix)]
fn restore_mode(path: &Path, mode: Option<u32>) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    if let Some(mode) = mode {
        fs::set_permissions(path, fs::Permissions::from_mode(mode)).map_err(|error| {
            format!(
                "Unable to restore permissions for {}: {error}",
                path.display()
            )
        })?;
    }
    Ok(())
}

#[cfg(not(unix))]
fn restore_mode(path: &Path, mode: Option<u32>) -> Result<(), String> {
    if let Some(mode) = mode {
        let mut permissions = fs::metadata(path)
            .map_err(|error| error.to_string())?
            .permissions();
        permissions.set_readonly(mode & 0o222 == 0);
        fs::set_permissions(path, permissions).map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn checkpoint_root(app: &AppHandle) -> Result<PathBuf, String> {
    let root = app_data::app_data_dir(app)?
        .join("workbench")
        .join("checkpoints");
    fs::create_dir_all(&root)
        .map_err(|error| format!("Unable to create checkpoint storage: {error}"))?;
    Ok(root)
}

fn validate_checkpoint_id(id: &str) -> Result<(), String> {
    if id.len() < 8
        || id.len() > 80
        || !id
            .chars()
            .all(|char| char.is_ascii_alphanumeric() || char == '-')
    {
        return Err("Invalid checkpoint id".into());
    }
    Ok(())
}

fn checkpoint_dir(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    checkpoint_dir_from_root(&checkpoint_root(app)?, id)
}

fn checkpoint_dir_from_root(storage_root: &Path, id: &str) -> Result<PathBuf, String> {
    validate_checkpoint_id(id)?;
    Ok(storage_root.join(id))
}

fn manifest_path(directory: &Path) -> PathBuf {
    directory.join("manifest.json")
}

fn write_manifest(directory: &Path, manifest: &CheckpointManifest) -> Result<(), String> {
    let encoded = serde_json::to_vec_pretty(manifest)
        .map_err(|error| format!("Unable to encode checkpoint manifest: {error}"))?;
    let path = manifest_path(directory);
    let temporary = directory.join("manifest.json.tmp");
    fs::write(&temporary, encoded)
        .map_err(|error| format!("Unable to write checkpoint manifest: {error}"))?;
    if path.exists() {
        fs::remove_file(&path)
            .map_err(|error| format!("Unable to replace checkpoint manifest: {error}"))?;
    }
    fs::rename(&temporary, &path)
        .map_err(|error| format!("Unable to finalize checkpoint manifest: {error}"))
}

fn load_manifest(directory: &Path) -> Result<CheckpointManifest, String> {
    let bytes = fs::read(manifest_path(directory))
        .map_err(|error| format!("Unable to read checkpoint manifest: {error}"))?;
    let manifest: CheckpointManifest = serde_json::from_slice(&bytes)
        .map_err(|error| format!("Checkpoint manifest is corrupted: {error}"))?;
    if manifest.version.split('.').next() != Some("1") {
        return Err(format!(
            "Unsupported checkpoint version {}",
            manifest.version
        ));
    }
    Ok(manifest)
}

fn snapshot_record(
    root: &Path,
    backup_root: &Path,
    relative: &str,
    total_bytes: &mut u64,
    skipped: &mut Vec<String>,
) -> Result<CheckpointFileRecord, String> {
    let relative_path = safe_relative_path(relative)?;
    let source = root.join(&relative_path);
    if !source.exists() {
        return Ok(CheckpointFileRecord {
            path: relative.into(),
            operation: "delete".into(),
            before_sha256: None,
            after_sha256: None,
            before_mode: None,
            after_mode: None,
            backup_path: None,
        });
    }
    let metadata = fs::symlink_metadata(&source)
        .map_err(|error| format!("Unable to inspect {relative}: {error}"))?;
    if metadata.file_type().is_symlink() {
        skipped.push(format!("{relative} (symbolic link)"));
        return Ok(CheckpointFileRecord {
            path: relative.into(),
            operation: "modify".into(),
            before_sha256: None,
            after_sha256: None,
            before_mode: None,
            after_mode: None,
            backup_path: None,
        });
    }
    if !metadata.is_file() {
        skipped.push(format!("{relative} (not a regular file)"));
        return Ok(CheckpointFileRecord {
            path: relative.into(),
            operation: "modify".into(),
            before_sha256: None,
            after_sha256: None,
            before_mode: None,
            after_mode: None,
            backup_path: None,
        });
    }
    if metadata.len() > MAX_FILE_BYTES {
        skipped.push(format!("{relative} ({} MiB)", metadata.len() / 1024 / 1024));
        return Ok(CheckpointFileRecord {
            path: relative.into(),
            operation: "modify".into(),
            before_sha256: None,
            after_sha256: None,
            before_mode: Some(file_mode(&metadata)),
            after_mode: None,
            backup_path: None,
        });
    }
    *total_bytes = total_bytes.saturating_add(metadata.len());
    if *total_bytes > MAX_TOTAL_BYTES {
        skipped.push(format!("{relative} (checkpoint total exceeds 512 MiB)"));
        return Ok(CheckpointFileRecord {
            path: relative.into(),
            operation: "modify".into(),
            before_sha256: None,
            after_sha256: None,
            before_mode: Some(file_mode(&metadata)),
            after_mode: None,
            backup_path: None,
        });
    }
    let backup = backup_root.join(&relative_path);
    if let Some(parent) = backup.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Unable to create checkpoint directory: {error}"))?;
    }
    fs::copy(&source, &backup).map_err(|error| format!("Unable to back up {relative}: {error}"))?;
    Ok(CheckpointFileRecord {
        path: relative.into(),
        operation: "modify".into(),
        before_sha256: Some(sha256_file(&source)?),
        after_sha256: None,
        before_mode: Some(file_mode(&metadata)),
        after_mode: None,
        backup_path: Some(backup.to_string_lossy().to_string()),
    })
}

fn create_checkpoint_impl(
    app: &AppHandle,
    workspace_id: String,
    root_path: String,
) -> CheckpointResult {
    let storage_root = match checkpoint_root(app) {
        Ok(value) => value,
        Err(error) => return result_error(error),
    };
    create_checkpoint_at(&storage_root, workspace_id, root_path)
}

fn create_checkpoint_at(
    storage_root: &Path,
    workspace_id: String,
    root_path: String,
) -> CheckpointResult {
    let root = match canonical_git_root(&root_path) {
        Ok(root) => root,
        Err(error) => {
            return result_error(format!(
                "Safe agent editing requires a Git repository: {error}"
            ))
        }
    };
    let checkpoint_id = format!("{}-{}", now_ms(), std::process::id());
    let directory = match checkpoint_dir_from_root(storage_root, &checkpoint_id) {
        Ok(value) => value,
        Err(error) => return result_error(error),
    };
    if let Err(error) = fs::create_dir_all(directory.join("files")) {
        return result_error(format!("Unable to create checkpoint: {error}"));
    }
    let files = match visible_files(&root) {
        Ok(value) => value,
        Err(error) => return result_error(error),
    };
    let head_commit = git_text(&root, &["rev-parse", "--verify", "HEAD"]).ok();
    let index_tree = match git_text(&root, &["write-tree"]) {
        Ok(value) if !value.is_empty() => Some(value),
        Ok(_) => None,
        Err(error) => {
            return result_error(format!(
                "Unable to checkpoint the Git index. Resolve index conflicts first: {error}"
            ))
        }
    };
    let mut records = Vec::with_capacity(files.len());
    let mut skipped = Vec::new();
    let mut total_bytes = 0;
    for relative in files {
        match snapshot_record(
            &root,
            &directory.join("files"),
            &relative,
            &mut total_bytes,
            &mut skipped,
        ) {
            Ok(record) => records.push(record),
            Err(error) => return result_error(error),
        }
    }
    if !skipped.is_empty() {
        let _ = fs::remove_dir_all(&directory);
        return CheckpointResult {
            skipped,
            error: Some("Checkpoint needs explicit approval for symbolic links, special files, files over 25 MiB, or snapshots over 512 MiB.".into()),
            ..Default::default()
        };
    }
    let manifest = CheckpointManifest {
        version: CHECKPOINT_VERSION.into(),
        checkpoint_id,
        workspace_id,
        root_path: root.to_string_lossy().to_string(),
        created_at: now_ms(),
        completed_at: None,
        head_commit,
        post_head_commit: None,
        index_tree,
        files: records,
        status: "open".into(),
    };
    if let Err(error) = write_manifest(&directory, &manifest) {
        let _ = fs::remove_dir_all(&directory);
        return result_error(error);
    }
    CheckpointResult {
        ok: true,
        manifest: Some(manifest),
        ..Default::default()
    }
}

fn finalize_checkpoint_impl(app: &AppHandle, checkpoint_id: String) -> CheckpointResult {
    let directory = match checkpoint_dir(app, &checkpoint_id) {
        Ok(value) => value,
        Err(error) => return result_error(error),
    };
    finalize_checkpoint_at(&directory)
}

fn finalize_checkpoint_at(directory: &Path) -> CheckpointResult {
    let mut manifest = match load_manifest(&directory) {
        Ok(value) => value,
        Err(error) => return result_error(error),
    };
    if manifest.status != "open" {
        return result_error(format!("Checkpoint is already {}", manifest.status));
    }
    let root = match canonical_git_root(&manifest.root_path) {
        Ok(value) => value,
        Err(error) => return result_error(error),
    };
    let mut by_path: BTreeMap<String, CheckpointFileRecord> = manifest
        .files
        .drain(..)
        .map(|record| (record.path.clone(), record))
        .collect();
    let current_paths = match visible_files(&root) {
        Ok(value) => value,
        Err(error) => return result_error(error),
    };
    let all_paths: BTreeSet<String> = by_path.keys().cloned().chain(current_paths).collect();
    let mut changed = Vec::new();
    for relative in all_paths {
        let relative_path = match safe_relative_path(&relative) {
            Ok(value) => value,
            Err(error) => return result_error(error),
        };
        let target = root.join(relative_path);
        let existing = by_path.remove(&relative);
        let before_sha = existing
            .as_ref()
            .and_then(|record| record.before_sha256.clone());
        let after = if target.exists() {
            let metadata = match fs::symlink_metadata(&target) {
                Ok(value) if value.is_file() && !value.file_type().is_symlink() => value,
                _ => {
                    return result_error(format!(
                        "Post-turn file is not a regular file: {relative}"
                    ))
                }
            };
            match sha256_file(&target) {
                Ok(hash) => Some((hash, file_mode(&metadata))),
                Err(error) => return result_error(error),
            }
        } else {
            None
        };
        let after_sha = after.as_ref().map(|value| value.0.clone());
        if before_sha == after_sha {
            continue;
        }
        let operation = match (before_sha.is_some(), after_sha.is_some()) {
            (false, true) => "add",
            (true, false) => "delete",
            _ => "modify",
        };
        changed.push(CheckpointFileRecord {
            path: relative,
            operation: operation.into(),
            before_sha256: before_sha,
            after_sha256: after_sha,
            before_mode: existing.as_ref().and_then(|record| record.before_mode),
            after_mode: after.map(|value| value.1),
            backup_path: existing.and_then(|record| record.backup_path),
        });
    }
    manifest.files = changed;
    manifest.completed_at = Some(now_ms());
    manifest.post_head_commit = git_text(&root, &["rev-parse", "--verify", "HEAD"]).ok();
    if let Err(error) = write_manifest(&directory, &manifest) {
        return result_error(error);
    }
    CheckpointResult {
        ok: true,
        manifest: Some(manifest),
        ..Default::default()
    }
}

fn current_hash(path: &Path) -> Result<Option<String>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let metadata = fs::symlink_metadata(path)
        .map_err(|error| format!("Unable to inspect {}: {error}", path.display()))?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err(format!("{} is not a regular file", path.display()));
    }
    sha256_file(path).map(Some)
}

fn restore_checkpoint_impl(app: &AppHandle, checkpoint_id: String) -> CheckpointResult {
    let directory = match checkpoint_dir(app, &checkpoint_id) {
        Ok(value) => value,
        Err(error) => return result_error(error),
    };
    restore_checkpoint_at(&directory)
}

fn restore_checkpoint_at(directory: &Path) -> CheckpointResult {
    let mut manifest = match load_manifest(&directory) {
        Ok(value) => value,
        Err(error) => return result_error(error),
    };
    if manifest.completed_at.is_none() || !matches!(manifest.status.as_str(), "open" | "conflicted")
    {
        return result_error("Checkpoint is not ready to undo");
    }
    let root = match canonical_git_root(&manifest.root_path) {
        Ok(value) => value,
        Err(error) => return result_error(error),
    };
    let current_head = git_text(&root, &["rev-parse", "--verify", "HEAD"]).ok();
    if current_head != manifest.post_head_commit {
        return CheckpointResult {
            conflicts: vec!["Git HEAD changed after the turn was finalized".into()],
            error: Some("Undo stopped because the repository history changed. Open a three-way review instead.".into()),
            ..Default::default()
        };
    }

    let mut conflicts = Vec::new();
    for record in &manifest.files {
        let relative = match safe_relative_path(&record.path) {
            Ok(value) => value,
            Err(error) => return result_error(error),
        };
        let target = root.join(relative);
        match current_hash(&target) {
            Ok(value) if value == record.after_sha256 => {}
            Ok(_) | Err(_) => conflicts.push(record.path.clone()),
        }
    }
    if !conflicts.is_empty() {
        manifest.status = "conflicted".into();
        let _ = write_manifest(&directory, &manifest);
        return CheckpointResult {
            conflicts,
            error: Some(
                "Some files changed after this turn. Workbench did not overwrite them.".into(),
            ),
            manifest: Some(manifest),
            ..Default::default()
        };
    }

    if manifest.head_commit != manifest.post_head_commit {
        if let Some(before_head) = manifest.head_commit.as_deref() {
            if let Err(error) = git_text(&root, &["reset", "--soft", before_head]) {
                return result_error(format!("Unable to restore the pre-turn Git HEAD: {error}"));
            }
        }
    }

    let mut restored = Vec::new();
    for record in &manifest.files {
        let relative = match safe_relative_path(&record.path) {
            Ok(value) => value,
            Err(error) => return result_error(error),
        };
        let target = root.join(relative);
        if record.before_sha256.is_none() {
            if target.exists() {
                if let Err(error) = fs::remove_file(&target) {
                    return result_error(format!("Unable to remove {}: {error}", record.path));
                }
            }
        } else {
            let Some(backup_path) = record.backup_path.as_ref() else {
                return result_error(format!("Checkpoint backup is missing for {}", record.path));
            };
            let backup = PathBuf::from(backup_path);
            if !backup.starts_with(&directory) || !backup.is_file() {
                return result_error(format!("Checkpoint backup is invalid for {}", record.path));
            }
            if let Some(parent) = target.parent() {
                if let Err(error) = fs::create_dir_all(parent) {
                    return result_error(format!("Unable to recreate a parent directory: {error}"));
                }
            }
            if let Err(error) = fs::copy(&backup, &target) {
                return result_error(format!("Unable to restore {}: {error}", record.path));
            }
            if let Err(error) = restore_mode(&target, record.before_mode) {
                return result_error(error);
            }
        }
        restored.push(record.path.clone());
    }

    if let Some(index_tree) = manifest.index_tree.as_deref() {
        if let Err(error) = git_text(&root, &["read-tree", index_tree]) {
            return result_error(format!(
                "Files were restored, but the Git staging state could not be restored: {error}"
            ));
        }
    }
    manifest.status = "undone".into();
    if let Err(error) = write_manifest(&directory, &manifest) {
        return result_error(error);
    }
    CheckpointResult {
        ok: true,
        manifest: Some(manifest),
        restored,
        ..Default::default()
    }
}

fn accept_checkpoint_impl(app: &AppHandle, checkpoint_id: String) -> CheckpointResult {
    let directory = match checkpoint_dir(app, &checkpoint_id) {
        Ok(value) => value,
        Err(error) => return result_error(error),
    };
    accept_checkpoint_at(&directory)
}

fn accept_checkpoint_at(directory: &Path) -> CheckpointResult {
    let mut manifest = match load_manifest(&directory) {
        Ok(value) => value,
        Err(error) => return result_error(error),
    };
    if manifest.completed_at.is_none() {
        return result_error("Finalize the turn before accepting it");
    }
    manifest.status = "accepted".into();
    if let Err(error) = write_manifest(&directory, &manifest) {
        return result_error(error);
    }
    CheckpointResult {
        ok: true,
        manifest: Some(manifest),
        ..Default::default()
    }
}

#[tauri::command]
pub async fn workbench_checkpoint_create(
    app: AppHandle,
    workspace_id: String,
    root_path: String,
) -> CheckpointResult {
    let handle = app.clone();
    crate::async_rt::spawn_blocking(move || {
        create_checkpoint_impl(&handle, workspace_id, root_path)
    })
    .await
    .unwrap_or_else(|error| result_error(error.to_string()))
}

#[tauri::command]
pub async fn workbench_checkpoint_finalize(
    app: AppHandle,
    checkpoint_id: String,
) -> CheckpointResult {
    let handle = app.clone();
    crate::async_rt::spawn_blocking(move || finalize_checkpoint_impl(&handle, checkpoint_id))
        .await
        .unwrap_or_else(|error| result_error(error.to_string()))
}

#[tauri::command]
pub async fn workbench_checkpoint_restore(
    app: AppHandle,
    checkpoint_id: String,
) -> CheckpointResult {
    let handle = app.clone();
    crate::async_rt::spawn_blocking(move || restore_checkpoint_impl(&handle, checkpoint_id))
        .await
        .unwrap_or_else(|error| result_error(error.to_string()))
}

#[tauri::command]
pub async fn workbench_checkpoint_accept(
    app: AppHandle,
    checkpoint_id: String,
) -> CheckpointResult {
    let handle = app.clone();
    crate::async_rt::spawn_blocking(move || accept_checkpoint_impl(&handle, checkpoint_id))
        .await
        .unwrap_or_else(|error| result_error(error.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git(root: &Path, args: &[&str]) -> String {
        let output = Command::new("git")
            .args(args)
            .current_dir(root)
            .output()
            .expect("run git fixture command");
        assert!(
            output.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout)
            .trim_end()
            .to_string()
    }

    fn fixture(name: &str) -> (PathBuf, PathBuf, PathBuf) {
        let base = std::env::temp_dir().join(format!(
            "workbench-checkpoint-{name}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base);
        let repo = base.join("repo");
        let storage = base.join("storage");
        fs::create_dir_all(&repo).unwrap();
        fs::create_dir_all(&storage).unwrap();
        git(&repo, &["init", "-q"]);
        git(
            &repo,
            &["config", "user.email", "workbench@example.invalid"],
        );
        git(&repo, &["config", "user.name", "Workbench Test"]);
        fs::write(repo.join("app.txt"), b"committed\n").unwrap();
        git(&repo, &["add", "app.txt"]);
        git(&repo, &["commit", "-q", "-m", "fixture"]);
        (base, repo, storage)
    }

    #[test]
    fn rejects_paths_that_can_escape_the_repository() {
        assert!(safe_relative_path("src/main.ts").is_ok());
        assert!(safe_relative_path("../secret.txt").is_err());
        assert!(safe_relative_path("/etc/passwd").is_err());
        assert!(safe_relative_path("").is_err());
    }

    #[test]
    fn hashes_file_contents_deterministically() {
        let directory = std::env::temp_dir().join(format!("workbench-hash-{}", std::process::id()));
        let _ = fs::remove_dir_all(&directory);
        fs::create_dir_all(&directory).unwrap();
        let path = directory.join("value.txt");
        fs::write(&path, b"hello").unwrap();
        assert_eq!(
            sha256_file(&path).unwrap(),
            "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
        );
        let _ = fs::remove_dir_all(&directory);
    }

    #[test]
    fn checkpoint_restores_a_dirty_repository_and_index() {
        let (base, repo, storage) = fixture("restore");
        fs::write(repo.join("app.txt"), b"dirty before\n").unwrap();
        fs::write(repo.join("notes.txt"), b"keep me\n").unwrap();

        let created = create_checkpoint_at(
            &storage,
            "workspace-test".into(),
            repo.to_string_lossy().into(),
        );
        assert!(created.ok, "checkpoint create failed: {:?}", created.error);
        let manifest = created.manifest.unwrap();
        let directory = storage.join(&manifest.checkpoint_id);

        fs::write(repo.join("app.txt"), b"agent result\n").unwrap();
        fs::write(repo.join("generated.txt"), b"new file\n").unwrap();
        git(&repo, &["add", "app.txt"]);

        let finalized = finalize_checkpoint_at(&directory);
        assert!(
            finalized.ok,
            "checkpoint finalize failed: {:?}",
            finalized.error
        );
        let paths: BTreeSet<_> = finalized
            .manifest
            .as_ref()
            .unwrap()
            .files
            .iter()
            .map(|record| record.path.as_str())
            .collect();
        assert!(paths.contains("app.txt"));
        assert!(paths.contains("generated.txt"));

        let restored = restore_checkpoint_at(&directory);
        assert!(
            restored.ok,
            "checkpoint restore failed: {:?}",
            restored.error
        );
        assert_eq!(
            fs::read_to_string(repo.join("app.txt")).unwrap(),
            "dirty before\n"
        );
        assert_eq!(
            fs::read_to_string(repo.join("notes.txt")).unwrap(),
            "keep me\n"
        );
        assert!(!repo.join("generated.txt").exists());
        let status = git(&repo, &["status", "--porcelain", "--untracked-files=all"]);
        assert!(status.lines().any(|line| line == " M app.txt"));
        assert!(status.lines().any(|line| line == "?? notes.txt"));
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn checkpoint_refuses_to_overwrite_a_concurrent_edit() {
        let (base, repo, storage) = fixture("conflict");
        let created = create_checkpoint_at(
            &storage,
            "workspace-test".into(),
            repo.to_string_lossy().into(),
        );
        assert!(created.ok);
        let directory = storage.join(created.manifest.unwrap().checkpoint_id);
        fs::write(repo.join("app.txt"), b"agent result\n").unwrap();
        assert!(finalize_checkpoint_at(&directory).ok);

        fs::write(repo.join("app.txt"), b"concurrent user edit\n").unwrap();
        let restored = restore_checkpoint_at(&directory);
        assert!(!restored.ok);
        assert_eq!(restored.conflicts, vec!["app.txt"]);
        assert_eq!(
            fs::read_to_string(repo.join("app.txt")).unwrap(),
            "concurrent user edit\n"
        );
        let _ = fs::remove_dir_all(&base);
    }
}
