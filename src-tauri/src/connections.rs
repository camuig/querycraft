//! Storage for connection configurations: `connections.json` in the app's config directory
//! plus secrets in the [`SecretStore`] (the database password is stored under the connection
//! id, the SSH password or key passphrase under `<id>/ssh`).

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::db::DbKind;
use crate::error::{AppError, AppResult};
use crate::secrets::SecretStore;

const CONNECTIONS_FILE: &str = "connections.json";

/// Which secret of a connection is meant: the keyring account name is derived from it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Secret {
    /// The database password (keyring account = connection id, as in earlier versions).
    Password,
    /// The SSH password or private-key passphrase (keyring account = `<id>/ssh`).
    Ssh,
}

impl Secret {
    fn account(self, id: &str) -> String {
        match self {
            Secret::Password => id.to_string(),
            Secret::Ssh => format!("{id}/ssh"),
        }
    }
}

/// How the SSH tunnel authenticates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SshAuth {
    #[default]
    Password,
    Key,
    Agent,
}

/// SSH tunnel settings: the database is reached through a port forwarded over this host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshConfig {
    pub host: String,
    pub port: u16,
    pub user: String,
    #[serde(default)]
    pub auth: SshAuth,
    /// Private key file for `SshAuth::Key`.
    #[serde(default)]
    pub key_path: Option<String>,
}

/// Everything a driver needs besides the configuration: the database password
/// and the SSH password / passphrase, each `None` when unknown.
#[derive(Debug, Clone, Default)]
pub struct Credentials {
    pub password: Option<String>,
    pub ssh_secret: Option<String>,
}

impl Credentials {
    pub fn password(password: Option<String>) -> Self {
        Self {
            password,
            ssh_secret: None,
        }
    }
}

/// What's actually stored on disk — without the password and without the computed `hasPassword`.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredConnection {
    id: String,
    name: String,
    /// Missing in configs written before multi-engine support: those are MySQL.
    #[serde(default)]
    kind: DbKind,
    host: String,
    port: u16,
    user: String,
    #[serde(default)]
    database: Option<String>,
    #[serde(default)]
    ssl: bool,
    /// Verify the server certificate when SSL is on. Missing in configs written
    /// before this field existed; defaults to the secure choice.
    #[serde(default = "default_true")]
    ssl_verify: bool,
    /// PEM file with the CA certificate(s) that sign the server certificate.
    #[serde(default)]
    ssl_ca_path: Option<String>,
    #[serde(default)]
    color: Option<String>,
    /// Database file for file-based engines (SQLite); `host`/`port`/`user` are unused then.
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    ssh: Option<SshConfig>,
    /// Missing in configs written before the AI assistant existed; defaults to
    /// the fullest access (query, error and schema metadata).
    #[serde(default)]
    ai_access: AiAccess,
    #[serde(default)]
    read_only: bool,
}

fn default_true() -> bool {
    true
}

/// How much of this connection the AI assistant may see.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AiAccess {
    /// Query text, errors, and schema metadata (table/column names, DDL).
    #[default]
    Schema,
    /// Only the query text and its error — no schema metadata.
    Query,
    /// The AI assistant is disabled for this connection.
    Off,
}

/// Public connection configuration (contract with the frontend).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionConfig {
    pub id: String,
    pub name: String,
    pub kind: DbKind,
    pub host: String,
    pub port: u16,
    pub user: String,
    pub database: Option<String>,
    pub ssl: bool,
    pub ssl_verify: bool,
    pub ssl_ca_path: Option<String>,
    pub color: Option<String>,
    pub path: Option<String>,
    pub ssh: Option<SshConfig>,
    /// Whether the database password is saved in the keyring or kept for this session.
    pub has_password: bool,
    /// Whether the SSH password / passphrase is saved in the keyring or kept for this session.
    pub has_ssh_secret: bool,
    pub ai_access: AiAccess,
    pub read_only: bool,
}

