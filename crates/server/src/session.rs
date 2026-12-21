use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use rand::RngCore;
use serde::Serialize;
use tokio::sync::{watch, RwLock};
use uuid::Uuid;

use schemaforge_db_core::{DatabaseDriver, DbEngine};

/// Generates a 256-bit cryptographically secure random hex token (64 chars).
pub fn generate_token() -> String {
    let mut bytes = [0u8; 32];
    rand::rng().fill_bytes(&mut bytes);
    let mut out = String::with_capacity(64);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

/// Constant-time byte slice comparison to prevent timing side-channels on tokens.
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// Public connection metadata returned to the frontend. Deliberately never contains passwords.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionSummary {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preset_id: Option<String>,
    pub engine: DbEngine,
    pub host: String,
    pub port: u16,
    pub database: String,
    pub username: String,
    pub server_version: String,
    pub connected_at: DateTime<Utc>,
}

pub struct ConnectionEntry {
    pub summary: ConnectionSummary,
    pub driver: Arc<dyn DatabaseDriver>,
}

struct SessionData {
    created_at: DateTime<Utc>,
    last_accessed: Instant,
    connections: HashMap<String, ConnectionEntry>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSnapshot {
    pub active: bool,
    pub connection_count: usize,
    pub ttl_seconds: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_at: Option<DateTime<Utc>>,
}

#[derive(Clone)]
pub struct SessionManager {
    sessions: Arc<RwLock<HashMap<String, SessionData>>>,
    ttl: Duration,
}

impl SessionManager {
    pub fn new(ttl: Duration) -> Self {
        Self {
            sessions: Arc::new(RwLock::new(HashMap::new())),
            ttl,
        }
    }

    pub fn ttl_seconds(&self) -> u64 {
        self.ttl.as_secs()
    }

    /// Creates a new isolated session and returns its 256-bit token.
    pub async fn create_session(&self) -> String {
        let id = generate_token();
        let data = SessionData {
            created_at: Utc::now(),
            last_accessed: Instant::now(),
            connections: HashMap::new(),
        };
        self.sessions.write().await.insert(id.clone(), data);
        id
    }

    /// Ensures the given session token exists and is not expired; otherwise creates a fresh one.
    pub async fn ensure_session(&self, existing_id: Option<&str>) -> String {
        if let Some(id) = existing_id {
            let mut map = self.sessions.write().await;
            if let Some(session) = map.get_mut(id) {
                if session.last_accessed.elapsed() <= self.ttl {
                    session.last_accessed = Instant::now();
                    return id.to_string();
                }
            }
        }
        self.create_session().await
    }

