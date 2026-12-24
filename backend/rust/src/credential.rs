use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

use tokio::sync::watch;

#[derive(Clone)]
pub struct Credential {
    path: PathBuf,
    value: Arc<RwLock<Option<String>>>,
    changes: Arc<watch::Sender<u64>>,
}

impl Credential {
    pub fn load(path: &Path) -> Self {
        let value = match fs::read_to_string(path) {
            Ok(contents) => normalize(contents),
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error) => {
                eprintln!("读取登录凭据失败：{}，登录态置空。", error.kind());
                None
            }
        };
        let (changes, _) = watch::channel(0u64);
        Self {
            path: path.into(),
            value: Arc::new(RwLock::new(value)),
            changes: Arc::new(changes),
        }
    }

    pub fn subscribe(&self) -> watch::Receiver<u64> {
        self.changes.subscribe()
    }

    pub fn get(&self) -> Option<String> {
        self.value.read().unwrap().clone()
    }

    pub fn set(&self, value: Option<String>) -> io::Result<()> {
        let normalized = value.and_then(normalize);
        let result = {
            let mut current = self.value.write().unwrap();
            *current = normalized;
            write_file(&self.path, current.as_deref().unwrap_or_default())
        };
        self.changes
            .send_modify(|version| *version = version.wrapping_add(1));
        result
    }
}

fn normalize(raw: String) -> Option<String> {
    let cleaned = raw.replace(['\r', '\n'], "");
    let trimmed = cleaned.trim_matches(|character| character <= '\u{20}');
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

fn write_file(path: &Path, content: &str) -> io::Result<()> {
    let directory = path
        .parent()
        .filter(|directory| !directory.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let mut replacement = tempfile::NamedTempFile::new_in(directory)?;
    replacement.write_all(content.as_bytes())?;
    replacement
        .persist(path)
        .map(|_| ())
        .map_err(|error| error.error)
}