/// What the frontend sends when saving/testing a connection.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionInput {
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub kind: DbKind,
    pub host: String,
    pub port: u16,
    pub user: String,
    pub password: Option<String>,
    pub save_password: bool,
    pub database: Option<String>,
    pub ssl: bool,
    #[serde(default = "default_true")]
    pub ssl_verify: bool,
    #[serde(default)]
    pub ssl_ca_path: Option<String>,
    pub color: Option<String>,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub ssh: Option<SshConfig>,
    /// SSH password or key passphrase; follows the `save_password` policy like the database password.
    #[serde(default)]
    pub ssh_secret: Option<String>,
    #[serde(default)]
    pub ai_access: AiAccess,
    #[serde(default)]
    pub read_only: bool,
}

impl ConnectionInput {
    /// The part of the input the drivers need (everything except the name, color and password policy).
    pub fn to_view(&self) -> StoredConnectionView {
        StoredConnectionView {
            kind: self.kind,
            host: self.host.clone(),
            port: self.port,
            user: self.user.clone(),
            database: self.database.clone(),
            ssl: self.ssl,
            ssl_verify: self.ssl_verify,
            ssl_ca_path: self.ssl_ca_path.clone(),
            path: self.path.clone(),
            ssh: self.ssh.clone(),
        }
    }

    /// The secrets typed into the dialog.
    pub fn credentials(&self) -> Credentials {
        Credentials {
            password: self.password.clone(),
            ssh_secret: self.ssh_secret.clone(),
        }
    }
}

pub struct ConnectionStore {
    file_path: PathBuf,
    connections: Mutex<Vec<StoredConnection>>,
    secrets: SecretStore,
    /// Secrets entered in this session but not saved to the secret store
    /// (savePassword = false), keyed by account. Lets connect/test use them
    /// until the app is closed.
    session_passwords: Mutex<HashMap<String, String>>,
}

impl ConnectionStore {
    /// Loads the list of connections from `<app_config_dir>/connections.json`,
    /// creating the directory/file if needed.
    pub fn load(app: &tauri::AppHandle) -> AppResult<Self> {
        use tauri::Manager;

        let config_dir = app
            .path()
            .app_config_dir()
            .map_err(|e| AppError::Other(format!("Failed to determine the config directory: {e}")))?;
        fs::create_dir_all(&config_dir)?;
        let file_path = config_dir.join(CONNECTIONS_FILE);

        let connections: Vec<StoredConnection> = if file_path.exists() {
            let raw = fs::read_to_string(&file_path)?;
            if raw.trim().is_empty() {
                Vec::new()
            } else {
                serde_json::from_str(&raw)?
            }
        } else {
            Vec::new()
        };

        let secrets = SecretStore::for_build(&config_dir);
        if secrets.is_file() {
            log::info!("development build: connection secrets are kept in a plain file, not the keyring");
        }

        Ok(Self {
            file_path,
            connections: Mutex::new(connections),
            secrets,
            session_passwords: Mutex::new(HashMap::new()),
        })
    }

    fn persist(&self, connections: &[StoredConnection]) -> AppResult<()> {
        let json = serde_json::to_vec_pretty(connections)?;
        fs::write(&self.file_path, json)?;
        Ok(())
    }

    /// Applies the password policy to one secret: save it to the secret store, drop it
    /// from the store, or keep it for this session only.
    fn store_secret(&self, account: &str, secret: Option<String>, save: bool) -> AppResult<()> {
        if save {
            if let Some(secret) = secret {
                self.secrets.set(account, &secret)?;
                self.session_passwords.lock().remove(account);
            }
        } else {
            self.secrets.delete(account)?;
            if let Some(secret) = secret {
                self.session_passwords.lock().insert(account.to_string(), secret);
            }
        }
        Ok(())
    }

    fn to_config(&self, stored: &StoredConnection) -> ConnectionConfig {
        ConnectionConfig {
            id: stored.id.clone(),
            name: stored.name.clone(),
            kind: stored.kind,
            host: stored.host.clone(),
            port: stored.port,
            user: stored.user.clone(),
            database: stored.database.clone(),
            ssl: stored.ssl,
            ssl_verify: stored.ssl_verify,
            ssl_ca_path: stored.ssl_ca_path.clone(),
            color: stored.color.clone(),
            path: stored.path.clone(),
            ssh: stored.ssh.clone(),
            has_password: self.get_secret(&stored.id, Secret::Password).is_some(),
            has_ssh_secret: stored.ssh.as_ref().is_some_and(|s| s.auth != SshAuth::Agent)
                && self.get_secret(&stored.id, Secret::Ssh).is_some(),
            ai_access: stored.ai_access,
            read_only: stored.read_only,
        }
    }

