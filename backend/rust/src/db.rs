use rusqlite::{Connection, OpenFlags};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::Semaphore;

const SCHEMA: &str = include_str!("schema.sql");
const READ_POOL_SIZE: usize = 8;
const STATEMENT_CACHE_CAPACITY: usize = 128;

struct PoolInner {
    path: PathBuf,
    readers: Mutex<Vec<Connection>>,
    writer: Mutex<Connection>,
    read_permits: Semaphore,
}

#[derive(Clone)]
pub struct Db {
    inner: Arc<PoolInner>,
}

#[derive(Debug, thiserror::Error)]
pub enum DbError {
    #[error(transparent)]
    Sqlite(#[from] rusqlite::Error),
    #[error(transparent)]
    Task(#[from] tokio::task::JoinError),
}

struct ReaderGuard {
    inner: Arc<PoolInner>,
    connection: Option<Connection>,
}

impl Drop for ReaderGuard {
    fn drop(&mut self) {
        if let Some(connection) = self.connection.take()
            && let Ok(mut pool) = self.inner.readers.lock()
        {
            pool.push(connection);
        }
    }
}

impl Db {
    pub async fn open(path: &Path) -> Result<Self, DbError> {
        let path = path.to_path_buf();
        let connection_path = path.clone();
        let connection = tokio::task::spawn_blocking(move || {
            let mut connection = Self::connect_writer(&connection_path)?;
            let transaction = connection.transaction()?;
            transaction.execute_batch(SCHEMA)?;
            transaction.commit()?;
            Ok::<_, rusqlite::Error>(connection)
        })
        .await??;
        Ok(Self {
            inner: Arc::new(PoolInner {
                path,
                readers: Mutex::new(Vec::with_capacity(READ_POOL_SIZE)),
                writer: Mutex::new(connection),
                read_permits: Semaphore::new(READ_POOL_SIZE),
            }),
        })
    }

    pub async fn run<T, F>(&self, operation: F) -> Result<T, DbError>
    where
        T: Send + 'static,
        F: FnOnce(&mut Connection) -> rusqlite::Result<T> + Send + 'static,
    {
        let inner = Arc::clone(&self.inner);
        let result = tokio::task::spawn_blocking(move || {
            let mut connection = inner
                .writer
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            operation(&mut connection)
        })
        .await??;
        Ok(result)
    }

    pub async fn read<T, F>(&self, operation: F) -> Result<T, DbError>
    where
        T: Send + 'static,
        F: FnOnce(&Connection) -> rusqlite::Result<T> + Send + 'static,
    {
        let permit = self
            .inner
            .read_permits
            .acquire()
            .await
            .expect("read semaphore is never closed");
        let inner = Arc::clone(&self.inner);
        let result = tokio::task::spawn_blocking(move || {
            let existing = inner
                .readers
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .pop();
            let connection = match existing {
                Some(connection) => connection,
                None => Self::connect_reader(&inner.path)?,
            };
            let guard = ReaderGuard {
                inner: Arc::clone(&inner),
                connection: Some(connection),
            };
            operation(guard.connection.as_ref().expect("reader present"))
        })
        .await;
        drop(permit);
        Ok(result??)
    }

    fn connect_writer(path: &Path) -> rusqlite::Result<Connection> {
        let connection = Connection::open(path)?;
        connection.busy_timeout(Duration::from_secs(10))?;
        connection.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA cache_size = -65536;
             PRAGMA temp_store = MEMORY;
             PRAGMA mmap_size = 268435456;",
        )?;
        connection.set_prepared_statement_cache_capacity(STATEMENT_CACHE_CAPACITY);
        Ok(connection)
    }

    fn connect_reader(path: &Path) -> rusqlite::Result<Connection> {
        let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
        let connection = Connection::open_with_flags(path, flags)?;
        connection.busy_timeout(Duration::from_secs(10))?;
        connection.execute_batch(
            "PRAGMA query_only = ON;
             PRAGMA cache_size = -32768;
             PRAGMA temp_store = MEMORY;
             PRAGMA mmap_size = 268435456;",
        )?;
        connection.set_prepared_statement_cache_capacity(STATEMENT_CACHE_CAPACITY);
        Ok(connection)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn wal_files_stay_until_database_is_dropped() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("weibo.db");
        let wal = dir.path().join("weibo.db-wal");
        let shm = dir.path().join("weibo.db-shm");

        for _ in 0..2 {
            let db = Db::open(&path).await.unwrap();
            let _: i64 = db
                .read(|connection| connection.query_row("SELECT 1", [], |row| row.get(0)))
                .await
                .unwrap();
            assert!(wal.is_file());
            assert!(shm.is_file());
            drop(db);
            assert!(!wal.exists());
            assert!(!shm.exists());
        }
    }
}
