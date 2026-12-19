use std::sync::atomic::{AtomicI64, Ordering};
use std::time::Duration;

use reqwest::{Method, Url, header};
use serde_json::Value;
use tokio::sync::Mutex;

use crate::{
    AppState,
    credential::{CookieJar, is_allowed_domain, now_epoch_sec},
    weibo,
};

const WEIBO_HOME_URL: &str = "https://weibo.com/";
const WEIBO_CHAT_URL: &str = "https://api.weibo.com/chat";
const VERIFY_URL: &str =
    "https://api.weibo.com/webim/2/direct_messages/contacts.json?source=209678993&count=1";
const SSO_BASE_URL: &str = "https://login.sina.com.cn/sso/login.php";
const MAX_HOPS: usize = 10;
const RECOVERY_COOLDOWN_SEC: i64 = 30;
const PERIODIC_INTERVAL: Duration = Duration::from_secs(30 * 60);
const INITIAL_DELAY: Duration = Duration::from_secs(120);

#[derive(Default)]
pub(crate) struct RefreshGate {
    lock: Mutex<()>,
    last_recovery_success: AtomicI64,
}

pub fn start_background(state: AppState) {
    tokio::spawn(async move {
        tokio::time::sleep(INITIAL_DELAY).await;
        loop {
            let _ = refresh_periodic(&state).await;
            tokio::time::sleep(PERIODIC_INTERVAL).await;
        }
    });
}

pub async fn refresh_periodic(state: &AppState) -> bool {
    refresh(state, false).await
}

pub async fn refresh_on_expired(state: &AppState) -> bool {
    let now_sec = now_epoch_sec();
    let last = state
        .cookie_refresh
        .last_recovery_success
        .load(Ordering::Relaxed);
    if last > 0 && now_sec - last <= RECOVERY_COOLDOWN_SEC {
        return true;
    }
    refresh(state, true).await
}

async fn refresh(state: &AppState, recovery: bool) -> bool {
    let _guard = state.cookie_refresh.lock.lock().await;
    let now_sec = now_epoch_sec();
    if recovery {
        let last = state
            .cookie_refresh
            .last_recovery_success
            .load(Ordering::Relaxed);
        if last > 0 && now_sec - last <= RECOVERY_COOLDOWN_SEC {
            return true;
        }
    }
    let live_jar = state.credential.snapshot_jar();
    if live_jar.is_empty() {
        return false;
    }
    if recovery && !live_jar.has_sso_cookies(now_sec) {
        return false;
    }
    let baseline = live_jar.snapshot_map();
    let mut staged = live_jar.clone();
    let strict_whitelist = state.config.weibo_origin.is_none();

    let sso_url = build_sso_url(state);
    let home_url = resolve_target_url(state, WEIBO_HOME_URL);
    let chat_url = resolve_target_url(state, WEIBO_CHAT_URL);

    let ok = if recovery || live_jar.should_proactively_renew_sso(now_sec) {
        follow_page(
            state,
            &mut staged,
            &sso_url,
            &home_url,
            MAX_HOPS,
            strict_whitelist,
        )
        .await
    } else {
        let home_ok = follow_page(
            state,
            &mut staged,
            &home_url,
            &home_url,
            MAX_HOPS,
            strict_whitelist,
        )
        .await;
        if home_ok && !staged.has_mutated_sso(&baseline) {
            let _ = follow_page(
                state,
                &mut staged,
                &chat_url,
                &home_url,
                4,
                strict_whitelist,
            )
            .await;
        }
        home_ok
    };

    if staged.has_mutated_sso(&baseline) {
        return verify_and_commit(state, &baseline, &mut staged, recovery).await;
    }
    if !ok {
        return false;
    }
    verify_and_commit(state, &baseline, &mut staged, recovery).await
}

async fn verify_and_commit(
    state: &AppState,
    baseline: &std::collections::BTreeMap<String, crate::credential::StoredCookie>,
    staged: &mut CookieJar,
    recovery: bool,
) -> bool {
    if !verify_staged(state, staged).await {
        return false;
    }
    let mut current_live = state.credential.snapshot_jar();
    if !current_live.has_same_core_credentials(baseline) {
        return true;
    }
    let changed = current_live.merge_staged_delta(baseline, staged);
    if changed {
        let cookies = current_live.snapshot();
        let holder = state.credential.clone();
        let _ = tokio::task::spawn_blocking(move || holder.set_cookies(cookies)).await;
    }
    if recovery {
        state
            .cookie_refresh
            .last_recovery_success
            .store(now_epoch_sec(), Ordering::Relaxed);
    }
    changed || recovery
}