    pub fn list(&self) -> AppResult<Vec<ConnectionConfig>> {
        let connections = self.connections.lock();
        Ok(connections.iter().map(|c| self.to_config(c)).collect())
    }

    pub fn get(&self, id: &str) -> AppResult<ConnectionConfig> {
        let connections = self.connections.lock();
        connections
            .iter()
            .find(|c| c.id == id)
            .map(|c| self.to_config(c))
            .ok_or_else(|| AppError::ConnectionNotFound(id.to_string()))
    }

    /// Internal config (without serializing `hasPassword`) — needed by the connection code.
    pub(crate) fn get_stored(&self, id: &str) -> AppResult<StoredConnectionView> {
        let connections = self.connections.lock();
        connections
            .iter()
            .find(|c| c.id == id)
            .map(|c| StoredConnectionView {
                kind: c.kind,
                host: c.host.clone(),
                port: c.port,
                user: c.user.clone(),
                database: c.database.clone(),
                ssl: c.ssl,
                ssl_verify: c.ssl_verify,
                ssl_ca_path: c.ssl_ca_path.clone(),
                path: c.path.clone(),
                ssh: c.ssh.clone(),
            })
            .ok_or_else(|| AppError::ConnectionNotFound(id.to_string()))
    }

    pub fn save(&self, input: ConnectionInput) -> AppResult<ConnectionConfig> {
        let id = input.id.clone().unwrap_or_else(|| Uuid::new_v4().to_string());

        let stored = StoredConnection {
            id: id.clone(),
            name: input.name,
            kind: input.kind,
            host: input.host,
            port: input.port,
            user: input.user,
            database: input.database,
            ssl: input.ssl,
            ssl_verify: input.ssl_verify,
            ssl_ca_path: input.ssl_ca_path,
            color: input.color,
            path: input.path,
            ssh: input.ssh,
            ai_access: input.ai_access,
            read_only: input.read_only,
        };

        let previous_ssh_auth = {
            let mut connections = self.connections.lock();
            if let Some(existing) = connections.iter_mut().find(|c| c.id == id) {
                let prev_auth = existing.ssh.as_ref().map(|s| s.auth);
                *existing = stored.clone();
                self.persist(&connections)?;
                prev_auth
            } else {
                connections.push(stored.clone());
                self.persist(&connections)?;
                None
            }
        };

        self.store_secret(&Secret::Password.account(&id), input.password, input.save_password)?;
        let ssh_account = Secret::Ssh.account(&id);
        if let Some(ssh) = stored.ssh.as_ref().filter(|s| s.auth != SshAuth::Agent) {
            let auth_changed = previous_ssh_auth.is_some() && previous_ssh_auth != Some(ssh.auth);
            if input.ssh_secret.is_none() && auth_changed {
                self.secrets.delete(&ssh_account)?;
                self.session_passwords.lock().remove(&ssh_account);
            } else {
                self.store_secret(&ssh_account, input.ssh_secret, input.save_password)?;
            }
        } else {
            // The tunnel was switched off or uses the SSH agent: its secret is no longer needed anywhere.
            self.secrets.delete(&ssh_account)?;
            self.session_passwords.lock().remove(&ssh_account);
        }

        self.get(&id)
    }

    pub fn delete(&self, id: &str) -> AppResult<()> {
        {
            let mut connections = self.connections.lock();
            connections.retain(|c| c.id != id);
            self.persist(&connections)?;
        }
        for secret in [Secret::Password, Secret::Ssh] {
            let account = secret.account(id);
            self.session_passwords.lock().remove(&account);
            self.secrets.delete(&account)?;
        }
        Ok(())
    }

    /// A secret of the connection: the secret store first, then the session cache.
    pub fn get_secret(&self, id: &str, secret: Secret) -> Option<String> {
        let account = secret.account(id);
        self.secrets
            .get(&account)
            .or_else(|| self.session_passwords.lock().get(&account).cloned())
    }

    /// Both secrets of the connection, for opening it.
    pub fn get_credentials(&self, id: &str) -> Credentials {
        Credentials {
            password: self.get_secret(id, Secret::Password),
            ssh_secret: self.get_secret(id, Secret::Ssh),
        }
    }

