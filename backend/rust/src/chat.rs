mod capture;
mod push;
mod store;

pub use capture::{SaveResult, save_incremental};
pub(crate) use capture::{shared_weibo_cover, shared_weibo_video_source};
pub use push::start_background;

use axum::{
    Json, Router,
    body::to_bytes,
    extract::{Query, Request, State, rejection::QueryRejection},
    http::{StatusCode, Uri, header},
    routing::{get, post},
};
use jiff::{Timestamp, civil::DateTime};
use serde::{Deserialize, Deserializer, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};

use crate::{AppState, DbError, shanghai, weibo::WeiboError};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/chat/groups", get(groups))
        .route("/chat/groups/autoCapture", post(set_group_auto_capture))
        .route("/chat/groups/sync", post(capture::sync_group_route))
        .route("/chat/messages", get(messages))
        .route("/chat/messages/brief", get(messages_brief))
        .route("/chat/messages/cursor", get(cursor))
        .route("/chat/messages/weiboText", get(capture::weibo_text))
        .route("/chat/messages/send", post(capture::send_text))
        .route(
            "/chat/attitudes",
            get(capture::attitudes).post(capture::set_attitude),
        )
        .route("/chat/incremental", post(capture::incremental_route))
        .route("/chat/since", post(capture::since_route))
        .route("/weibo/group/list", get(capture::raw_group_list))
        .route("/weibo/group/messages", get(capture::raw_group_messages))
        .route("/weibo/group/send", post(capture::raw_group_send))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MessageQuery {
    gid: i64,
    start: Option<String>,
    end: Option<String>,
    sender_name: Option<String>,
    keyword: Option<String>,
    page: i64,
    size: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BriefMessageQuery {
    gid: i64,
    start: Option<String>,
    end: Option<String>,
    sender_name: Option<String>,
    keyword: Option<String>,
    #[serde(default = "default_brief_page")]
    page: i64,
    #[serde(default = "default_brief_size")]
    size: i64,
}

fn default_brief_page() -> i64 {
    1
}

fn default_brief_size() -> i64 {
    100
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CursorQuery {
    gid: i64,
    #[serde(default, deserialize_with = "optional_number")]
    before_created_at: Option<i64>,
    #[serde(default, deserialize_with = "optional_number")]
    before_mid: Option<i64>,
    #[serde(default, deserialize_with = "optional_number")]
    after_created_at: Option<i64>,
    #[serde(default, deserialize_with = "optional_number")]
    after_mid: Option<i64>,
    size: i64,
}

#[derive(Deserialize)]
struct AutoCaptureParams {
    gid: i64,
    enabled: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BriefMessageItem {
    mid: i64,
    sender_name: String,
    text: String,
    created_at: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BriefMessagePage {
    gid: i64,
    total: i64,
    page: i64,
    size: i64,
    items: Vec<BriefMessageItem>,
}

async fn groups(
    State(state): State<AppState>,
) -> Result<Json<Vec<store::GroupListItem>>, WeiboError> {
    let groups = state.db.read(store::list_groups).await.map_err(database)?;
    Ok(Json(groups))
}

async fn set_group_auto_capture(
    State(state): State<AppState>,
    request: Request,
) -> Result<Json<Value>, WeiboError> {
    let params: AutoCaptureParams = post_parameters(request).await?;
    validate_gid(params.gid)?;
    let exists = state
        .db
        .run(move |connection| store::set_auto_capture(connection, params.gid, params.enabled))
        .await
        .map_err(database)?;
    if !exists {
        return Err(WeiboError::new(StatusCode::NOT_FOUND, "本地群聊不存在。"));
    }
    Ok(Json(
        json!({"gid": params.gid, "autoCapture": params.enabled}),
    ))
}

async fn messages(
    State(state): State<AppState>,
    query: Result<Query<MessageQuery>, QueryRejection>,
) -> Result<Json<store::MessagePageView>, WeiboError> {
    let query = query_value(query)?;
    validate_gid(query.gid)?;
    if query.page < 1 {
        return Err(bad_request("page 必须大于等于 1。"));
    }
    validate_size(query.size)?;
    let start = optional_datetime(query.start.as_deref())?;
    let end = optional_datetime(query.end.as_deref())?;
    if let (Some(start), Some(end)) = (start, end)
        && start > end
    {
        return Err(bad_request("start 不能晚于 end。"));
    }
    let page = state
        .db
        .read(move |connection| store::query_messages(connection, query, start, end))
        .await
        .map_err(database)?;
    Ok(Json(page))
}

async fn messages_brief(
    State(state): State<AppState>,
    query: Result<Query<BriefMessageQuery>, QueryRejection>,
) -> Result<Json<BriefMessagePage>, WeiboError> {
    let query = query_value(query)?;
    validate_gid(query.gid)?;
    if query.page < 1 {
        return Err(bad_request("page 必须大于等于 1。"));
    }
    validate_size(query.size)?;
    let start = optional_datetime(query.start.as_deref())?;
    let end = optional_datetime(query.end.as_deref())?;
    if let (Some(start), Some(end)) = (start, end)
        && start > end
    {
        return Err(bad_request("start 不能晚于 end。"));
    }
    let gid = query.gid;
    let page = query.page;
    let size = query.size;
    let message_query = MessageQuery {
        gid,
        start: query.start,
        end: query.end,
        sender_name: query.sender_name,
        keyword: query.keyword,
        page,
        size,
    };
    let (total, rows) = state
        .db
        .read(move |connection| store::query_messages_brief(connection, message_query, start, end))
        .await
        .map_err(database)?;
    let items = rows
        .into_iter()
        .map(|row| BriefMessageItem {
            mid: row.mid,
            sender_name: row.sender_name,
            text: row.text,
            created_at: shanghai::format_datetime(row.created_at),
        })
        .collect();
    Ok(Json(BriefMessagePage {
        gid,
        total,
        page,
        size,
        items,
    }))
}

async fn cursor(
    State(state): State<AppState>,
    query: Result<Query<CursorQuery>, QueryRejection>,
) -> Result<Json<store::CursorPageView>, WeiboError> {
    let query = query_value(query)?;
    validate_gid(query.gid)?;
    if query.before_created_at.is_some() != query.before_mid.is_some() {
        return Err(bad_request(
            "beforeCreatedAt 和 beforeMid 必须同时提供或同时省略。",
        ));
    }
    if query.after_created_at.is_some() != query.after_mid.is_some() {
        return Err(bad_request(
            "afterCreatedAt 和 afterMid 必须同时提供或同时省略。",
        ));
    }
    if query.before_created_at.is_some() && query.after_created_at.is_some() {
        return Err(bad_request("before 游标和 after 游标不能同时提供。"));
    }
    validate_size(query.size)?;
    let page = state
        .db
        .read(move |connection| store::query_cursor(connection, query))
        .await
        .map_err(database)?;
    Ok(Json(page))
}

fn validate_gid(gid: i64) -> Result<(), WeiboError> {
    if gid <= 0 {
        return Err(bad_request("gid 必须大于 0。"));
    }
    Ok(())
}

fn validate_size(size: i64) -> Result<(), WeiboError> {
    if !(1..=100).contains(&size) {
        return Err(bad_request("size 必须介于 1 和 100 之间。"));
    }
    Ok(())
}

fn optional_datetime(value: Option<&str>) -> Result<Option<i64>, WeiboError> {
    value
        .filter(|value| !value.is_empty())
        .map(datetime)
        .transpose()
}

fn datetime(value: &str) -> Result<i64, WeiboError> {
    let time = DateTime::strptime("%Y-%m-%d %H:%M:%S", value)
        .map_err(|_| bad_request("日期时间格式无效。"))?;
    shanghai::milliseconds(time).ok_or_else(|| bad_request("日期时间无效。"))
}

fn optional_number<'de, D>(deserializer: D) -> Result<Option<i64>, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Option::<String>::deserialize(deserializer)?;
    value
        .filter(|value| !value.is_empty())
        .map(|value| value.parse().map_err(serde::de::Error::custom))
        .transpose()
}

fn query_value<T>(query: Result<Query<T>, QueryRejection>) -> Result<T, WeiboError> {
    query
        .map(|Query(value)| value)
        .map_err(|_| bad_request("请求参数无效。"))
}

async fn post_parameters<T: DeserializeOwned>(request: Request) -> Result<T, WeiboError> {
    let is_form = request
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|media_type| media_type.to_str().ok())
        .is_some_and(|media_type| media_type.starts_with("application/x-www-form-urlencoded"));
    if !is_form {
        return query_value(Query::try_from_uri(request.uri()));
    }
    let (parts, body) = request.into_parts();
    let bytes = to_bytes(body, 21 * 1024 * 1024)
        .await
        .map_err(|_| bad_request("请求参数无效。"))?;
    let body = std::str::from_utf8(&bytes).map_err(|_| bad_request("请求参数无效。"))?;
    let query = parts.uri.query().unwrap_or_default();
    let uri = format!("/?{query}&{body}")
        .parse::<Uri>()
        .map_err(|_| bad_request("请求参数无效。"))?;
    query_value(Query::try_from_uri(&uri))
}

fn bad_request(message: &'static str) -> WeiboError {
    WeiboError::new(StatusCode::BAD_REQUEST, message)
}

fn upstream(message: &'static str) -> WeiboError {
    WeiboError::new(StatusCode::BAD_GATEWAY, message)
}

fn database(_: DbError) -> WeiboError {
    WeiboError::new(
        StatusCode::INTERNAL_SERVER_ERROR,
        "读取或保存群聊数据失败。",
    )
}

fn now() -> i64 {
    Timestamp::now().as_millisecond()
}

fn number(value: &Value) -> Option<i64> {
    value.as_i64().or_else(|| value.as_str()?.parse().ok())
}

fn string(value: &Value) -> String {
    match value {
        Value::String(value) => value.clone(),
        Value::Number(_) | Value::Bool(_) => value.to_string(),
        _ => String::new(),
    }
}