async fn verify_staged(state: &AppState, staged: &mut CookieJar) -> bool {
    let verify_url = resolve_target_url(state, VERIFY_URL);
    let Ok(uri) = Url::parse(&verify_url) else {
        return false;
    };
    let Some(host) = uri.host_str() else {
        return false;
    };
    let cookie_host = effective_cookie_host(state, host, "api.weibo.com");
    let cookie_header = staged.cookie_header_for(cookie_host, uri.path(), now_epoch_sec());
    if cookie_header.is_empty() {
        return false;
    }
    let resp = state
        .http
        .request(Method::GET, uri.clone())
        .header(header::USER_AGENT, weibo::USER_AGENT)
        .header(header::REFERER, WEIBO_HOME_URL)
        .header(header::COOKIE, cookie_header)
        .send()
        .await;
    let Ok(resp) = resp else {
        return false;
    };
    if resp.status() != reqwest::StatusCode::OK {
        return false;
    }
    apply_response_cookies(staged, cookie_host, resp.headers());
    let Ok(body) = resp.text().await else {
        return false;
    };
    let Ok(root) = serde_json::from_str::<Value>(&body) else {
        return false;
    };
    if !root.is_object() {
        return false;
    }
    if root.get("error_code").and_then(Value::as_i64) == Some(21301) {
        return false;
    }
    root.get("error").and_then(Value::as_str) != Some("relogin!")
}

async fn follow_page(
    state: &AppState,
    staged: &mut CookieJar,
    start_url: &str,
    referer: &str,
    max_hops: usize,
    strict_whitelist: bool,
) -> bool {
    let mut current_url = start_url.to_owned();
    let mut current_referer = referer.to_owned();
    for hop in 0..=max_hops {
        let Ok(uri) = Url::parse(&current_url) else {
            return false;
        };
        if !is_allowed_target(&uri, strict_whitelist) {
            return false;
        }
        let Some(host) = uri.host_str() else {
            return false;
        };
        let cookie_host = effective_cookie_host(state, host, guess_logical_host(&uri));
        let cookie_header = staged.cookie_header_for(cookie_host, uri.path(), now_epoch_sec());
        let mut req = state
            .http
            .request(Method::GET, uri.clone())
            .header(header::USER_AGENT, weibo::USER_AGENT)
            .header(
                header::ACCEPT,
                "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            );
        if !current_referer.is_empty() {
            req = req.header(header::REFERER, &current_referer);
        }
        if !cookie_header.is_empty() {
            req = req.header(header::COOKIE, cookie_header);
        }
        let Ok(resp) = req.send().await else {
            return false;
        };
        apply_response_cookies(staged, cookie_host, resp.headers());

        let status = resp.status().as_u16();
        if status >= 400 {
            return false;
        }
        if status >= 300 {
            let location = resp
                .headers()
                .get(header::LOCATION)
                .and_then(|value| value.to_str().ok())
                .map(str::trim)
                .filter(|value| !value.is_empty());
            let Some(location) = location else {
                return false;
            };
            if hop == max_hops {
                return false;
            }
            let Ok(next) = uri.join(location) else {
                return false;
            };
            if !is_allowed_redirect(&next, strict_whitelist) {
                return false;
            }
            current_referer = current_url;
            current_url = next.to_string();
            continue;
        }

        let body = resp.text().await.unwrap_or_default();
        if (is_sso_host(host) || !strict_whitelist)
            && let Some(target) = extract_sso_html_redirect(&body)
        {
            if hop == max_hops {
                return false;
            }
            let Ok(next) = uri.join(&target) else {
                return false;
            };
            if !is_allowed_redirect(&next, strict_whitelist) {
                return false;
            }
            current_referer = current_url;
            current_url = next.to_string();
            continue;
        }
        return true;
    }
    false
}

fn apply_response_cookies(jar: &mut CookieJar, host: &str, headers: &header::HeaderMap) {
    let now = now_epoch_sec();
    for value in headers.get_all(header::SET_COOKIE) {
        if let Ok(text) = value.to_str() {
            jar.apply_set_cookie(host, text, now);
        }
    }
}

fn resolve_target_url(state: &AppState, url: &str) -> String {
    weibo::upstream_url(state, url)
        .map(|resolved| resolved.to_string())
        .unwrap_or_else(|_| url.to_owned())
}

fn build_sso_url(state: &AppState) -> String {
    let rand_sec = now_epoch_sec();
    let url = format!(
        "{SSO_BASE_URL}?url=https%3A%2F%2Fweibo.com%2F&_rand={rand_sec}.000&gateway=1\
         &service=miniblog&entry=miniblog&useticket=1&returntype=META&sudaref=&_client_version=0.6.33"
    );
    resolve_target_url(state, &url)
}

fn effective_cookie_host<'a>(state: &AppState, actual_host: &'a str, fallback: &'a str) -> &'a str {
    if state.config.weibo_origin.is_some() {
        fallback
    } else {
        actual_host
    }
}

fn guess_logical_host(uri: &Url) -> &'static str {
    let path = uri.path();
    if path.starts_with("/sso/login.php") {
        "login.sina.com.cn"
    } else if path.starts_with("/sso/crossdomain") || path.starts_with("/wbsso/") {
        "passport.weibo.com"
    } else if path.starts_with("/chat") || path.starts_with("/webim/") {
        "api.weibo.com"
    } else {
        "weibo.com"
    }
}

