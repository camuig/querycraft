//! History of executed queries: `history.json` in the app's data directory,
//! at most `MAX_ENTRIES` entries (older ones are trimmed).

use std::fs;
use std::path::{Path, PathBuf};

use chrono::Utc;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::error::AppResult;

const HISTORY_FILE: &str = "history.json";
const MAX_ENTRIES: usize = 1000;
/// Limit on the length of saved SQL text in history.
const MAX_SQL_LEN: usize = 10_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryHistoryEntry {
    pub id: String,
    pub connection_id: String,
    pub database: Option<String>,
    pub sql: String,
    /// ISO 8601
    pub executed_at: String,
    pub duration_ms: u64,
    pub success: bool,
}

pub struct History {
    file_path: PathBuf,
    entries: Mutex<Vec<QueryHistoryEntry>>,
}

impl History {
    /// Loads history from `<app_data_dir>/history.json`, creating the directory if needed.
    pub fn load(app: &tauri::AppHandle) -> AppResult<Self> {
        use tauri::Manager;

        let data_dir = app
            .path()
            .app_data_dir()
            .map_err(|e| crate::error::AppError::Other(format!("Failed to determine the data directory: {e}")))?;
        fs::create_dir_all(&data_dir)?;
        Self::load_from_path(data_dir.join(HISTORY_FILE))
    }

    /// Loads history from an arbitrary path; if the JSON is corrupted, backs it up to
    /// `<path>.bak` and starts with an empty history instead of failing startup.
    pub fn load_from_path(file_path: PathBuf) -> AppResult<Self> {
        let entries: Vec<QueryHistoryEntry> = if file_path.exists() {
            let raw = fs::read_to_string(&file_path)?;
            if raw.trim().is_empty() {
                Vec::new()
            } else {
                match serde_json::from_str(&raw) {
                    Ok(parsed) => parsed,
                    Err(e) => {
                        let backup_path = file_path.with_extension("json.bak");
                        log::warn!(
                            "Corrupted history file {}: {e}; backing up to {} and starting fresh",
                            file_path.display(),
                            backup_path.display()
                        );
                        let _ = fs::rename(&file_path, &backup_path);
                        Vec::new()
                    }
                }
            }
        } else {
            Vec::new()
        };

        Ok(Self {
            file_path,
            entries: Mutex::new(entries),
        })
    }

    /// History stored in an arbitrary file (for tests and debugging).
    pub fn at_path(file_path: PathBuf) -> Self {
        Self {
            file_path,
            entries: Mutex::new(Vec::new()),
        }
    }

    fn persist(&self, entries: &[QueryHistoryEntry]) -> AppResult<()> {
        let json = serde_json::to_vec_pretty(entries)?;
        write_atomic(&self.file_path, &json)?;
        Ok(())
    }

    /// Adds an entry to the front of history (newest first), trimming the SQL
    /// and the list to their limits, and saves to disk immediately.
    pub fn record(
        &self,
        connection_id: &str,
        database: Option<&str>,
        sql: &str,
        duration_ms: u64,
        success: bool,
    ) -> AppResult<()> {
        let truncated_sql: String = sql.chars().take(MAX_SQL_LEN).collect();
        let entry = QueryHistoryEntry {
            id: Uuid::new_v4().to_string(),
            connection_id: connection_id.to_string(),
            database: database.map(|s| s.to_string()),
            sql: truncated_sql,
            executed_at: Utc::now().to_rfc3339(),
            duration_ms,
            success,
        };

        let mut entries = self.entries.lock();
        entries.insert(0, entry);
        entries.truncate(MAX_ENTRIES);
        self.persist(&entries)
    }

    /// The last `limit` entries, newest first.
    pub fn list(&self, limit: usize) -> Vec<QueryHistoryEntry> {
        let entries = self.entries.lock();
        entries.iter().take(limit).cloned().collect()
    }

    pub fn clear(&self) -> AppResult<()> {
        let mut entries = self.entries.lock();
        entries.clear();
        self.persist(&entries)
    }
}

fn write_atomic(path: &Path, bytes: &[u8]) -> AppResult<()> {
    let tmp_path = path.with_extension("json.tmp");
    fs::write(&tmp_path, bytes)?;
    fs::rename(&tmp_path, path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::History;
    use std::fs;
    use std::path::PathBuf;

    struct TempFile(PathBuf);

    impl TempFile {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("querycraft-hist-{name}-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&dir).unwrap();
            Self(dir.join("history.json"))
        }
    }

    impl Drop for TempFile {
        fn drop(&mut self) {
            if let Some(parent) = self.0.parent() {
                let _ = fs::remove_dir_all(parent);
            }
        }
    }

    #[test]
    fn record_persists_atomically_and_reloads() {
        let tmp = TempFile::new("roundtrip");
        let h = History::load_from_path(tmp.0.clone()).unwrap();
        h.record("c1", Some("shop"), "SELECT 1", 12, true).unwrap();
        h.record("c1", None, "SELECT bad", 3, false).unwrap();

        assert!(!tmp.0.with_extension("json.tmp").exists());
        let reloaded = History::load_from_path(tmp.0.clone()).unwrap();
        let list = reloaded.list(10);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].sql, "SELECT bad");
        assert!(!list[0].success);
        assert_eq!(list[1].sql, "SELECT 1");
        assert_eq!(list[1].database.as_deref(), Some("shop"));
    }

    #[test]
    fn corrupted_history_file_is_backed_up_and_recovers_empty() {
        let tmp = TempFile::new("corrupt");
        fs::write(&tmp.0, "{not valid json").unwrap();

        let h = History::load_from_path(tmp.0.clone()).unwrap();
        assert!(h.list(10).is_empty());
        assert!(tmp.0.with_extension("json.bak").exists());

        h.record("c1", None, "SELECT 42", 5, true).unwrap();
        assert_eq!(History::load_from_path(tmp.0.clone()).unwrap().list(10).len(), 1);
    }
}
