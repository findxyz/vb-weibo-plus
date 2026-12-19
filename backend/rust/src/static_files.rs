use axum::Router;
use axum::http::{HeaderValue, header};
use axum::middleware::{self, Next};
use axum::response::Response;
use std::path::Path;
use tower_http::services::ServeDir;

const IMMUTABLE_CACHE: &str = "public, max-age=31536000, immutable";
const NO_CACHE: &str = "no-cache";

pub fn configure<S>(router: Router<S>, frontend_dir: &Path) -> Router<S>
where
    S: Clone + Send + Sync + 'static,
{
    #[cfg(feature = "embed-frontend")]
    if frontend_dir.as_os_str().is_empty() {
        return router.fallback_service(axum::routing::get(embedded_file));
    }
    let files = ServeDir::new(frontend_dir);
    router.fallback_service(
        axum::routing::any_service(files).layer(middleware::from_fn(apply_static_cache_headers)),
    )
}

async fn apply_static_cache_headers(request: axum::extract::Request, next: Next) -> Response {
    let path = request.uri().path().to_owned();
    let mut response = next.run(request).await;
    if response.status().is_success() && !response.headers().contains_key(header::CACHE_CONTROL) {
        let value = cache_control_for_path(path.trim_start_matches('/'));
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static(value));
    }
    response
}

fn cache_control_for_path(path: &str) -> &'static str {
    if path.starts_with("assets/") {
        IMMUTABLE_CACHE
    } else {
        NO_CACHE
    }
}

#[cfg(feature = "embed-frontend")]
#[derive(rust_embed::RustEmbed)]
#[folder = "../../frontend/dist"]
struct Frontend;

#[cfg(feature = "embed-frontend")]
async fn embedded_file(
    uri: axum::http::Uri,
    headers: axum::http::HeaderMap,
) -> axum::response::Response {
    use axum::http::StatusCode;
    use axum::response::IntoResponse;

    let path = uri.path().trim_start_matches('/');
    let path = if path.ends_with('/') {
        format!("{path}index.html")
    } else {
        path.to_owned()
    };
    let Some(file) = Frontend::get(&path) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let etag = format_etag(&file.metadata.sha256_hash());
    let cache_control = cache_control_for_path(&path);
    if matches_if_none_match(&headers, &etag) {
        return (
            StatusCode::NOT_MODIFIED,
            [
                (header::ETAG, etag),
                (header::CACHE_CONTROL, cache_control.to_owned()),
            ],
        )
            .into_response();
    }
    let content_type = mime_guess::from_path(&path).first_or_octet_stream();
    (
        [
            (header::CONTENT_TYPE, content_type.as_ref().to_owned()),
            (header::ETAG, etag),
            (header::CACHE_CONTROL, cache_control.to_owned()),
        ],
        file.data,
    )
        .into_response()
}

#[cfg(feature = "embed-frontend")]
fn format_etag(hash: &[u8; 32]) -> String {
    use std::fmt::Write;
    let mut out = String::with_capacity(18);
    out.push('"');
    for byte in &hash[..8] {
        let _ = write!(out, "{byte:02x}");
    }
    out.push('"');
    out
}

#[cfg(feature = "embed-frontend")]
fn matches_if_none_match(headers: &axum::http::HeaderMap, etag: &str) -> bool {
    headers
        .get(header::IF_NONE_MATCH)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|raw| {
            raw.split(',').any(|candidate| {
                let candidate = candidate.trim();
                candidate == "*"
                    || candidate == etag
                    || candidate
                        .strip_prefix("W/")
                        .is_some_and(|weak| weak == etag)
            })
        })
}