    /// Resolves credentials for testing a connection: newly typed secrets take precedence,
    /// while omitted secrets fall back to stored or session secrets for an existing `input.id`.
    pub fn resolve_credentials(&self, input: &ConnectionInput) -> Credentials {
        let existing_id = input.id.as_deref();
        let password = input
            .password
            .clone()
            .or_else(|| existing_id.and_then(|id| self.get_secret(id, Secret::Password)));

        let ssh_secret = match input.ssh.as_ref() {
            Some(ssh) if ssh.auth != SshAuth::Agent => input.ssh_secret.clone().or_else(|| {
                let id = existing_id?;
                let stored_auth = self
                    .connections
                    .lock()
                    .iter()
                    .find(|c| c.id == id)
                    .and_then(|c| c.ssh.as_ref())
                    .map(|s| s.auth);
                (stored_auth == Some(ssh.auth))
                    .then(|| self.get_secret(id, Secret::Ssh))
                    .flatten()
            }),
            _ => None,
        };

        Credentials { password, ssh_secret }
    }

    /// The secret store backing this connection store. Reused by the AI
    /// assistant module for provider API keys (account `ai/<providerId>`) so
    /// there is only ever one writer of the dev-build secrets file.
    pub fn secrets(&self) -> &SecretStore {
        &self.secrets
    }
}

/// Internal representation of a connection without the serializable `hasPassword` —
/// what the drivers get to open a connection.
#[derive(Debug, Clone)]
pub struct StoredConnectionView {
    pub kind: DbKind,
    pub host: String,
    pub port: u16,
    pub user: String,
    pub database: Option<String>,
    pub ssl: bool,
    /// Verify the server certificate and host name (only matters when `ssl` is on).
    pub ssl_verify: bool,
    /// PEM file with the CA certificate(s) that sign the server certificate.
    pub ssl_ca_path: Option<String>,
    /// Database file for file-based engines (SQLite).
    pub path: Option<String>,
    /// Reach the database through an SSH tunnel.
    pub ssh: Option<SshConfig>,
}

