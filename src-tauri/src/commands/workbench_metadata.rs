use crate::app_data;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::Deserialize;
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::AppHandle;

const SCHEMA_VERSION: i64 = 1;
const MAX_METADATA_BYTES: usize = 1_000_000;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or_default()
}

fn valid_identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 160
        && value.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.')
        })
}

fn database_path(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app_data::app_data_dir(app)?.join("workbench");
    fs::create_dir_all(&directory)
        .map_err(|error| format!("Unable to create Workbench metadata directory: {error}"))?;
    Ok(directory.join("workbench.sqlite3"))
}

fn apply_schema(transaction: &Transaction<'_>) -> Result<(), rusqlite::Error> {
    transaction.execute_batch(
        "CREATE TABLE IF NOT EXISTS workspace_metadata (
            workspace_id TEXT NOT NULL,
            key TEXT NOT NULL,
            value_json TEXT NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (workspace_id, key)
        );
        CREATE TABLE IF NOT EXISTS session_index (
            workspace_id TEXT NOT NULL,
            session_id TEXT NOT NULL,
            runtime TEXT NOT NULL,
            source_path TEXT,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (workspace_id, session_id)
        );
        CREATE TABLE IF NOT EXISTS checkpoint_manifest (
            checkpoint_id TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL,
            manifest_json TEXT NOT NULL,
            status TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS worktree_record (
            session_id TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL,
            branch_name TEXT NOT NULL,
            worktree_path TEXT NOT NULL,
            status TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS project_intelligence (
            workspace_id TEXT PRIMARY KEY,
            intelligence_json TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        );",
    )?;
    transaction.pragma_update(None, "user_version", SCHEMA_VERSION)?;
    Ok(())
}

fn initialize_database(path: &Path) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let mut connection = Connection::open(path).map_err(|error| error.to_string())?;
    connection
        .pragma_update(None, "journal_mode", "WAL")
        .map_err(|error| error.to_string())?;
    connection
        .pragma_update(None, "foreign_keys", true)
        .map_err(|error| error.to_string())?;
    let current_version = connection
        .pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0))
        .map_err(|error| error.to_string())?;
    if current_version > SCHEMA_VERSION {
        return Err(format!(
            "Workbench metadata schema {current_version} is newer than supported schema {SCHEMA_VERSION}"
        ));
    }
    if current_version < SCHEMA_VERSION
        && path.exists()
        && path.metadata().map(|m| m.len() > 0).unwrap_or(false)
    {
        let backup = path.with_extension(format!("sqlite3.backup-{}", now_ms()));
        fs::copy(path, backup)
            .map_err(|error| format!("Unable to back up metadata before migration: {error}"))?;
    }
    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;
    apply_schema(&transaction).map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())
}