    pub async fn get_snapshot(&self, session_id: Option<&str>) -> SessionSnapshot {
        let Some(id) = session_id else {
            return SessionSnapshot {
                active: false,
                connection_count: 0,
                ttl_seconds: self.ttl_seconds(),
                created_at: None,
            };
        };

        let mut map = self.sessions.write().await;
        if let Some(session) = map.get_mut(id) {
            if session.last_accessed.elapsed() <= self.ttl {
                session.last_accessed = Instant::now();
                return SessionSnapshot {
                    active: true,
                    connection_count: session.connections.len(),
                    ttl_seconds: self.ttl_seconds(),
                    created_at: Some(session.created_at),
                };
            }
        }

        SessionSnapshot {
            active: false,
            connection_count: 0,
            ttl_seconds: self.ttl_seconds(),
            created_at: None,
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn add_connection(
        &self,
        session_id: &str,
        name: String,
        preset_id: Option<String>,
        engine: DbEngine,
        host: String,
        port: u16,
        database: String,
        username: String,
        server_version: String,
        driver: Arc<dyn DatabaseDriver>,
    ) -> ConnectionSummary {
        let conn_id = Uuid::new_v4().to_string();
        let summary = ConnectionSummary {
            id: conn_id.clone(),
            name,
            preset_id,
            engine,
            host,
            port,
            database,
            username,
            server_version,
            connected_at: Utc::now(),
        };

        let entry = ConnectionEntry {
            summary: summary.clone(),
            driver,
        };

        let mut map = self.sessions.write().await;
        let session = map.entry(session_id.to_string()).or_insert_with(|| SessionData {
            created_at: Utc::now(),
            last_accessed: Instant::now(),
            connections: HashMap::new(),
        });
        session.last_accessed = Instant::now();
        session.connections.insert(conn_id, entry);

        summary
    }

    pub async fn list_connections(&self, session_id: &str) -> Vec<ConnectionSummary> {
        let mut map = self.sessions.write().await;
        let Some(session) = map.get_mut(session_id) else {
            return Vec::new();
        };
        if session.last_accessed.elapsed() > self.ttl {
            return Vec::new();
        }
        session.last_accessed = Instant::now();
        let mut list: Vec<ConnectionSummary> = session
            .connections
            .values()
            .map(|c| c.summary.clone())
            .collect();
        list.sort_by_key(|c| c.connected_at);
        list
    }

    pub async fn get_driver(&self, session_id: &str, conn_id: &str) -> Option<Arc<dyn DatabaseDriver>> {
        let mut map = self.sessions.write().await;
        let session = map.get_mut(session_id)?;
        if session.last_accessed.elapsed() > self.ttl {
            return None;
        }
        session.last_accessed = Instant::now();
        session.connections.get(conn_id).map(|e| Arc::clone(&e.driver))
    }

    pub async fn get_connection(
        &self,
        session_id: &str,
        conn_id: &str,
    ) -> Option<(ConnectionSummary, Arc<dyn DatabaseDriver>)> {
        let mut map = self.sessions.write().await;
        let session = map.get_mut(session_id)?;
        if session.last_accessed.elapsed() > self.ttl {
            return None;
        }
        session.last_accessed = Instant::now();
        session
            .connections
            .get(conn_id)
            .map(|e| (e.summary.clone(), Arc::clone(&e.driver)))
    }

    pub async fn list_drivers(&self, session_id: &str) -> Vec<Arc<dyn DatabaseDriver>> {
        let mut map = self.sessions.write().await;
        let Some(session) = map.get_mut(session_id) else {
            return Vec::new();
        };
        if session.last_accessed.elapsed() > self.ttl {
            return Vec::new();
        }
        session.last_accessed = Instant::now();
        session
            .connections
            .values()
            .map(|e| Arc::clone(&e.driver))
            .collect()
    }

    pub async fn remove_connection(&self, session_id: &str, conn_id: &str) -> bool {
        let removed = {
            let mut map = self.sessions.write().await;
            let Some(session) = map.get_mut(session_id) else {
                return false;
            };
            session.last_accessed = Instant::now();
            session.connections.remove(conn_id)
        };

        if let Some(entry) = removed {
            let _ = entry.driver.close().await;
            true
        } else {
            false
        }
    }

    /// Destroys a single session and immediately closes all of its DB pools.
    pub async fn destroy_session(&self, session_id: &str) -> usize {
        let removed = self.sessions.write().await.remove(session_id);
        let Some(session) = removed else {
            return 0;
        };

        let count = session.connections.len();
        for (_, entry) in session.connections {
            let _ = entry.driver.close().await;
        }
        count
    }

    /// Closes and removes all sessions idle longer than `self.ttl`.
    pub async fn evict_expired(&self) -> usize {
        let expired: Vec<SessionData> = {
            let mut map = self.sessions.write().await;
            let expired_keys: Vec<String> = map
                .iter()
                .filter(|(_, s)| s.last_accessed.elapsed() > self.ttl)
                .map(|(k, _)| k.clone())
                .collect();

            expired_keys
                .into_iter()
                .filter_map(|k| map.remove(&k))
                .collect()
        };

        let count = expired.len();
        for session in expired {
            for (_, entry) in session.connections {
                let _ = entry.driver.close().await;
            }
        }
        count
    }

    /// Closes all active sessions and DB pools (called on graceful shutdown).
    pub async fn close_all(&self) {
        let all: Vec<SessionData> = {
            let mut map = self.sessions.write().await;
            map.drain().map(|(_, s)| s).collect()
        };

        for session in all {
            for (_, entry) in session.connections {
                let _ = entry.driver.close().await;
            }
        }
    }
}

pub fn spawn_cleanup_task(manager: SessionManager, mut shutdown_rx: watch::Receiver<bool>) {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(60));
        interval.tick().await; // skip immediate first tick
        loop {
            tokio::select! {
                _ = interval.tick() => {
                    let evicted = manager.evict_expired().await;
                    if evicted > 0 {
                        tracing::info!(evicted_sessions = evicted, "evicted expired sessions and closed pools");
                    }
                }
                _ = shutdown_rx.changed() => {
                    if *shutdown_rx.borrow() {
                        break;
                    }
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_trait::async_trait;
    use std::sync::atomic::{AtomicBool, Ordering};
    use schemaforge_db_core::{DbError, QueryOptions, QueryResult, ServerInfo};

    struct MockDriver {
        closed: Arc<AtomicBool>,
    }

    #[async_trait]
    impl DatabaseDriver for MockDriver {
        fn engine(&self) -> DbEngine {
            DbEngine::Postgres
        }

        async fn test_connection(&self) -> Result<ServerInfo, DbError> {
            Ok(ServerInfo {
                engine: DbEngine::Postgres,
                version: "Mock PG 16".to_string(),
                database: "test".to_string(),
                current_user: "student".to_string(),
                latency_ms: 1,
            })
        }

        async fn execute_query(&self, _sql: &str, _options: QueryOptions) -> Result<QueryResult, DbError> {
            Err(DbError::Unsupported("mock".to_string()))
        }

        async fn cancel_query(&self, _query_id: &str) -> Result<bool, DbError> {
            Ok(false)
        }

        async fn close(&self) -> Result<(), DbError> {
            self.closed.store(true, Ordering::SeqCst);
            Ok(())
        }
    }

    #[tokio::test]
    async fn sessions_are_strictly_isolated_and_logout_closes_only_own_pools() {
        let mgr = SessionManager::new(Duration::from_secs(60));
        let sess_a = mgr.create_session().await;
        let sess_b = mgr.create_session().await;

        let closed_a = Arc::new(AtomicBool::new(false));
        let closed_b = Arc::new(AtomicBool::new(false));

        let conn_a = mgr
            .add_connection(
                &sess_a,
                "A".into(),
                None,
                DbEngine::Postgres,
                "127.0.0.1".into(),
                5432,
                "db_a".into(),
                "user_a".into(),
                "PG 16".into(),
                Arc::new(MockDriver {
                    closed: Arc::clone(&closed_a),
                }),
            )
            .await;

        let conn_b = mgr
            .add_connection(
                &sess_b,
                "B".into(),
                None,
                DbEngine::Mssql,
                "127.0.0.1".into(),
                1433,
                "db_b".into(),
                "user_b".into(),
                "MSSQL 2022".into(),
                Arc::new(MockDriver {
                    closed: Arc::clone(&closed_b),
                }),
            )
            .await;

        // Session A only sees conn_a and cannot access or delete conn_b
        assert_eq!(mgr.list_connections(&sess_a).await.len(), 1);
        assert_eq!(mgr.list_connections(&sess_a).await[0].id, conn_a.id);
        assert!(mgr.get_driver(&sess_a, &conn_b.id).await.is_none());
        assert!(!mgr.remove_connection(&sess_a, &conn_b.id).await);
        assert!(!closed_b.load(Ordering::SeqCst));

        // Destroying session A closes only closed_a
        assert_eq!(mgr.destroy_session(&sess_a).await, 1);
        assert!(closed_a.load(Ordering::SeqCst));
        assert!(!closed_b.load(Ordering::SeqCst));
        assert_eq!(mgr.list_connections(&sess_b).await.len(), 1);
        assert_eq!(mgr.list_connections(&sess_b).await[0].id, conn_b.id);
    }

    #[tokio::test]
    async fn evict_expired_closes_idle_pools() {
        let mgr = SessionManager::new(Duration::from_millis(20));
        let sess = mgr.create_session().await;
        let closed = Arc::new(AtomicBool::new(false));
        mgr.add_connection(
            &sess,
            "Temp".into(),
            None,
            DbEngine::Postgres,
            "127.0.0.1".into(),
            5432,
            "db".into(),
            "u".into(),
            "v".into(),
            Arc::new(MockDriver {
                closed: Arc::clone(&closed),
            }),
        )
        .await;

        tokio::time::sleep(Duration::from_millis(40)).await;
        assert_eq!(mgr.evict_expired().await, 1);
        assert!(closed.load(Ordering::SeqCst));
        assert!(mgr.list_connections(&sess).await.is_empty());
    }

    #[test]
    fn constant_time_eq_works() {
        assert!(constant_time_eq(b"secret-token", b"secret-token"));
        assert!(!constant_time_eq(b"secret-token", b"secret-tokeN"));
        assert!(!constant_time_eq(b"short", b"longer"));
    }
}