#[cfg(test)]
impl ConnectionStore {
    fn for_test(dir: &std::path::Path) -> Self {
        fs::create_dir_all(dir).unwrap();
        Self {
            file_path: dir.join(CONNECTIONS_FILE),
            connections: Mutex::new(Vec::new()),
            secrets: SecretStore::file(dir.join("secrets.json")),
            session_passwords: Mutex::new(HashMap::new()),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;

    use super::{AiAccess, ConnectionInput, ConnectionStore, Secret, SshAuth, SshConfig, StoredConnection};
    use crate::db::DbKind;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(label: &str) -> Self {
            let path = std::env::temp_dir().join(format!("querycraft-conn-{label}-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn base_input(id: Option<&str>) -> ConnectionInput {
        ConnectionInput {
            id: id.map(str::to_string),
            name: "prod".to_string(),
            kind: DbKind::Postgres,
            host: "db1.example.com".to_string(),
            port: 5432,
            user: "app".to_string(),
            password: Some("db-secret".to_string()),
            save_password: true,
            database: Some("shop".to_string()),
            ssl: false,
            ssl_verify: true,
            ssl_ca_path: None,
            color: None,
            path: None,
            ssh: Some(SshConfig {
                host: "bastion.example.com".to_string(),
                port: 22,
                user: "deploy".to_string(),
                auth: SshAuth::Password,
                key_path: None,
            }),
            ssh_secret: Some("ssh-secret".to_string()),
            ai_access: AiAccess::Schema,
            read_only: false,
        }
    }

    #[test]
    fn stored_connection_without_kind_is_mysql() {
        let json = r#"{"id":"a","name":"n","host":"h","port":3306,"user":"u"}"#;
        let stored: StoredConnection = serde_json::from_str(json).unwrap();
        assert_eq!(stored.kind, DbKind::Mysql);
        assert!(stored.path.is_none());
    }

    #[test]
    fn stored_connection_without_ssh_or_ca_has_none() {
        let json = r#"{"id":"a","name":"n","host":"h","port":3306,"user":"u"}"#;
        let stored: StoredConnection = serde_json::from_str(json).unwrap();
        assert!(stored.ssh.is_none());
        assert!(stored.ssl_ca_path.is_none());
    }

    #[test]
    fn stored_connection_keeps_ssh_settings() {
        let json = r#"{"id":"a","name":"n","host":"h","port":5432,"user":"u","ssl_ca_path":"/ca.pem",
            "ssh":{"host":"bastion","port":22,"user":"deploy","auth":"key","keyPath":"/k"}}"#;
        let stored: StoredConnection = serde_json::from_str(json).unwrap();
        let ssh = stored.ssh.unwrap();
        assert_eq!(ssh.auth, SshAuth::Key);
        assert_eq!(ssh.key_path.as_deref(), Some("/k"));
        assert_eq!(stored.ssl_ca_path.as_deref(), Some("/ca.pem"));
    }

    #[test]
    fn secret_accounts_keep_the_password_account_unchanged() {
        assert_eq!(Secret::Password.account("abc"), "abc");
        assert_eq!(Secret::Ssh.account("abc"), "abc/ssh");
    }

    #[test]
    fn stored_connection_keeps_kind_and_path() {
        let json = r#"{"id":"a","name":"n","kind":"sqlite","host":"","port":0,"user":"","path":"/tmp/x.db"}"#;
        let stored: StoredConnection = serde_json::from_str(json).unwrap();
        assert_eq!(stored.kind, DbKind::Sqlite);
        assert_eq!(stored.path.as_deref(), Some("/tmp/x.db"));
    }

    #[test]
    fn stored_connection_without_ssl_verify_defaults_to_verifying() {
        let json = r#"{"id":"a","name":"n","host":"h","port":3306,"user":"u","ssl":true}"#;
        let stored: StoredConnection = serde_json::from_str(json).unwrap();
        assert!(stored.ssl);
        assert!(stored.ssl_verify);
    }

    #[test]
    fn stored_connection_keeps_explicit_ssl_verify() {
        let json = r#"{"id":"a","name":"n","host":"h","port":3306,"user":"u","ssl":true,"ssl_verify":false}"#;
        let stored: StoredConnection = serde_json::from_str(json).unwrap();
        assert!(!stored.ssl_verify);
    }

    #[test]
    fn stored_connection_without_ai_access_defaults_to_schema() {
        let json = r#"{"id":"a","name":"n","host":"h","port":3306,"user":"u"}"#;
        let stored: StoredConnection = serde_json::from_str(json).unwrap();
        assert_eq!(stored.ai_access, AiAccess::Schema);
    }

    #[test]
    fn stored_connection_keeps_an_explicit_ai_access() {
        let json = r#"{"id":"a","name":"n","host":"h","port":3306,"user":"u","ai_access":"off"}"#;
        let stored: StoredConnection = serde_json::from_str(json).unwrap();
        assert_eq!(stored.ai_access, AiAccess::Off);
    }

    #[test]
    fn ai_access_serializes_to_lowercase_json_values() {
        assert_eq!(serde_json::to_string(&AiAccess::Schema).unwrap(), "\"schema\"");
        assert_eq!(serde_json::to_string(&AiAccess::Query).unwrap(), "\"query\"");
        assert_eq!(serde_json::to_string(&AiAccess::Off).unwrap(), "\"off\"");
    }

    #[test]
    fn ai_access_default_is_schema() {
        assert_eq!(AiAccess::default(), AiAccess::Schema);
    }

    #[test]
    fn connection_input_without_ai_access_defaults_to_schema() {
        let json = r#"{"name":"n","host":"h","port":3306,"user":"u","password":null,
            "savePassword":false,"database":null,"ssl":false,"color":null}"#;
        let input: super::ConnectionInput = serde_json::from_str(json).unwrap();
        assert_eq!(input.ai_access, AiAccess::Schema);
    }

    #[test]
    fn connection_input_keeps_an_explicit_camel_case_ai_access() {
        let json = r#"{"name":"n","host":"h","port":3306,"user":"u","password":null,
            "savePassword":false,"database":null,"ssl":false,"color":null,"aiAccess":"query"}"#;
        let input: super::ConnectionInput = serde_json::from_str(json).unwrap();
        assert_eq!(input.ai_access, AiAccess::Query);
    }

    #[test]
    fn stored_connection_without_read_only_defaults_to_false() {
        let json = r#"{"id":"a","name":"n","host":"h","port":3306,"user":"u"}"#;
        let stored: StoredConnection = serde_json::from_str(json).unwrap();
        assert!(!stored.read_only);
    }

    #[test]
    fn save_keeps_saved_password_and_ssh_secret_when_editing_host() {
        let dir = TempDir::new("edit-host");
        let store = ConnectionStore::for_test(&dir.0);

        let created = store.save(base_input(None)).unwrap();
        assert!(created.has_password);
        assert!(created.has_ssh_secret);

        let mut edit = base_input(Some(&created.id));
        edit.host = "db2.example.com".to_string();
        edit.password = None;
        edit.ssh_secret = None;
        let updated = store.save(edit).unwrap();

        assert_eq!(updated.host, "db2.example.com");
        assert!(updated.has_password);
        assert!(updated.has_ssh_secret);
        let creds = store.get_credentials(&created.id);
        assert_eq!(creds.password.as_deref(), Some("db-secret"));
        assert_eq!(creds.ssh_secret.as_deref(), Some("ssh-secret"));
    }

    #[test]
    fn resolve_credentials_falls_back_to_saved_secrets_for_existing_connection() {
        let dir = TempDir::new("resolve-saved");
        let store = ConnectionStore::for_test(&dir.0);
        let created = store.save(base_input(None)).unwrap();

        let mut test_input = base_input(Some(&created.id));
        test_input.host = "db2.example.com".to_string();
        test_input.password = None;
        test_input.ssh_secret = None;

        let creds = store.resolve_credentials(&test_input);
        assert_eq!(creds.password.as_deref(), Some("db-secret"));
        assert_eq!(creds.ssh_secret.as_deref(), Some("ssh-secret"));
    }

    #[test]
    fn resolve_credentials_falls_back_to_session_secrets() {
        let dir = TempDir::new("resolve-session");
        let store = ConnectionStore::for_test(&dir.0);

        let mut create = base_input(None);
        create.save_password = false;
        let created = store.save(create).unwrap();

        assert!(created.has_password);
        assert!(created.has_ssh_secret);

        let mut test_input = base_input(Some(&created.id));
        test_input.host = "db2.example.com".to_string();
        test_input.password = None;
        test_input.ssh_secret = None;
        test_input.save_password = false;

        let creds = store.resolve_credentials(&test_input);
        assert_eq!(creds.password.as_deref(), Some("db-secret"));
        assert_eq!(creds.ssh_secret.as_deref(), Some("ssh-secret"));

        let updated = store.save(test_input).unwrap();
        assert!(updated.has_password);
        assert!(updated.has_ssh_secret);
        assert_eq!(
            store.get_credentials(&created.id).password.as_deref(),
            Some("db-secret")
        );
    }

    #[test]
    fn resolve_credentials_prefers_newly_typed_secrets_over_stored_ones() {
        let dir = TempDir::new("resolve-override");
        let store = ConnectionStore::for_test(&dir.0);
        let created = store.save(base_input(None)).unwrap();

        let mut test_input = base_input(Some(&created.id));
        test_input.password = Some("new-db".to_string());
        test_input.ssh_secret = Some("new-ssh".to_string());

        let creds = store.resolve_credentials(&test_input);
        assert_eq!(creds.password.as_deref(), Some("new-db"));
        assert_eq!(creds.ssh_secret.as_deref(), Some("new-ssh"));

        let stored = store.get_credentials(&created.id);
        assert_eq!(stored.password.as_deref(), Some("db-secret"));
        assert_eq!(stored.ssh_secret.as_deref(), Some("ssh-secret"));
    }

    #[test]
    fn resolve_credentials_does_not_reuse_ssh_secret_across_auth_mode_change() {
        let dir = TempDir::new("resolve-auth-change");
        let store = ConnectionStore::for_test(&dir.0);
        let created = store.save(base_input(None)).unwrap();

        let mut to_key = base_input(Some(&created.id));
        to_key.password = None;
        to_key.ssh_secret = None;
        to_key.ssh = Some(SshConfig {
            host: "bastion.example.com".to_string(),
            port: 22,
            user: "deploy".to_string(),
            auth: SshAuth::Key,
            key_path: Some("~/.ssh/id_ed25519".to_string()),
        });
        let key_creds = store.resolve_credentials(&to_key);
        assert_eq!(key_creds.password.as_deref(), Some("db-secret"));
        assert_eq!(key_creds.ssh_secret, None);

        let mut to_agent = to_key;
        to_agent.ssh = Some(SshConfig {
            host: "bastion.example.com".to_string(),
            port: 22,
            user: "deploy".to_string(),
            auth: SshAuth::Agent,
            key_path: None,
        });
        let agent_creds = store.resolve_credentials(&to_agent);
        assert_eq!(agent_creds.password.as_deref(), Some("db-secret"));
        assert_eq!(agent_creds.ssh_secret, None);
    }

    #[test]
    fn resolve_credentials_ignores_store_for_new_connection() {
        let dir = TempDir::new("resolve-new");
        let store = ConnectionStore::for_test(&dir.0);
        store.save(base_input(None)).unwrap();

        let mut new_input = base_input(None);
        new_input.password = None;
        new_input.ssh_secret = None;
        let creds = store.resolve_credentials(&new_input);
        assert_eq!(creds.password, None);
        assert_eq!(creds.ssh_secret, None);
    }

    #[test]
    fn save_clears_saved_password_when_save_password_is_unchecked() {
        let dir = TempDir::new("clear-password");
        let store = ConnectionStore::for_test(&dir.0);
        let created = store.save(base_input(None)).unwrap();
        assert!(created.has_password);

        let mut edit = base_input(Some(&created.id));
        edit.password = None;
        edit.ssh_secret = None;
        edit.save_password = false;
        let updated = store.save(edit).unwrap();

        assert!(!updated.has_password);
        assert!(!updated.has_ssh_secret);
        let creds = store.get_credentials(&created.id);
        assert_eq!(creds.password, None);
        assert_eq!(creds.ssh_secret, None);
    }

    #[test]
    fn save_clears_stale_ssh_secret_when_auth_mode_changes_or_tunnel_disabled() {
        let dir = TempDir::new("clear-ssh-secret");
        let store = ConnectionStore::for_test(&dir.0);
        let created = store.save(base_input(None)).unwrap();

        let mut to_key = base_input(Some(&created.id));
        to_key.password = None;
        to_key.ssh_secret = None;
        to_key.ssh = Some(SshConfig {
            host: "bastion.example.com".to_string(),
            port: 22,
            user: "deploy".to_string(),
            auth: SshAuth::Key,
            key_path: Some("~/.ssh/id_ed25519".to_string()),
        });
        let updated = store.save(to_key).unwrap();
        assert!(!updated.has_ssh_secret);
        assert_eq!(store.get_credentials(&created.id).ssh_secret, None);

        let mut with_passphrase = base_input(Some(&created.id));
        with_passphrase.password = None;
        with_passphrase.ssh = Some(SshConfig {
            host: "bastion.example.com".to_string(),
            port: 22,
            user: "deploy".to_string(),
            auth: SshAuth::Key,
            key_path: Some("~/.ssh/id_ed25519".to_string()),
        });
        with_passphrase.ssh_secret = Some("passphrase".to_string());
        let updated = store.save(with_passphrase).unwrap();
        assert!(updated.has_ssh_secret);

        let mut to_agent = base_input(Some(&created.id));
        to_agent.password = None;
        to_agent.ssh_secret = None;
        to_agent.ssh = Some(SshConfig {
            host: "bastion.example.com".to_string(),
            port: 22,
            user: "deploy".to_string(),
            auth: SshAuth::Agent,
            key_path: None,
        });
        let updated = store.save(to_agent).unwrap();
        assert!(!updated.has_ssh_secret);
        assert_eq!(store.get_credentials(&created.id).ssh_secret, None);

        let mut re_added = base_input(Some(&created.id));
        re_added.password = None;
        let updated = store.save(re_added).unwrap();
        assert!(updated.has_ssh_secret);

        let mut disabled = base_input(Some(&created.id));
        disabled.password = None;
        disabled.ssh = None;
        disabled.ssh_secret = None;
        let updated = store.save(disabled).unwrap();
        assert!(!updated.has_ssh_secret);
        assert_eq!(store.get_credentials(&created.id).ssh_secret, None);
    }
}
