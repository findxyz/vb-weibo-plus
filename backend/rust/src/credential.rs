use std::collections::BTreeMap;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use std::time::{SystemTime, UNIX_EPOCH};

use jiff::fmt::rfc2822;
use serde::{Deserialize, Serialize};
use tokio::sync::watch;

const SSO_SUBP_RENEW_WINDOW_SEC: i64 = 24 * 3600;
const SSO_ALF_RENEW_WINDOW_SEC: i64 = 24 * 24 * 3600;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredCookie {
    pub name: String,
    pub value: String,
    pub domain: String,
    #[serde(default = "default_path")]
    pub path: String,
    #[serde(default)]
    pub expires: i64,
}

fn default_path() -> String {
    "/".to_owned()
}

impl StoredCookie {
    pub fn new(
        name: impl Into<String>,
        value: impl Into<String>,
        domain: impl Into<String>,
        path: impl Into<String>,
        expires: i64,
    ) -> Self {
        let name = name.into().trim().to_owned();
        let value = value.into().trim().to_owned();
        let domain = normalize_domain(&domain.into());
        let path_raw = path.into();
        let path = if path_raw.trim().is_empty() {
            "/".to_owned()
        } else {
            path_raw.trim().to_owned()
        };
        Self {
            name,
            value,
            domain,
            path,
            expires: expires.max(0),
        }
    }

    pub fn key(&self) -> String {
        format!("{}|{}|{}", bare_domain(&self.domain), self.path, self.name)
    }

    pub fn is_expired_at(&self, now_epoch_sec: i64) -> bool {
        self.expires > 0 && self.expires <= now_epoch_sec
    }

    pub fn matches_host(&self, host: &str) -> bool {
        let host = host.trim().to_ascii_lowercase();
        if host.is_empty() || self.domain.is_empty() {
            return false;
        }
        if let Some(suffix) = self.domain.strip_prefix('.') {
            host == suffix || host.ends_with(&self.domain)
        } else {
            host == self.domain
        }
    }

    pub fn matches_path(&self, request_path: &str) -> bool {
        let normalized = if request_path.trim().is_empty() {
            "/"
        } else {
            request_path.trim()
        };
        if self.path == "/" {
            return true;
        }
        if normalized == self.path {
            return true;
        }
        if let Some(rest) = normalized.strip_prefix(&self.path) {
            return self.path.ends_with('/') || rest.starts_with('/');
        }
        false
    }
}

pub fn normalize_domain(domain: &str) -> String {
    let trimmed = domain.trim().to_ascii_lowercase();
    if trimmed.is_empty() {
        ".weibo.com".to_owned()
    } else {
        trimmed
    }
}

pub fn bare_domain(domain: &str) -> String {
    let normalized = normalize_domain(domain);
    normalized
        .strip_prefix('.')
        .unwrap_or(&normalized)
        .to_owned()
}

pub fn is_allowed_domain(domain: &str) -> bool {
    let bare = bare_domain(domain);
    bare == "weibo.com"
        || bare.ends_with(".weibo.com")
        || bare == "sina.com.cn"
        || bare.ends_with(".sina.com.cn")
        || bare == "weibo.cn"
        || bare.ends_with(".weibo.cn")
}

pub fn now_epoch_sec() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0)
}

#[derive(Clone, Default)]
pub struct CookieJar {
    cookies: BTreeMap<String, StoredCookie>,
}

impl CookieJar {
    pub fn from_cookies(items: Vec<StoredCookie>) -> Self {
        let mut jar = Self::default();
        for cookie in items {
            jar.put(cookie);
        }
        jar
    }

    pub fn from_raw_header(raw: &str) -> Self {
        let mut jar = Self::default();
        for part in raw.split(';') {
            let trimmed = part.trim();
            let Some((name, value)) = trimmed.split_once('=') else {
                continue;
            };
            let name = name.trim();
            if !name.is_empty() {
                jar.put(StoredCookie::new(name, value.trim(), ".weibo.com", "/", 0));
            }
        }
        jar
    }

    pub fn is_empty(&self) -> bool {
        self.cookies.is_empty()
    }

    pub fn snapshot(&self) -> Vec<StoredCookie> {
        self.cookies.values().cloned().collect()
    }