fn is_allowed_target(uri: &Url, strict_whitelist: bool) -> bool {
    let Some(host) = uri.host_str() else {
        return false;
    };
    if !strict_whitelist {
        return !host.is_empty();
    }
    uri.scheme().eq_ignore_ascii_case("https")
        && uri.username().is_empty()
        && uri.password().is_none()
        && is_allowed_domain(host)
}

fn is_allowed_redirect(next: &Url, strict_whitelist: bool) -> bool {
    if !is_allowed_target(next, strict_whitelist) {
        return false;
    }
    let query = next.query().unwrap_or("").to_ascii_lowercase();
    if query.contains("retcode=6102") {
        return false;
    }
    let path = next.path().to_ascii_lowercase();
    if path.contains("visitor") || path.contains("captcha") || path.contains("/sso/signin") {
        return false;
    }
    if (path == "/login.php" || path.ends_with("/login.php")) && !query.contains("gateway=1") {
        return false;
    }
    true
}

fn is_sso_host(host: &str) -> bool {
    matches!(
        host.to_ascii_lowercase().as_str(),
        "login.sina.com.cn" | "passport.weibo.com" | "passport.weibo.cn"
    )
}

pub(crate) fn extract_sso_html_redirect(body: &str) -> Option<String> {
    if let Some(target) = extract_js_location_replace(body) {
        return Some(unescape_basic_html(&target));
    }
    extract_meta_refresh_url(body).map(|target| unescape_basic_html(&target))
}

fn extract_js_location_replace(body: &str) -> Option<String> {
    let lower = body.to_ascii_lowercase();
    let idx = lower.find("location.replace(")?;
    let rest = body[idx + "location.replace(".len()..].trim_start();
    let quote = rest.as_bytes().first().copied()?;
    if quote != b'"' && quote != b'\'' {
        return None;
    }
    let rest = &rest[1..];
    let end = rest.find(quote as char)?;
    let target = rest[..end].trim();
    (!target.is_empty()).then(|| target.to_owned())
}

fn extract_meta_refresh_url(body: &str) -> Option<String> {
    let lower = body.to_ascii_lowercase();
    let mut offset = 0;
    while let Some(meta_rel) = lower[offset..].find("<meta") {
        let meta_start = offset + meta_rel;
        let meta_end = lower[meta_start..].find('>')? + meta_start;
        let tag_lower = &lower[meta_start..=meta_end];
        let tag_orig = &body[meta_start..=meta_end];
        if tag_lower.contains("http-equiv")
            && tag_lower.contains("refresh")
            && let Some(url_rel) = tag_lower.find("url=")
        {
            let after = tag_orig[url_rel + 4..].trim_start();
            let end = after.find(['"', '\'', '>']).unwrap_or(after.len());
            let candidate = after[..end]
                .trim()
                .trim_matches(|ch| ch == '"' || ch == '\'');
            if !candidate.is_empty() {
                return Some(candidate.to_owned());
            }
        }
        offset = meta_end + 1;
    }
    None
}

fn unescape_basic_html(value: &str) -> String {
    value
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .trim()
        .to_owned()
}
