use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::sync::RwLock;
use uuid::Uuid;

use schemaforge_db_core::ImportFormat;

#[derive(Debug, Clone)]
pub struct StoredUpload {
    pub id: String,
    pub session_id: String,
    pub file_name: String,
    pub file_size: usize,
    pub format: ImportFormat,
    pub path: PathBuf,
    pub created_at: Instant,
}

#[derive(Clone, Default)]
pub struct UploadStore {
    items: Arc<RwLock<HashMap<String, StoredUpload>>>,
}

impl UploadStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn save(
        &self,
        session_id: &str,
        file_name: String,
        format: ImportFormat,
        bytes: &[u8],
    ) -> std::io::Result<StoredUpload> {
        let id = Uuid::new_v4().to_string();
        let dir = std::env::temp_dir().join("schemaforge-uploads");
        tokio::fs::create_dir_all(&dir).await?;
        let path = dir.join(format!("{id}.bin"));
        tokio::fs::write(&path, bytes).await?;

        let entry = StoredUpload {
            id: id.clone(),
            session_id: session_id.to_string(),
            file_name,
            file_size: bytes.len(),
            format,
            path,
            created_at: Instant::now(),
        };

        self.items.write().await.insert(id, entry.clone());
        Ok(entry)
    }

    pub async fn get_for_session(&self, session_id: &str, upload_id: &str) -> Option<StoredUpload> {
        let map = self.items.read().await;
        map.get(upload_id)
            .filter(|u| u.session_id == session_id)
            .cloned()
    }

    pub async fn remove(&self, upload_id: &str) {
        let removed = self.items.write().await.remove(upload_id);
        if let Some(entry) = removed {
            let _ = tokio::fs::remove_file(&entry.path).await;
        }
    }

    pub async fn remove_for_session(&self, session_id: &str) {
        let to_remove: Vec<StoredUpload> = {
            let mut map = self.items.write().await;
            let keys: Vec<String> = map
                .iter()
                .filter(|(_, v)| v.session_id == session_id)
                .map(|(k, _)| k.clone())
                .collect();
            keys.into_iter().filter_map(|k| map.remove(&k)).collect()
        };
        for entry in to_remove {
            let _ = tokio::fs::remove_file(&entry.path).await;
        }
    }

    pub async fn evict_older_than(&self, max_age: Duration) {
        let expired: Vec<StoredUpload> = {
            let mut map = self.items.write().await;
            let keys: Vec<String> = map
                .iter()
                .filter(|(_, v)| v.created_at.elapsed() > max_age)
                .map(|(k, _)| k.clone())
                .collect();
            keys.into_iter().filter_map(|k| map.remove(&k)).collect()
        };
        for entry in expired {
            let _ = tokio::fs::remove_file(&entry.path).await;
        }
    }

    pub async fn clear_all(&self) {
        let all: Vec<StoredUpload> = {
            let mut map = self.items.write().await;
            map.drain().map(|(_, v)| v).collect()
        };
        for entry in all {
            let _ = tokio::fs::remove_file(&entry.path).await;
        }
    }
}