fn read_metadata(path: &Path, workspace_id: &str, key: &str) -> Result<Option<Value>, String> {
    initialize_database(path)?;
    let connection = Connection::open(path).map_err(|error| error.to_string())?;
    let raw = connection
        .query_row(
            "SELECT value_json FROM workspace_metadata WHERE workspace_id = ?1 AND key = ?2",
            params![workspace_id, key],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    raw.map(|value| serde_json::from_str(&value).map_err(|error| error.to_string()))
        .transpose()
}

fn write_metadata(path: &Path, workspace_id: &str, key: &str, value: &Value) -> Result<(), String> {
    initialize_database(path)?;
    let encoded = serde_json::to_string(value).map_err(|error| error.to_string())?;
    if encoded.len() > MAX_METADATA_BYTES {
        return Err("Workbench metadata value exceeds the 1 MB limit".into());
    }
    let connection = Connection::open(path).map_err(|error| error.to_string())?;
    connection
        .execute(
            "INSERT INTO workspace_metadata (workspace_id, key, value_json, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(workspace_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
            params![workspace_id, key, encoded, now_ms()],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionIndexInput {
    session_id: String,
    #[serde(default)]
    source_path: Option<String>,
}

fn replace_session_index(
    path: &Path,
    workspace_id: &str,
    sessions: &[SessionIndexInput],
) -> Result<(), String> {
    initialize_database(path)?;
    let mut connection = Connection::open(path).map_err(|error| error.to_string())?;
    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;
    transaction
        .execute(
            "DELETE FROM session_index WHERE workspace_id = ?1 AND runtime = 'claude'",
            params![workspace_id],
        )
        .map_err(|error| error.to_string())?;
    for session in sessions.iter().take(5_000) {
        if !valid_identifier(&session.session_id) {
            continue;
        }
        transaction
            .execute(
                "INSERT INTO session_index (workspace_id, session_id, runtime, source_path, updated_at)
                 VALUES (?1, ?2, 'claude', ?3, ?4)",
                params![workspace_id, session.session_id, session.source_path, now_ms()],
            )
            .map_err(|error| error.to_string())?;
    }
    transaction.commit().map_err(|error| error.to_string())
}

fn upsert_checkpoint(
    path: &Path,
    workspace_id: &str,
    checkpoint_id: &str,
    status: &str,
    manifest: &Value,
) -> Result<(), String> {
    initialize_database(path)?;
    let encoded = serde_json::to_string(manifest).map_err(|error| error.to_string())?;
    if encoded.len() > MAX_METADATA_BYTES {
        return Err("Checkpoint manifest exceeds the 1 MB metadata limit".into());
    }
    Connection::open(path)
        .map_err(|error| error.to_string())?
        .execute(
            "INSERT INTO checkpoint_manifest (checkpoint_id, workspace_id, manifest_json, status, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(checkpoint_id) DO UPDATE SET manifest_json = excluded.manifest_json, status = excluded.status, updated_at = excluded.updated_at",
            params![checkpoint_id, workspace_id, encoded, status, now_ms()],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

fn upsert_worktree(
    path: &Path,
    workspace_id: &str,
    session_id: &str,
    branch_name: &str,
    worktree_path: &str,
    status: &str,
) -> Result<(), String> {
    initialize_database(path)?;
    if branch_name.len() > 512 || worktree_path.len() > 4_096 || status.len() > 80 {
        return Err("Worktree metadata exceeds its size limit".into());
    }
    Connection::open(path)
        .map_err(|error| error.to_string())?
        .execute(
            "INSERT INTO worktree_record (session_id, workspace_id, branch_name, worktree_path, status, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(session_id) DO UPDATE SET branch_name = excluded.branch_name, worktree_path = excluded.worktree_path, status = excluded.status, updated_at = excluded.updated_at",
            params![session_id, workspace_id, branch_name, worktree_path, status, now_ms()],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn workbench_metadata_get(
    app: AppHandle,
    workspace_id: String,
    key: String,
) -> Result<Option<Value>, String> {
    if !valid_identifier(&workspace_id) || !valid_identifier(&key) {
        return Err("Invalid Workbench metadata key".into());
    }
    let path = database_path(&app)?;
    crate::async_rt::spawn_blocking(move || read_metadata(&path, &workspace_id, &key))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn workbench_metadata_set(
    app: AppHandle,
    workspace_id: String,
    key: String,
    value: Value,
) -> Result<(), String> {
    if !valid_identifier(&workspace_id) || !valid_identifier(&key) {
        return Err("Invalid Workbench metadata key".into());
    }
    let path = database_path(&app)?;
    crate::async_rt::spawn_blocking(move || write_metadata(&path, &workspace_id, &key, &value))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn workbench_session_index_replace(
    app: AppHandle,
    workspace_id: String,
    sessions: Vec<SessionIndexInput>,
) -> Result<(), String> {
    if !valid_identifier(&workspace_id) {
        return Err("Invalid workspace identifier".into());
    }
    let path = database_path(&app)?;
    crate::async_rt::spawn_blocking(move || replace_session_index(&path, &workspace_id, &sessions))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn workbench_checkpoint_index_upsert(
    app: AppHandle,
    workspace_id: String,
    checkpoint_id: String,
    status: String,
    manifest: Value,
) -> Result<(), String> {
    if !valid_identifier(&workspace_id)
        || !valid_identifier(&checkpoint_id)
        || !valid_identifier(&status)
    {
        return Err("Invalid checkpoint metadata identifier".into());
    }
    let path = database_path(&app)?;
    crate::async_rt::spawn_blocking(move || {
        upsert_checkpoint(&path, &workspace_id, &checkpoint_id, &status, &manifest)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn workbench_worktree_index_upsert(
    app: AppHandle,
    workspace_id: String,
    session_id: String,
    branch_name: String,
    worktree_path: String,
    status: String,
) -> Result<(), String> {
    if !valid_identifier(&workspace_id) || !valid_identifier(&session_id) {
        return Err("Invalid worktree metadata identifier".into());
    }
    let path = database_path(&app)?;
    crate::async_rt::spawn_blocking(move || {
        upsert_worktree(
            &path,
            &workspace_id,
            &session_id,
            &branch_name,
            &worktree_path,
            &status,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sqlite_metadata_migrates_and_round_trips_json() {
        let directory = std::env::temp_dir().join(format!("workbench-metadata-{}", now_ms()));
        let path = directory.join("workbench.sqlite3");
        let value = serde_json::json!({ "previewUrl": "http://127.0.0.1:5173", "width": 1024 });
        write_metadata(&path, "workspace-1", "preview.config", &value).unwrap();
        assert_eq!(
            read_metadata(&path, "workspace-1", "preview.config").unwrap(),
            Some(value)
        );
        let connection = Connection::open(&path).unwrap();
        let version: i64 = connection
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn metadata_identifiers_are_bounded() {
        assert!(valid_identifier("workspace-1"));
        assert!(valid_identifier("preview.config"));
        assert!(!valid_identifier("../escape"));
        assert!(!valid_identifier(""));
    }

    #[test]
    fn sqlite_indexes_sessions_checkpoints_and_worktrees() {
        let directory = std::env::temp_dir().join(format!("workbench-index-{}", now_ms()));
        let path = directory.join("workbench.sqlite3");
        replace_session_index(
            &path,
            "workspace-1",
            &[SessionIndexInput {
                session_id: "session-1".into(),
                source_path: None,
            }],
        )
        .unwrap();
        upsert_checkpoint(
            &path,
            "workspace-1",
            "checkpoint-1",
            "open",
            &serde_json::json!({ "checkpointId": "checkpoint-1" }),
        )
        .unwrap();
        upsert_worktree(
            &path,
            "workspace-1",
            "session-1",
            "workbench/session-1",
            "/tmp/worktree",
            "dirty",
        )
        .unwrap();
        let connection = Connection::open(&path).unwrap();
        for table in ["session_index", "checkpoint_manifest", "worktree_record"] {
            let count: i64 = connection
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                    row.get(0)
                })
                .unwrap();
            assert_eq!(count, 1, "{table}");
        }
        let _ = fs::remove_dir_all(directory);
    }
}