    pub fn snapshot_map(&self) -> BTreeMap<String, StoredCookie> {
        self.cookies.clone()
    }

    pub fn put(&mut self, cookie: StoredCookie) {
        if cookie.name.is_empty() || !is_allowed_domain(&cookie.domain) {
            return;
        }
        self.cookies.insert(cookie.key(), cookie);
    }

    pub fn apply_set_cookie(&mut self, request_host: &str, header_value: &str, now_sec: i64) {
        let mut segments = header_value.split(';');
        let Some(first) = segments.next().map(str::trim) else {
            return;
        };
        let Some((name, value)) = first.split_once('=') else {
            return;
        };
        let name = name.trim();
        let value = value.trim();
        if name.is_empty() {
            return;
        }
        let mut domain = if request_host.trim().is_empty() {
            ".weibo.com".to_owned()
        } else {
            request_host.trim().to_ascii_lowercase()
        };
        let mut path = "/".to_owned();
        let mut expires = 0i64;
        let mut has_max_age = false;
        let mut deleted = false;
        for segment in segments {
            let attr = segment.trim();
            if attr.is_empty() {
                continue;
            }
            let (attr_name, attr_value) = match attr.split_once('=') {
                Some((k, v)) => (k.trim().to_ascii_lowercase(), v.trim()),
                None => (attr.to_ascii_lowercase(), ""),
            };
            match attr_name.as_str() {
                "domain" if !attr_value.is_empty() => {
                    domain = if attr_value.starts_with('.') {
                        attr_value.to_ascii_lowercase()
                    } else {
                        format!(".{}", attr_value.to_ascii_lowercase())
                    };
                }
                "path" if !attr_value.is_empty() => {
                    path = attr_value.to_owned();
                }
                "max-age" => {
                    if let Ok(max_age) = attr_value.parse::<i64>() {
                        has_max_age = true;
                        if max_age <= 0 {
                            deleted = true;
                            expires = 0;
                        } else {
                            deleted = false;
                            expires = now_sec.saturating_add(max_age);
                        }
                    }
                }
                "expires" => {
                    if !has_max_age && let Some(parsed) = parse_expires_epoch_sec(attr_value) {
                        if parsed <= now_sec {
                            deleted = true;
                        } else {
                            expires = parsed;
                        }
                    }
                }
                _ => {}
            }
        }
        let candidate = StoredCookie::new(name, value, domain, path, expires);
        if !is_allowed_domain(&candidate.domain) {
            return;
        }
        if !request_host.trim().is_empty()
            && is_allowed_domain(request_host)
            && !candidate.matches_host(request_host)
        {
            return;
        }
        if deleted || value.is_empty() || value.eq_ignore_ascii_case("deleted") {
            self.cookies.remove(&candidate.key());
            return;
        }
        self.cookies.insert(candidate.key(), candidate);
    }

    pub fn cookie_header_for(&self, host: &str, path: &str, now_sec: i64) -> String {
        let mut selected = BTreeMap::new();
        for cookie in self.cookies.values() {
            if cookie.is_expired_at(now_sec) || cookie.value.is_empty() {
                continue;
            }
            if cookie.matches_host(host) && cookie.matches_path(path) {
                selected.insert(cookie.name.as_str(), cookie.value.as_str());
            }
        }
        selected
            .into_iter()
            .map(|(name, value)| format!("{name}={value}"))
            .collect::<Vec<_>>()
            .join("; ")
    }

    pub fn has_sso_cookies(&self, now_sec: i64) -> bool {
        self.cookies.values().any(|cookie| {
            if cookie.is_expired_at(now_sec) || cookie.value.is_empty() {
                return false;
            }
            let bare = bare_domain(&cookie.domain);
            (cookie.name == "ALC" && bare == "login.sina.com.cn")
                || (cookie.name == "SUB" && bare == "sina.com.cn")
        })
    }

    pub fn should_proactively_renew_sso(&self, now_sec: i64) -> bool {
        if !self.has_sso_cookies(now_sec) {
            return false;
        }
        if let Some(subp_exp) = self.find_expires("SUBP", "sina.com.cn", now_sec) {
            return subp_exp <= now_sec.saturating_add(SSO_SUBP_RENEW_WINDOW_SEC);
        }
        if let Some(alf_exp) = self.find_alf_expires(now_sec) {
            return alf_exp <= now_sec.saturating_add(SSO_ALF_RENEW_WINDOW_SEC);
        }
        false
    }

    pub fn has_mutated_sso(&self, baseline: &BTreeMap<String, StoredCookie>) -> bool {
        for (key, cookie) in &self.cookies {
            let bare = bare_domain(&cookie.domain);
            let is_sso = (cookie.name == "ALC" && bare == "login.sina.com.cn")
                || (cookie.name == "SUB" && (bare == "sina.com.cn" || bare == "weibo.com"));
            if !is_sso {
                continue;
            }
            match baseline.get(key) {
                Some(prev) if prev.value == cookie.value => {}
                _ => return true,
            }
        }
        false
    }

    pub fn has_same_core_credentials(&self, baseline: &BTreeMap<String, StoredCookie>) -> bool {
        self.same_core_cookie_value(baseline, "weibo.com", "SUB")
            && self.same_core_cookie_value(baseline, "login.sina.com.cn", "ALC")
    }

    fn same_core_cookie_value(
        &self,
        baseline: &BTreeMap<String, StoredCookie>,
        target_bare: &str,
        name: &str,
    ) -> bool {
        find_core_value(baseline, target_bare, name)
            == find_core_value(&self.cookies, target_bare, name)
    }

    pub fn merge_staged_delta(
        &mut self,
        baseline: &BTreeMap<String, StoredCookie>,
        staged: &CookieJar,
    ) -> bool {
        let mut changed = false;
        for (key, next) in &staged.cookies {
            if baseline.get(key) != Some(next) {
                self.cookies.insert(key.clone(), next.clone());
                changed = true;
            }
        }
        for key in baseline.keys() {
            if !staged.cookies.contains_key(key) && self.cookies.remove(key).is_some() {
                changed = true;
            }
        }
        changed
    }

    fn find_expires(&self, name: &str, target_bare: &str, now_sec: i64) -> Option<i64> {
        self.cookies.values().find_map(|cookie| {
            (cookie.name == name
                && bare_domain(&cookie.domain) == target_bare
                && cookie.expires > now_sec)
                .then_some(cookie.expires)
        })
    }

    fn find_alf_expires(&self, now_sec: i64) -> Option<i64> {
        let mut fallback = None;
        for cookie in self.cookies.values() {
            if cookie.name != "ALF" {
                continue;
            }
            let bare = bare_domain(&cookie.domain);
            if bare != "weibo.com" && bare != "sina.com.cn" {
                continue;
            }
            if cookie.expires > now_sec {
                if bare == "weibo.com" {
                    return Some(cookie.expires);
                }
                fallback = Some(cookie.expires);
            } else if cookie.expires == 0
                && fallback.is_none()
                && let Ok(parsed) = cookie.value.trim().parse::<i64>()
                && parsed > now_sec
            {
                fallback = Some(parsed);
            }
        }
        fallback
    }
}

fn find_core_value<'a>(
    source: &'a BTreeMap<String, StoredCookie>,
    target_bare: &str,
    name: &str,
) -> &'a str {
    source
        .values()
        .find(|cookie| cookie.name == name && bare_domain(&cookie.domain) == target_bare)
        .map(|cookie| cookie.value.as_str())
        .unwrap_or("")
}

fn parse_expires_epoch_sec(raw: &str) -> Option<i64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(zoned) = rfc2822::parse(trimmed) {
        return Some(zoned.timestamp().as_second());
    }
    let normalized = trimmed.replace('-', " ");
    rfc2822::parse(&normalized)
        .ok()
        .map(|zoned| zoned.timestamp().as_second())
}

struct StoredState {
    raw: Option<String>,
    jar: CookieJar,
    prefer_raw: bool,
}

impl StoredState {
    fn from_parts(raw: Option<String>, jar: CookieJar, prefer_raw: bool) -> Self {
        Self {
            raw,
            jar,
            prefer_raw,
        }
    }
}

#[derive(Clone)]
pub struct Credential {
    path: PathBuf,
    state: Arc<RwLock<StoredState>>,
    changes: Arc<watch::Sender<u64>>,
}

impl Credential {
    pub fn load(path: &Path) -> Self {
        let state = match fs::read_to_string(path) {
            Ok(contents) => parse_persisted(&contents),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                StoredState::from_parts(None, CookieJar::default(), true)
            }
            Err(error) => {
                eprintln!("读取登录凭据失败：{}，登录态置空。", error.kind());
                StoredState::from_parts(None, CookieJar::default(), true)
            }
        };
        let (changes, _) = watch::channel(0u64);
        Self {
            path: path.into(),
            state: Arc::new(RwLock::new(state)),
            changes: Arc::new(changes),
        }
    }

    pub fn subscribe(&self) -> watch::Receiver<u64> {
        self.changes.subscribe()
    }

    pub fn get(&self) -> Option<String> {
        let guard = self.state.read().unwrap();
        if guard.prefer_raw || guard.jar.is_empty() {
            return guard.raw.clone();
        }
        let header = guard
            .jar
            .cookie_header_for("weibo.com", "/", now_epoch_sec());
        if !header.is_empty() {
            Some(header)
        } else {
            guard.raw.clone()
        }
    }

    pub fn snapshot_jar(&self) -> CookieJar {
        self.state.read().unwrap().jar.clone()
    }

    pub fn has_sso_cookies(&self) -> bool {
        self.state
            .read()
            .unwrap()
            .jar
            .has_sso_cookies(now_epoch_sec())
    }

    pub fn should_proactively_renew_sso(&self) -> bool {
        self.state
            .read()
            .unwrap()
            .jar
            .should_proactively_renew_sso(now_epoch_sec())
    }

    pub fn set(&self, value: Option<String>) -> io::Result<()> {
        let normalized = value.and_then(|v| {
            let cleaned = v.replace(['\r', '\n'], "");
            let trimmed = cleaned.trim_matches(|ch| ch <= '\u{20}');
            (!trimmed.is_empty()).then(|| trimmed.to_owned())
        });
        let jar = normalized
            .as_deref()
            .map(CookieJar::from_raw_header)
            .unwrap_or_default();
        let disk_text = normalized.clone().unwrap_or_default();
        {
            let mut guard = self.state.write().unwrap();
            *guard = StoredState::from_parts(normalized, jar, true);
        }
        self.changes
            .send_modify(|version| *version = version.wrapping_add(1));
        self.write_file(&disk_text)
    }

    pub fn set_cookies(&self, cookies: Vec<StoredCookie>) -> io::Result<()> {
        let jar = CookieJar::from_cookies(cookies);
        let weibo_header = jar.cookie_header_for("weibo.com", "/", now_epoch_sec());
        let raw = (!weibo_header.is_empty()).then_some(weibo_header);
        let disk_text = if jar.is_empty() {
            String::new()
        } else {
            serde_json::to_string(&jar.snapshot())
                .unwrap_or_else(|_| raw.clone().unwrap_or_default())
        };
        {
            let mut guard = self.state.write().unwrap();
            *guard = StoredState::from_parts(raw, jar, false);
        }
        self.changes
            .send_modify(|version| *version = version.wrapping_add(1));
        self.write_file(&disk_text)
    }

    fn write_file(&self, content: &str) -> io::Result<()> {
        let directory = self
            .path
            .parent()
            .filter(|directory| !directory.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        let mut replacement = tempfile::NamedTempFile::new_in(directory)?;
        replacement.write_all(content.as_bytes())?;
        replacement
            .persist(&self.path)
            .map(|_| ())
            .map_err(|error| error.error)
    }
}

fn parse_persisted(contents: &str) -> StoredState {
    let trimmed = contents.trim();
    if trimmed.is_empty() {
        return StoredState::from_parts(None, CookieJar::default(), true);
    }
    if trimmed.starts_with('[')
        && let Ok(cookies) = serde_json::from_str::<Vec<StoredCookie>>(trimmed)
    {
        let jar = CookieJar::from_cookies(cookies);
        let header = jar.cookie_header_for("weibo.com", "/", now_epoch_sec());
        return StoredState::from_parts((!header.is_empty()).then_some(header), jar, false);
    }
    let cleaned = trimmed.replace(['\r', '\n'], "");
    let raw = cleaned.trim_matches(|ch| ch <= '\u{20}').to_owned();
    if raw.is_empty() {
        return StoredState::from_parts(None, CookieJar::default(), true);
    }
    let jar = CookieJar::from_raw_header(&raw);
    StoredState::from_parts(Some(raw), jar, true)
}
