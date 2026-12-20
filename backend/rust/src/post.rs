use std::collections::{BTreeMap, HashSet};

use axum::extract::{RawQuery, Request, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use jiff::{
    Timestamp,
    civil::{Date, DateTime},
};
use reqwest::Method;
use rusqlite::{OptionalExtension, Row, params, params_from_iter, types::Value as SqlValue};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json};

use crate::{
    AppState, shanghai,
    weibo::{self, HeaderProfile, Retry, WeiboError},
};

type ApiResult<T> = Result<T, WeiboError>;

pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route("/post/bloggers", get(bloggers).post(add_blogger))
        .route("/post/calendar", get(calendar))
        .route("/post/list", get(list))
        .route("/post/incremental", post(incremental))
        .route("/post/range", get(range_status).post(range))
        .route("/post/like", get(local_like).post(set_local_like))
        .route("/post/comments", get(local_comments))
        .route("/post/commentReplies", get(local_comment_replies))
        .route("/post/commentLike", post(set_local_comment_like))
        .route("/weibo/blog/like", get(raw_like).post(set_raw_like))
        .route("/weibo/blog/comments", get(raw_comments))
        .route("/weibo/blog/commentReplies", get(raw_comment_replies))
        .route("/weibo/blog/commentLike", post(set_raw_comment_like))
        .route("/weibo/blog/mymblog", get(raw_blog))
        .route("/weibo/blog/longtext", get(raw_long_text))
        .route("/weibo/blog/searchProfile", get(raw_search))
}

fn bad_request(message: impl Into<String>) -> WeiboError {
    WeiboError::new(StatusCode::BAD_REQUEST, message)
}

fn database_error(error: impl std::fmt::Display) -> WeiboError {
    WeiboError::new(StatusCode::INTERNAL_SERVER_ERROR, error.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BloggerView {
    uid: i64,
    screen_name: String,
    avatar: Option<String>,
    profile_url: Option<String>,
    verified: bool,
}

#[derive(Clone, Serialize)]
struct CalendarDayView {
    date: String,
    count: i64,
}

#[derive(Clone, Serialize)]
struct CalendarMonthView {
    month: String,
    count: i64,
    days: Vec<CalendarDayView>,
}

#[derive(Clone, Serialize)]
struct CalendarView {
    months: Vec<CalendarMonthView>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PostImageView {
    pid: String,
    thumbnail_width: i64,
    thumbnail_height: i64,
    original_width: i64,
    original_height: i64,
    thumbnail_url: String,
    original_url: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PostVideoView {
    cover_url: String,
    page_url: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RetweetView {
    post_id: i64,
    mblog_id: String,
    content: String,
    content_raw: String,
    uid: i64,
    screen_name: String,
    created_at: i64,
    pics: Vec<PostImageView>,
    video: PostVideoView,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PostView {
    mblog_id: String,
    post_id: i64,
    uid: i64,
    post_url: String,
    content: Option<String>,
    content_raw: Option<String>,
    source: Option<String>,
    region: Option<String>,
    pics: Vec<PostImageView>,
    video: PostVideoView,
    retweeted: Option<RetweetView>,
    reposts_count: i64,
    comments_count: i64,
    attitudes_count: i64,
    created_at: i64,
    saved_at: i64,
    blogger: BloggerView,
}

#[derive(Serialize)]
struct PostPageView {
    items: Vec<PostView>,
    page: i32,
    size: i32,
    total: i64,
}

#[derive(Default, Deserialize)]
struct StoredMediaSize {
    #[serde(default)]
    url: Option<String>,
    #[serde(default, deserialize_with = "flex_i64")]
    w: i64,
    #[serde(default, deserialize_with = "flex_i64")]
    h: i64,
}

#[derive(Default, Deserialize)]
struct StoredPic {
    #[serde(default)]
    pid: Option<String>,
    #[serde(default)]
    thumbnail: StoredMediaSize,
    #[serde(default)]
    original: StoredMediaSize,
}

#[derive(Default, Deserialize)]
struct StoredRetweet {
    #[serde(default, deserialize_with = "flex_i64")]
    post_id: i64,
    #[serde(default)]
    mblogid: Option<String>,
    #[serde(default)]
    content: Option<String>,
    #[serde(default)]
    content_raw: Option<String>,
    #[serde(default, deserialize_with = "flex_i64")]
    uid: i64,
    #[serde(default)]
    screen_name: Option<String>,
    #[serde(default, deserialize_with = "flex_i64")]
    created_at: i64,
    #[serde(default)]
    pics: Vec<StoredPic>,
    #[serde(default)]
    video_cover_url: Option<String>,
    #[serde(default)]
    video_page_url: Option<String>,
}

fn flex_i64<'de, D>(deserializer: D) -> Result<i64, D::Error>
where
    D: Deserializer<'de>,
{
    struct FlexI64Visitor;

    impl<'de> serde::de::Visitor<'de> for FlexI64Visitor {
        type Value = i64;

        fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            formatter.write_str("an integer, numeric string, or null")
        }

        fn visit_i64<E>(self, value: i64) -> Result<Self::Value, E> {
            Ok(value)
        }

        fn visit_u64<E>(self, value: u64) -> Result<Self::Value, E> {
            Ok(i64::try_from(value).unwrap_or_default())
        }

        fn visit_f64<E>(self, value: f64) -> Result<Self::Value, E> {
            Ok(value as i64)
        }

        fn visit_str<E>(self, value: &str) -> Result<Self::Value, E> {
            Ok(value.parse::<i64>().unwrap_or_default())
        }

        fn visit_unit<E>(self) -> Result<Self::Value, E> {
            Ok(0)
        }

        fn visit_none<E>(self) -> Result<Self::Value, E> {
            Ok(0)
        }

        fn visit_some<D2>(self, deserializer: D2) -> Result<Self::Value, D2::Error>
        where
            D2: Deserializer<'de>,
        {
            deserializer.deserialize_any(self)
        }
    }

    deserializer.deserialize_any(FlexI64Visitor)
}

fn blogger(row: &Row<'_>, index: usize) -> rusqlite::Result<BloggerView> {
    Ok(BloggerView {
        uid: row.get::<_, i64>(index)?,
        screen_name: row.get::<_, String>(index + 1)?,
        avatar: row.get::<_, Option<String>>(index + 2)?,
        profile_url: row.get::<_, Option<String>>(index + 3)?,
        verified: row.get::<_, Option<i64>>(index + 4)?.unwrap_or_default() != 0,
    })
}

async fn bloggers(State(state): State<AppState>) -> ApiResult<Json<Vec<BloggerView>>> {
    let rows = state
        .db
        .read(|db| {
            db.prepare_cached(
                "SELECT uid, screen_name, avatar, profile_url, verified FROM bloggers ORDER BY uid",
            )?
            .query_map([], |row| blogger(row, 0))?
            .collect::<rusqlite::Result<Vec<_>>>()
        })
        .await
        .map_err(database_error)?;
    Ok(Json(rows))
}

async fn calendar(
    State(state): State<AppState>,
    RawQuery(raw): RawQuery,
) -> ApiResult<Json<CalendarView>> {
    let parameters = query_pairs(raw.as_deref());
    let uid = parse_optional::<i64>(&parameters, "uid")?;
    let view = state
        .db
        .read(move |db| {
            let mut counts: BTreeMap<i64, i64> = BTreeMap::new();
            if let Some(uid) = uid {
                let mut statement =
                    db.prepare_cached("SELECT created_at FROM posts WHERE uid = ?1")?;
                let mut rows = statement.query([uid])?;
                while let Some(row) = rows.next()? {
                    if let Some(day) = shanghai::day_index(row.get::<_, i64>(0)?) {
                        *counts.entry(day).or_default() += 1;
                    }
                }
            } else {
                let mut statement = db.prepare_cached("SELECT created_at FROM posts")?;
                let mut rows = statement.query([])?;
                while let Some(row) = rows.next()? {
                    if let Some(day) = shanghai::day_index(row.get::<_, i64>(0)?) {
                        *counts.entry(day).or_default() += 1;
                    }
                }
            }
            let mut months: Vec<CalendarMonthView> = Vec::new();
            for (day, count) in counts.into_iter().rev() {
                let date = shanghai::format_date_from_day(day);
                let month = date.get(..7).unwrap_or(&date);
                if months.last().is_none_or(|entry| entry.month != month) {
                    months.push(CalendarMonthView {
                        month: month.to_owned(),
                        count: 0,
                        days: Vec::new(),
                    });
                }
                let entry = months.last_mut().expect("a month for every day");
                entry.count += count;
                entry.days.push(CalendarDayView { date, count });
            }
            Ok(CalendarView { months })
        })
        .await
        .map_err(database_error)?;
    Ok(Json(view))
}

async fn list(
    State(state): State<AppState>,
    RawQuery(raw): RawQuery,
) -> ApiResult<Json<PostPageView>> {
    let parameters = query_pairs(raw.as_deref());
    let page = parse_optional::<i32>(&parameters, "page")?.unwrap_or(1);
    let size = parse_optional::<i32>(&parameters, "size")?.unwrap_or(100);
    if page < 1 {
        return Err(bad_request("page 必须大于等于 1。"));
    }
    if !(1..=9999).contains(&size) {
        return Err(bad_request("size 必须介于 1 和 9999 之间。"));
    }
    let start = parameter(&parameters, "start")
        .filter(|v| !v.is_empty())
        .map(parse_time)
        .transpose()?;
    let end = parameter(&parameters, "end")
        .filter(|v| !v.is_empty())
        .map(parse_time)
        .transpose()?;
    if matches!((start, end), (Some(start), Some(end)) if start > end) {
        return Err(bad_request("start 不能晚于 end。"));
    }
    let uids = parameters
        .iter()
        .filter(|(key, _)| key == "uids")
        .map(|(_, value)| {
            if value.contains(',') {
                return Err(bad_request("uids 必须使用重复查询参数传递。"));
            }
            value
                .parse::<i64>()
                .map_err(|_| bad_request("uids 格式无效。"))
        })
        .collect::<ApiResult<Vec<_>>>()?;
    let keyword = parameter(&parameters, "keyword")
        .filter(|value| !value.trim().is_empty())
        .map(str::to_owned);

    let mut conditions = Vec::new();
    let mut args: Vec<SqlValue> = Vec::new();
    if !uids.is_empty() {
        let marks = std::iter::repeat_n("?", uids.len())
            .collect::<Vec<_>>()
            .join(",");
        conditions.push(format!("uid IN ({marks})"));
        args.extend(uids.into_iter().map(SqlValue::Integer));
    }
    if let Some(start) = start {
        conditions.push("created_at >= ?".to_owned());
        args.push(start.into());
    }
    if let Some(end) = end {
        conditions.push("created_at <= ?".to_owned());
        args.push(end.into());
    }
    if let Some(keyword) = keyword {
        let escaped = keyword
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        let pattern = format!("%{escaped}%");
        conditions.push(
            r"(content LIKE ? ESCAPE '\' OR json_extract(nullif(retweeted_json, ''), '$.content') LIKE ? ESCAPE '\')"
                .to_owned(),
        );
        args.extend([SqlValue::Text(pattern.clone()), SqlValue::Text(pattern)]);
    }
    let where_clause = if conditions.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", conditions.join(" AND "))
    };
    let page_view = state
        .db
        .read(move |db| {
            let total: i64 = db
                .prepare_cached(&format!("SELECT count(*) FROM posts {where_clause}"))?
                .query_row(params_from_iter(&args), |row| row.get(0))?;
            args.push(i64::from(size).into());
            args.push(((i64::from(page) - 1) * i64::from(size)).into());
            let sql = format!(
                "SELECT p.mblogid, p.post_id, p.uid, p.content, p.content_raw, p.source, p.region,
                        p.pics_json, p.video_cover_url, p.video_page_url, p.retweeted_json,
                        p.reposts_count, p.comments_count, p.attitudes_count, p.created_at, p.saved_at,
                        b.uid, b.screen_name, b.avatar, b.profile_url, b.verified
                 FROM (SELECT * FROM posts {where_clause}
                       ORDER BY created_at DESC, post_id DESC LIMIT ? OFFSET ?) p
                 JOIN bloggers b ON b.uid = p.uid
                 ORDER BY p.created_at DESC, p.post_id DESC"
            );
            let rows = db
                .prepare_cached(&sql)?
                .query_map(params_from_iter(&args), post_view)?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(PostPageView {
                items: rows,
                page,
                size,
                total,
            })
        })
        .await
        .map_err(database_error)?;
    Ok(Json(page_view))
}

fn post_view(row: &Row<'_>) -> rusqlite::Result<PostView> {
    let id: String = row.get(0)?;
    let uid: i64 = row.get(2)?;
    let pictures = parse_stored_pics(row.get::<_, Option<String>>(7)?);
    let quoted = parse_stored_retweet(row.get::<_, Option<String>>(10)?);
    let cover: Option<String> = row.get(8)?;
    let page: Option<String> = row.get(9)?;
    let quoted = quoted.map(|retweet| RetweetView {
        post_id: retweet.post_id,
        mblog_id: retweet.mblogid.unwrap_or_default(),
        content: retweet.content.unwrap_or_default(),
        content_raw: retweet.content_raw.unwrap_or_default(),
        uid: retweet.uid,
        screen_name: retweet.screen_name.unwrap_or_default(),
        created_at: retweet.created_at,
        pics: image_views(&id, &retweet.pics),
        video: video_view(
            &id,
            retweet.video_cover_url.as_deref().unwrap_or_default(),
            retweet.video_page_url.as_deref().unwrap_or_default(),
            true,
        ),
    });
    Ok(PostView {
        post_url: format!("https://weibo.com/{uid}/{id}"),
        pics: image_views(&id, &pictures),
        video: video_view(
            &id,
            cover.as_deref().unwrap_or_default(),
            page.as_deref().unwrap_or_default(),
            false,
        ),
        mblog_id: id,
        post_id: row.get::<_, i64>(1)?,
        uid,
        content: row.get::<_, Option<String>>(3)?,
        content_raw: row.get::<_, Option<String>>(4)?,
        source: row.get::<_, Option<String>>(5)?,
        region: row.get::<_, Option<String>>(6)?,
        retweeted: quoted,
        reposts_count: row.get::<_, Option<i64>>(11)?.unwrap_or_default(),
        comments_count: row.get::<_, Option<i64>>(12)?.unwrap_or_default(),
        attitudes_count: row.get::<_, Option<i64>>(13)?.unwrap_or_default(),
        created_at: row.get::<_, i64>(14)?,
        saved_at: row.get::<_, i64>(15)?,
        blogger: blogger(row, 16)?,
    })
}

fn parse_stored_pics(text: Option<String>) -> Vec<StoredPic> {
    let Some(text) = text else {
        return Vec::new();
    };
    let trimmed = text.trim();
    if trimmed.is_empty() || trimmed == "[]" {
        return Vec::new();
    }
    serde_json::from_str(trimmed).unwrap_or_default()
}

fn parse_stored_retweet(text: Option<String>) -> Option<StoredRetweet> {
    let text = text?;
    let trimmed = text.trim();
    if trimmed.is_empty() || !trimmed.starts_with('{') {
        return None;
    }
    serde_json::from_str(trimmed).ok()
}

fn image_views(id: &str, pictures: &[StoredPic]) -> Vec<PostImageView> {
    if pictures.is_empty() {
        return Vec::new();
    }
    let encoded_id = encode(id);
    pictures
        .iter()
        .map(|picture| {
            let pid = picture.pid.as_deref().unwrap_or_default();
            let encoded_pid = encode(pid);
            let url = |reference: Option<&str>, variant: &str| {
                if reference.is_none_or(|value| value.trim().is_empty()) {
                    String::new()
                } else {
                    format!("/post/image?mblogId={encoded_id}&pid={encoded_pid}&variant={variant}")
                }
            };
            PostImageView {
                pid: pid.to_owned(),
                thumbnail_width: picture.thumbnail.w,
                thumbnail_height: picture.thumbnail.h,
                original_width: picture.original.w,
                original_height: picture.original.h,
                thumbnail_url: url(picture.thumbnail.url.as_deref(), "thumbnail"),
                original_url: url(picture.original.url.as_deref(), "original"),
            }
        })
        .collect()
}

fn video_view(id: &str, cover: &str, page: &str, quoted: bool) -> PostVideoView {
    let cover_url = if cover.trim().is_empty() {
        String::new()
    } else {
        format!(
            "/post/videoCover?mblogId={}{}",
            encode(id),
            if quoted { "&retweeted=true" } else { "" }
        )
    };
    PostVideoView {
        cover_url,
        page_url: page.to_owned(),
    }
}

fn encode(value: &str) -> String {
    use std::fmt::Write;
    let mut encoded = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            encoded.push(char::from(byte));
        } else {
            let _ = write!(encoded, "%{byte:02X}");
        }
    }
    encoded
}

fn string(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

fn query_pairs(raw: Option<&str>) -> Vec<(String, String)> {
    let mut url = reqwest::Url::parse("http://localhost").expect("static URL");
    url.set_query(raw);
    url.query_pairs().into_owned().collect()
}

fn parameter<'a>(parameters: &'a [(String, String)], key: &str) -> Option<&'a str> {
    parameters
        .iter()
        .find(|(name, _)| name == key)
        .map(|(_, value)| value.as_str())
}

fn parse_optional<T: std::str::FromStr>(
    parameters: &[(String, String)],
    key: &str,
) -> ApiResult<Option<T>> {
    parameter(parameters, key)
        .filter(|value| !value.is_empty())
        .map(|value| {
            value
                .parse()
                .map_err(|_| bad_request(format!("{key} 格式无效。")))
        })
        .transpose()
}

fn parse_time(value: &str) -> ApiResult<i64> {
    DateTime::strptime("%Y-%m-%d %H:%M:%S", value)
        .ok()
        .and_then(shanghai::milliseconds)
        .ok_or_else(|| bad_request("日期格式无效。"))
}

const STATUSES_URL: &str = "https://weibo.com/ajax/statuses";

fn required<T: std::str::FromStr>(query: &[(String, String)], name: &str) -> ApiResult<T> {
    parse_optional(query, name)?.ok_or_else(|| bad_request(format!("{name} 不能为空。")))
}

fn upstream_error(message: impl Into<String>) -> WeiboError {
    WeiboError::new(StatusCode::BAD_GATEWAY, message)
}

async fn blog(state: &AppState, uid: i64, page: i32, since: Option<&str>) -> ApiResult<Value> {
    let mut query = vec![
        ("uid", uid.to_string()),
        ("page", page.to_string()),
        ("feature", "0".to_owned()),
    ];
    if let Some(since) = since {
        query.push(("since_id", since.to_owned()));
    }
    let url = weibo::with_query(&format!("{STATUSES_URL}/mymblog"), &query);
    weibo::request_json(
        state,
        Method::GET,
        &url,
        HeaderProfile::Ajax,
        true,
        Retry::RateLimit,
        |request| request,
    )
    .await
}

pub(crate) async fn long_text(state: &AppState, id: &str) -> ApiResult<Value> {
    let url = weibo::with_query(&format!("{STATUSES_URL}/longtext"), &[("id", id)]);
    let response = weibo::request(
        state,
        Method::GET,
        &url,
        HeaderProfile::Ajax,
        true,
        Retry::RateLimit,
        |request| request,
    )
    .await?;
    let text = weibo::text(response).await?;
    Ok(serde_json::from_str(&text).unwrap_or_else(|_| json!({"data":null,"ok":1})))
}

async fn search(state: &AppState, uid: i64, page: i32, start: i64, end: i64) -> ApiResult<Value> {
    let mut query = vec![
        ("uid", uid.to_string()),
        ("page", page.to_string()),
        ("starttime", start.to_string()),
        ("endtime", end.to_string()),
    ];
    query.extend(
        [
            "hasori", "hasret", "hastext", "haspic", "hasvideo", "hasmusic",
        ]
        .into_iter()
        .map(|name| (name, "1".to_owned())),
    );
    let url = weibo::with_query(&format!("{STATUSES_URL}/searchProfile"), &query);
    let referer = header::HeaderValue::from_str(&format!("https://weibo.com/u/{uid}"))
        .expect("referer contains a numeric UID");
    let response = weibo::request(
        state,
        Method::GET,
        &url,
        HeaderProfile::Ajax,
        true,
        Retry::RateLimit,
        |request| {
            let mut headers = reqwest::header::HeaderMap::new();
            headers.insert(header::REFERER, referer.clone());
            request.headers(headers)
        },
    )
    .await?;
    let text = weibo::text(response).await?;
    Ok(serde_json::from_str(&text)
        .unwrap_or_else(|_| json!({"ok":1,"data":{"list":[],"total":0,"absstr":""}})))
}

async fn raw_blog(
    State(state): State<AppState>,
    RawQuery(raw): RawQuery,
) -> ApiResult<Json<Value>> {
    let query = query_pairs(raw.as_deref());
    let response = blog(
        &state,
        required(&query, "uid")?,
        required(&query, "page")?,
        parameter(&query, "sinceId"),
    )
    .await?;
    let data = &response["data"];
    Ok(Json(
        json!({"ok":to_int(&response["ok"]),"data":data.is_object().then(|| json!({
            "since_id": java_string(&data["since_id"]),
            "list": raw_mblogs(&data["list"]),
            "total": to_int(&data["total"]),
        }))}),
    ))
}

async fn raw_long_text(
    State(state): State<AppState>,
    RawQuery(raw): RawQuery,
) -> ApiResult<Json<Value>> {
    let query = query_pairs(raw.as_deref());
    let response = long_text(&state, &required::<String>(&query, "id")?).await?;
    let data = &response["data"];
    Ok(Json(
        json!({"ok":to_int(&response["ok"]),"data":data.is_object().then(|| json!({
            "longTextContent":java_string(&data["longTextContent"]),
            "longTextContent_raw":java_string(&data["longTextContent_raw"]),
            "isMarkdown":java_bool(&data["isMarkdown"]),
            "url_struct":data["url_struct"],
        }))}),
    ))
}

async fn raw_search(
    State(state): State<AppState>,
    RawQuery(raw): RawQuery,
) -> ApiResult<Json<Value>> {
    let query = query_pairs(raw.as_deref());
    let response = search(
        &state,
        required(&query, "uid")?,
        required(&query, "page")?,
        required(&query, "startTime")?,
        required(&query, "endTime")?,
    )
    .await?;
    let data = &response["data"];
    Ok(Json(
        json!({"ok":to_int(&response["ok"]),"data":data.is_object().then(|| json!({
            "list": raw_mblogs(&data["list"]), "total":data["total"], "absstr":java_string(&data["absstr"]),
        }))}),
    ))
}

fn java_string(value: &Value) -> Option<String> {
    match value {
        Value::String(value) => Some(value.clone()),
        Value::Number(_) | Value::Bool(_) => Some(value.to_string()),
        _ => None,
    }
}

fn java_bool(value: &Value) -> bool {
    value
        .as_bool()
        .or_else(|| value.as_str().and_then(|value| value.parse().ok()))
        .unwrap_or_else(|| value.as_i64().is_some_and(|value| value != 0))
}

fn raw_mblogs(list: &Value) -> Option<Vec<Value>> {
    list.as_array()
        .map(|list| list.iter().map(raw_mblog).collect())
}

fn raw_mblog(item: &Value) -> Value {
    if !item.is_object() {
        return Value::Null;
    }
    let mut projected = serde_json::Map::new();
    for name in [
        "mblogid",
        "created_at",
        "text",
        "text_raw",
        "source",
        "region_name",
    ] {
        projected.insert(name.to_owned(), json!(java_string(&item[name])));
    }
    for name in [
        "pic_num",
        "reposts_count",
        "comments_count",
        "attitudes_count",
    ] {
        projected.insert(name.to_owned(), json!(to_int(&item[name])));
    }
    projected.insert("id".into(), json!(integer(&item["id"])));
    projected.insert("isLongText".into(), json!(java_bool(&item["isLongText"])));
    let user = &item["user"];
    projected.insert(
        "user".into(),
        json!(user.is_object().then(|| {
            let mut fields = serde_json::Map::new();
            for name in [
                "screen_name",
                "profile_image_url",
                "avatar_large",
                "avatar_hd",
                "profile_url",
            ] {
                fields.insert(name.into(), json!(java_string(&user[name])));
            }
            fields.insert("id".into(), json!(integer(&user["id"])));
            fields.insert("verified".into(), json!(java_bool(&user["verified"])));
            fields
        })),
    );
    projected.insert("pic_infos".into(), json!(item["pic_infos"].as_object().map(|pictures| {
        pictures.iter().map(|(pid, info)| {
            let sizes = info.is_object().then(|| ["thumbnail", "large", "original", "largest"].into_iter()
                .map(|size| {
                    let image = &info[size];
                    (size.to_owned(), json!(image.is_object().then(|| json!({
                        "url":java_string(&image["url"]),"width":to_int(&image["width"]),"height":to_int(&image["height"])
                    }))))
                }).collect::<serde_json::Map<_, _>>());
            (pid.clone(), json!(sizes))
        }).collect::<serde_json::Map<_, _>>()
    })));
    projected.insert("page_info".into(), raw_page(&item["page_info"]));
    projected.insert(
        "retweeted_status".into(),
        raw_mblog(&item["retweeted_status"]),
    );
    let media = &item["mix_media_info"];
    projected.insert("mix_media_info".into(), json!(media.is_object().then(|| json!({
        "items": media["items"].as_array().map(|items| items.iter().map(|item| {
            json!(item.is_object().then(|| json!({"type":java_string(&item["type"]), "data":raw_page(&item["data"])})))
        }).collect::<Vec<_>>())
    }))));
    Value::Object(projected)
}

fn raw_page(page: &Value) -> Value {
    json!(page.is_object().then(|| {
        let media = &page["media_info"];
        json!({"page_pic":java_string(&page["page_pic"]),"page_url":java_string(&page["page_url"]),
        "media_info":media.is_object().then(|| json!({
            "h5_url":java_string(&media["h5_url"]),"stream_url":java_string(&media["stream_url"])
        }))})
    }))
}

fn require_blog_posts<'a>(response: &'a Value, action: &str) -> ApiResult<&'a [Value]> {
    if to_int(&response["ok"]) != 1 {
        return Err(upstream_error(format!("{action}响应失败：ok != 1。")));
    }
    response["data"]["list"]
        .as_array()
        .map(Vec::as_slice)
        .ok_or_else(|| upstream_error(format!("{action}响应缺少 data.list。")))
}

fn positive_uid(uid: i64) -> ApiResult<i64> {
    if uid <= 0 {
        Err(bad_request("uid 必须大于 0。"))
    } else {
        Ok(uid)
    }
}

async fn incremental(State(state): State<AppState>, request: Request) -> ApiResult<Json<Value>> {
    let uid = positive_uid(required(&post_parameters(request).await?, "uid")?)?;
    Ok(Json(capture_incremental(&state, uid).await?))
}

async fn add_blogger(
    State(state): State<AppState>,
    request: Request,
) -> ApiResult<Json<BloggerView>> {
    let uid = positive_uid(required(&post_parameters(request).await?, "uid")?)?;
    if find_blogger(&state, uid).await?.is_some() {
        return Err(bad_request("该博主已在列表中。"));
    }
    capture_incremental(&state, uid).await?;
    find_blogger(&state, uid)
        .await?
        .map(Json)
        .ok_or_else(|| bad_request("没有拉到该博主的微博，请确认 UID 是否正确。"))
}

async fn find_blogger(state: &AppState, uid: i64) -> ApiResult<Option<BloggerView>> {
    state
        .db
        .read(move |db| {
            db.prepare_cached(
                "SELECT uid, screen_name, avatar, profile_url, verified FROM bloggers WHERE uid = ?",
            )?
            .query_row([uid], |row| blogger(row, 0))
            .optional()
        })
        .await
        .map_err(database_error)
}

pub(crate) fn spawn_background(state: AppState) {
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        loop {
            if state.credential.get().is_some() {
                let uids = state
                    .db
                    .read(|db| {
                        db.prepare_cached("SELECT uid FROM bloggers ORDER BY uid")?
                            .query_map([], |row| row.get::<_, i64>(0))?
                            .collect::<rusqlite::Result<Vec<_>>>()
                    })
                    .await;
                match uids {
                    Ok(uids) => {
                        for uid in uids {
                            if let Err(error) = capture_incremental(&state, uid).await {
                                eprintln!("博主 {uid} 增量同步失败：{error}");
                            }
                        }
                    }
                    Err(error) => eprintln!("查询博主列表失败：{error}"),
                }
            }
            tokio::time::sleep(std::time::Duration::from_secs(600)).await;
        }
    });
}

async fn capture_incremental(state: &AppState, uid: i64) -> ApiResult<Value> {
    let latest = state
        .db
        .read(move |db| {
            db.prepare_cached(
                "SELECT coalesce((SELECT latest_post_id FROM bloggers WHERE uid = ?), 0)",
            )?
            .query_row([uid], |row| row.get::<_, i64>(0))
        })
        .await
        .map_err(database_error)?;
    let mut page = 1;
    let mut since = None::<String>;
    let mut fetched = 0;
    let mut inserted = 0;
    loop {
        let response = blog(state, uid, page, since.as_deref()).await?;
        let posts = require_blog_posts(&response, "微博列表")?;
        let Some(first) = posts.first() else { break };
        let captured = Timestamp::now().as_millisecond();
        save_blogger(state, &first["user"], captured).await?;
        let mut reached = false;
        let mut batch = Vec::new();
        for item in posts {
            fetched += 1;
            let post_id = required_number(item, "id")?;
            if latest > 0 && post_id <= latest {
                reached = true;
                continue;
            }
            batch.push(prepare_post(state, item, captured).await?);
        }
        inserted += insert_posts_batch(state, batch).await?;
        if latest == 0 || reached {
            break;
        }
        let new_cursor = string(&response["data"]["since_id"]);
        if new_cursor.trim().is_empty() || since.as_deref() == Some(new_cursor) {
            return Err(upstream_error("微博列表响应缺少 data.since_id。"));
        }
        since = Some(new_cursor.to_owned());
        page += 1;
    }
    if inserted > 0 || latest == 0 && fetched > 0 {
        state
            .db
            .run(move |db| {
                db.prepare_cached(
                    "UPDATE bloggers SET latest_post_id = coalesce((SELECT max(post_id) FROM posts WHERE uid = ?1), 0) WHERE uid = ?1",
                )?
                .execute([uid])?;
                Ok(())
            })
            .await
            .map_err(database_error)?;
    }
    Ok(json!({"fetchedCount":fetched,"insertedCount":inserted,"ignoredCount":fetched-inserted}))
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HistoryStatus {
    uid: i64,
    start: String,
    end: String,
    phase: HistoryPhase,
    current_date: Option<String>,
    fetched_count: i64,
    inserted_count: i64,
    failure_reason: Option<&'static str>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
enum HistoryPhase {
    Pending,
    Running,
    Succeeded,
    Failed,
}

async fn range_status(State(state): State<AppState>) -> Response {
    let status = state.post_history.lock().unwrap().clone();
    let mut response = match status {
        Some(task) => Json(task).into_response(),
        None => StatusCode::NO_CONTENT.into_response(),
    };
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    response
}

async fn range(State(state): State<AppState>, request: Request) -> ApiResult<StatusCode> {
    let query = post_parameters(request).await?;
    let uid = positive_uid(required(&query, "uid")?)?;
    let start = parse_time(&required::<String>(&query, "start")?)?;
    let end = parse_time(&required::<String>(&query, "end")?)?;
    if start > end {
        return Err(bad_request("start 不能晚于 end。"));
    }
    let to_local = |epoch| shanghai::local_time(epoch).map(|local| local.date());
    let first_date = to_local(start).ok_or_else(|| bad_request("日期格式无效。"))?;
    let final_date = to_local(end).ok_or_else(|| bad_request("日期格式无效。"))?;
    let mut task = HistoryStatus {
        uid,
        start: first_date.to_string(),
        end: final_date.to_string(),
        phase: HistoryPhase::Pending,
        current_date: None,
        fetched_count: 0,
        inserted_count: 0,
        failure_reason: None,
    };
    {
        let mut status = state.post_history.lock().unwrap();
        if status
            .as_ref()
            .is_some_and(|task| matches!(task.phase, HistoryPhase::Pending | HistoryPhase::Running))
        {
            return Ok(StatusCode::CONFLICT);
        }
        *status = Some(task.clone());
    }
    tokio::spawn(async move {
        match capture_range(&state, &mut task, start, end, first_date, final_date).await {
            Ok(()) => task.phase = HistoryPhase::Succeeded,
            Err(error) => {
                eprintln!("博主 {uid} 历史同步失败：{error}");
                task.phase = HistoryPhase::Failed;
                task.failure_reason = Some(match error.status {
                    StatusCode::UNAUTHORIZED => "微博登录已失效。",
                    StatusCode::TOO_MANY_REQUESTS => "微博请求过于频繁。",
                    StatusCode::INTERNAL_SERVER_ERROR => "处理或保存微博失败。",
                    _ => "微博请求失败。",
                });
            }
        }
        *state.post_history.lock().unwrap() = Some(task);
    });
    Ok(StatusCode::NO_CONTENT)
}

async fn capture_range(
    state: &AppState,
    task: &mut HistoryStatus,
    start: i64,
    end: i64,
    mut date: Date,
    final_date: Date,
) -> ApiResult<()> {
    let mut requested = false;
    loop {
        task.phase = HistoryPhase::Running;
        task.current_date = Some(date.to_string());
        *state.post_history.lock().unwrap() = Some(task.clone());
        let next = date.tomorrow().map_err(|_| bad_request("日期格式无效。"))?;
        let lower = shanghai::start_of_day(date).unwrap_or(start).max(start);
        let upper = (shanghai::start_of_day(next).unwrap_or(end.saturating_add(1)) - 1).min(end);
        let mut page = 1;
        loop {
            if requested {
                tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            }
            requested = true;
            let response = search(
                state,
                task.uid,
                page,
                lower.div_euclid(1000),
                upper.div_euclid(1000),
            )
            .await?;
            let posts = require_blog_posts(&response, "微博搜索")?;
            let Some(first) = posts.first() else { break };
            let captured = Timestamp::now().as_millisecond();
            save_blogger(state, &first["user"], captured).await?;
            let mut batch = Vec::with_capacity(posts.len());
            for item in posts {
                task.fetched_count += 1;
                batch.push(prepare_post(state, item, captured).await?);
            }
            task.inserted_count += insert_posts_batch(state, batch).await?;
            page += 1;
        }
        if date == final_date {
            return Ok(());
        }
        date = next;
    }
}

fn integer(value: &Value) -> Option<i64> {
    value.as_i64().or_else(|| value.as_str()?.parse().ok())
}

fn to_int(value: &Value) -> i64 {
    integer(value).unwrap_or_default()
}

fn required_number(value: &Value, field: &str) -> ApiResult<i64> {
    integer(&value[field]).ok_or_else(|| upstream_error(format!("微博响应缺少 {field}。")))
}

async fn save_blogger(state: &AppState, user: &Value, captured: i64) -> ApiResult<()> {
    let uid = required_number(user, "id")?;
    let screen_name = string(&user["screen_name"]).to_owned();
    let avatar = string(&user["avatar_large"]);
    let avatar = if avatar.trim().is_empty() {
        string(&user["profile_image_url"])
    } else {
        avatar
    }
    .to_owned();
    let profile_url = string(&user["profile_url"]).to_owned();
    let verified = user["verified"].as_bool().unwrap_or_default();
    state.db.run(move |db| {
        db.execute(
            "INSERT INTO bloggers(uid,screen_name,avatar,profile_url,verified,created_at,updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?6) ON CONFLICT(uid) DO UPDATE SET screen_name=excluded.screen_name,
             avatar=excluded.avatar,profile_url=excluded.profile_url,verified=excluded.verified,updated_at=excluded.updated_at",
            params![uid, screen_name, avatar, profile_url, verified, captured],
        )?;
        Ok(())
    }).await.map_err(database_error)
}

struct PreparedPost {
    mblogid: String,
    id: i64,
    uid: i64,
    content: String,
    raw: String,
    source: String,
    region: String,
    pics: String,
    video_cover: String,
    video_page: String,
    retweet: String,
    reposts: i64,
    comments: i64,
    attitudes: i64,
    created: i64,
    captured: i64,
}

async fn prepare_post(state: &AppState, item: &Value, captured: i64) -> ApiResult<PreparedPost> {
    let id = required_number(item, "id")?;
    let uid = required_number(&item["user"], "id")?;
    let mblogid = item["mblogid"]
        .as_str()
        .ok_or_else(|| upstream_error("微博响应缺少 mblogid。"))?
        .to_owned();
    let created = weibo_timestamp(string(&item["created_at"]))?;
    let (content, raw) = captured_text(state, item).await?;
    let source = strip_tags(string(&item["source"]));
    let region = string(&item["region_name"]).to_owned();
    let pics = captured_pics(&item["pic_infos"]).to_string();
    let (video_cover, video_page) = captured_video(item);
    let (video_cover, video_page) = (video_cover.to_owned(), video_page.to_owned());
    let quote = &item["retweeted_status"];
    let retweet = if quote.is_object() {
        let (content, raw) = captured_text(state, quote).await?;
        let (cover, page) = captured_video(quote);
        let date = string(&quote["created_at"]);
        let date = if date.trim().is_empty() {
            0
        } else {
            weibo_timestamp(date)?
        };
        json!({"post_id":to_int(&quote["id"]),"mblogid":string(&quote["mblogid"]),
            "content":content,"content_raw":raw,"uid":to_int(&quote["user"]["id"]),
            "screen_name":string(&quote["user"]["screen_name"]),"created_at":date,
            "pics":captured_pics(&quote["pic_infos"]),"video_cover_url":cover,"video_page_url":page}).to_string()
    } else {
        String::new()
    };
    let reposts = to_int(&item["reposts_count"]);
    let comments = to_int(&item["comments_count"]);
    let attitudes = to_int(&item["attitudes_count"]);
    Ok(PreparedPost {
        mblogid,
        id,
        uid,
        content,
        raw,
        source,
        region,
        pics,
        video_cover,
        video_page,
        retweet,
        reposts,
        comments,
        attitudes,
        created,
        captured,
    })
}

async fn insert_posts_batch(state: &AppState, batch: Vec<PreparedPost>) -> ApiResult<i64> {
    if batch.is_empty() {
        return Ok(0);
    }
    state
        .db
        .run(move |db| {
            let transaction = db.transaction()?;
            let mut inserted = 0i64;
            {
                let mut statement = transaction.prepare_cached(
                    "INSERT OR IGNORE INTO posts (mblogid,post_id,uid,content,content_raw,source,region,pics_json,
                        video_cover_url,video_page_url,retweeted_json,reposts_count,comments_count,attitudes_count,
                        created_at,saved_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                )?;
                for post in batch {
                    inserted += statement.execute(params![
                        post.mblogid,
                        post.id,
                        post.uid,
                        post.content,
                        post.raw,
                        post.source,
                        post.region,
                        post.pics,
                        post.video_cover,
                        post.video_page,
                        post.retweet,
                        post.reposts,
                        post.comments,
                        post.attitudes,
                        post.created,
                        post.captured
                    ])? as i64;
                }
            }
            transaction.commit()?;
            Ok(inserted)
        })
        .await
        .map_err(database_error)
}

fn weibo_timestamp(value: &str) -> ApiResult<i64> {
    Timestamp::strptime("%a %b %d %H:%M:%S %z %Y", value)
        .map(Timestamp::as_millisecond)
        .map_err(|_| upstream_error("微博创建时间格式无效。"))
}

async fn captured_text(state: &AppState, item: &Value) -> ApiResult<(String, String)> {
    if item["isLongText"].as_bool().unwrap_or_default() {
        let id = string(&item["mblogid"]);
        let long = long_text(state, id).await?;
        if to_int(&long["ok"]) != 1 {
            return Err(upstream_error(format!("长文响应失败：mblogId = {id}。")));
        }
        if long["data"].is_object() {
            return Ok((
                string(&long["data"]["longTextContent"]).to_owned(),
                string(&long["data"]["longTextContent_raw"]).to_owned(),
            ));
        }
    }
    Ok((
        string(&item["text"]).to_owned(),
        string(&item["text_raw"]).to_owned(),
    ))
}

fn captured_pics(pictures: &Value) -> Value {
    let result: Vec<_> = pictures.as_object().into_iter().flatten().map(|(pid, picture)| {
        let thumbnail = &picture["thumbnail"];
        let original = ["largest","original"].iter()
            .map(|key| &picture[key])
            .find(|image| !string(&image["url"]).trim().is_empty())
            .unwrap_or(&picture["large"]);
        let media = |image: &Value| json!({"url":string(&image["url"]),"w":to_int(&image["width"]),"h":to_int(&image["height"])});
        json!({"pid":pid,"thumbnail":media(thumbnail),"original":media(original)})
    }).collect();
    json!(result)
}

fn captured_video(item: &Value) -> (&str, &str) {
    let page = &item["page_info"];
    let cover = string(&page["page_pic"]);
    let url = string(&page["media_info"]["h5_url"]);
    if !cover.trim().is_empty() && !url.trim().is_empty() {
        return (cover, url);
    }
    for media in item["mix_media_info"]["items"]
        .as_array()
        .into_iter()
        .flatten()
    {
        if string(&media["type"]) == "video" {
            let data = &media["data"];
            let cover = string(&data["page_pic"]);
            let url = string(&data["media_info"]["h5_url"]);
            if !cover.trim().is_empty() || !url.trim().is_empty() {
                return (cover, url);
            }
        }
    }
    (cover, url)
}

fn strip_tags(value: &str) -> String {
    static TAGS: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| regex::Regex::new(r"<[^>]*>").expect("static regex"));
    TAGS.replace_all(value, "").into_owned()
}

async fn post_ref(state: &AppState, mblog_id: String) -> ApiResult<(i64, i64)> {
    state
        .db
        .read(move |db| {
            db.prepare_cached("SELECT post_id, uid FROM posts WHERE mblogid = ?")?
                .query_row([mblog_id], |row| Ok((row.get(0)?, row.get(1)?)))
                .optional()
        })
        .await
        .map_err(database_error)?
        .ok_or_else(|| WeiboError::new(StatusCode::NOT_FOUND, "本地微博不存在。"))
}

async fn post_id(state: &AppState, mblog_id: String) -> ApiResult<i64> {
    post_ref(state, mblog_id).await.map(|(id, _)| id)
}

async fn local_like(State(state): State<AppState>, RawQuery(raw): RawQuery) -> ApiResult<Response> {
    let query = query_pairs(raw.as_deref());
    let id = post_id(&state, required(&query, "mblogId")?).await?;
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(query_like(&state, id).await?),
    )
        .into_response())
}

async fn raw_like(
    State(state): State<AppState>,
    RawQuery(raw): RawQuery,
) -> ApiResult<Json<Value>> {
    Ok(Json(
        query_like(&state, required(&query_pairs(raw.as_deref()), "id")?).await?,
    ))
}

async fn set_local_like(State(state): State<AppState>, request: Request) -> ApiResult<StatusCode> {
    let query = post_parameters(request).await?;
    let id = post_id(&state, required(&query, "mblogId")?).await?;
    write_like(&state, id, required(&query, "liked")?).await
}

async fn set_raw_like(State(state): State<AppState>, request: Request) -> ApiResult<StatusCode> {
    let query = post_parameters(request).await?;
    write_like(&state, required(&query, "id")?, required(&query, "liked")?).await
}

async fn local_comments(
    State(state): State<AppState>,
    RawQuery(raw): RawQuery,
) -> ApiResult<Response> {
    let query = query_pairs(raw.as_deref());
    let (id, uid) = post_ref(&state, required(&query, "mblogId")?).await?;
    let max_id = parameter(&query, "maxId");
    let count = parse_optional::<i32>(&query, "count")?.unwrap_or(20);
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(query_comments(&state, id, uid, max_id, count).await?),
    )
        .into_response())
}

async fn raw_comments(
    State(state): State<AppState>,
    RawQuery(raw): RawQuery,
) -> ApiResult<Json<Value>> {
    let query = query_pairs(raw.as_deref());
    let id = required(&query, "id")?;
    let uid = required(&query, "uid")?;
    let max_id = parameter(&query, "maxId");
    let count = parse_optional::<i32>(&query, "count")?.unwrap_or(20);
    Ok(Json(query_comments(&state, id, uid, max_id, count).await?))
}

async fn local_comment_replies(
    State(state): State<AppState>,
    RawQuery(raw): RawQuery,
) -> ApiResult<Response> {
    let query = query_pairs(raw.as_deref());
    let (_, uid) = post_ref(&state, required(&query, "mblogId")?).await?;
    let root_id: String = required(&query, "rootCommentId")?;
    let max_id = parameter(&query, "maxId");
    let count = parse_optional::<i32>(&query, "count")?.unwrap_or(20);
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(query_comment_replies(&state, &root_id, uid, max_id, count).await?),
    )
        .into_response())
}

async fn raw_comment_replies(
    State(state): State<AppState>,
    RawQuery(raw): RawQuery,
) -> ApiResult<Json<Value>> {
    let query = query_pairs(raw.as_deref());
    let root_id: String = required(&query, "rootCommentId")?;
    let uid = required(&query, "uid")?;
    let max_id = parameter(&query, "maxId");
    let count = parse_optional::<i32>(&query, "count")?.unwrap_or(20);
    Ok(Json(
        query_comment_replies(&state, &root_id, uid, max_id, count).await?,
    ))
}

async fn set_local_comment_like(
    State(state): State<AppState>,
    request: Request,
) -> ApiResult<StatusCode> {
    let query = post_parameters(request).await?;
    let comment_id: String = required(&query, "commentId")?;
    write_comment_like(&state, &comment_id, required(&query, "liked")?).await
}

async fn set_raw_comment_like(
    State(state): State<AppState>,
    request: Request,
) -> ApiResult<StatusCode> {
    let query = post_parameters(request).await?;
    let comment_id: String = required(&query, "commentId")?;
    write_comment_like(&state, &comment_id, required(&query, "liked")?).await
}

async fn post_parameters(request: Request) -> ApiResult<Vec<(String, String)>> {
    let mut parameters = query_pairs(request.uri().query());
    let has_form = request
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.split(';').next() == Some("application/x-www-form-urlencoded"));
    if has_form {
        let body = axum::body::to_bytes(request.into_body(), 2 * 1024 * 1024)
            .await
            .map_err(|_| bad_request("读取请求表单失败。"))?;
        let body = std::str::from_utf8(&body).map_err(|_| bad_request("请求表单格式无效。"))?;
        parameters.extend(query_pairs(Some(body)));
    }
    Ok(parameters)
}

fn positive_post(id: i64) -> ApiResult<()> {
    if id > 0 {
        Ok(())
    } else {
        Err(bad_request("微博数字 ID 必须大于 0。"))
    }
}

async fn query_like(state: &AppState, id: i64) -> ApiResult<Value> {
    positive_post(id)?;
    let body = like_success(status_show(state, &id.to_string()).await?).await?;
    let status = body["attitudes_status"].as_i64();
    let count = body["attitudes_count"].as_i64();
    if integer(&body["idstr"]) != Some(id)
        || !matches!(status, Some(0 | 1))
        || !count.is_some_and(|count| (0..=i64::from(i32::MAX)).contains(&count))
    {
        return Err(upstream_error("微博点赞状态不完整，请重试。"));
    }
    let comments_count = body["comments_count"]
        .as_i64()
        .filter(|value| (0..=i64::from(i32::MAX)).contains(value));
    Ok(json!({
        "liked": status == Some(1),
        "count": count,
        "commentsCount": comments_count
    }))
}

async fn status_show(state: &AppState, id: &str) -> ApiResult<reqwest::Response> {
    let query = [("id", id), ("locale", "zh-CN")];
    weibo::request(
        state,
        Method::GET,
        &format!("{STATUSES_URL}/show"),
        HeaderProfile::Ajax,
        true,
        Retry::RateLimit,
        |request| request.query(&query),
    )
    .await
}

pub(crate) async fn post_detail(state: &AppState, id: &str) -> ApiResult<Value> {
    let response = status_show(state, id).await?;
    let status = response.status();
    let body: Value = weibo::json(response).await?;
    if !status.is_success() || to_int(&body["ok"]) <= 0 || body["idstr"].as_str() != Some(id) {
        return Err(upstream_error("微博详情暂不可用。"));
    }
    Ok(body)
}

pub(crate) async fn video_source(
    state: &AppState,
    id: &str,
    video_index: usize,
) -> ApiResult<reqwest::Url> {
    let detail = post_detail(state, id).await?;
    std::iter::once(&detail["page_info"])
        .chain(
            detail["mix_media_info"]["items"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|item| item["type"].as_str() == Some("video"))
                .map(|item| &item["data"]),
        )
        .filter_map(|page| {
            page["media_info"]["playback_list"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|item| reqwest::Url::parse(item["play_info"]["url"].as_str()?).ok())
                .find(|url| {
                    url.scheme() == "https"
                        && url
                            .host_str()
                            .is_some_and(|host| host.ends_with(".weibocdn.com"))
                        && url.username().is_empty()
                        && url.password().is_none()
                        && url.port_or_known_default() == Some(443)
                        && url.path().to_ascii_lowercase().ends_with(".mp4")
                })
        })
        .nth(video_index)
        .ok_or_else(|| upstream_error("该微博没有可播放的视频。"))
}

async fn write_like(state: &AppState, id: i64, liked: bool) -> ApiResult<StatusCode> {
    positive_post(id)?;
    let action = if liked { "setLike" } else { "cancelLike" };
    post_with_xsrf(
        state,
        &format!("{STATUSES_URL}/{action}"),
        &[("id", id.to_string())],
    )
    .await
}

async fn write_comment_like(
    state: &AppState,
    comment_id: &str,
    liked: bool,
) -> ApiResult<StatusCode> {
    let normalized = positive_comment_id(comment_id)?;
    let action = if liked { "updateLike" } else { "destroyLike" };
    post_with_xsrf(
        state,
        &format!("{STATUSES_URL}/{action}"),
        &[
            ("object_id", normalized),
            ("object_type", "comment".to_owned()),
        ],
    )
    .await
}

async fn post_with_xsrf(
    state: &AppState,
    url: &str,
    form: &[(&str, String)],
) -> ApiResult<StatusCode> {
    let current = state
        .credential
        .get()
        .ok_or_else(|| WeiboError::new(StatusCode::UNAUTHORIZED, "未登录，请扫码登录后重试。"))?;
    let response = weibo::request(
        state,
        Method::GET,
        "https://weibo.com/",
        HeaderProfile::Ajax,
        false,
        Retry::RateLimit,
        |request| request.header(header::COOKIE, &current),
    )
    .await?;
    let mut cookies = parse_cookie_pairs(&current);
    let status = response.status();
    for value in response.headers().get_all(header::SET_COOKIE) {
        if let Some((name, value)) = value
            .to_str()
            .ok()
            .and_then(|header| header.split(';').next())
            .and_then(|pair| pair.split_once('='))
        {
            let name = name.trim();
            let value = value.trim();
            if matches!(name, "XSRF-TOKEN" | "WBPSESS") && !value.is_empty() {
                upsert_cookie_pair(&mut cookies, name, value);
            }
        }
    }
    let raw_token = cookies
        .iter()
        .find(|(name, _)| name == "XSRF-TOKEN")
        .map(|(_, value)| value.as_str())
        .filter(|value| !value.is_empty());
    let token = raw_token
        .filter(|_| status == StatusCode::OK)
        .and_then(decode_xsrf_token)
        .ok_or_else(|| upstream_error("无法获取微博点赞验证信息，请重新登录后重试。"))?;
    let cookie = format_cookie_pairs(&cookies);
    like_success(
        weibo::request(
            state,
            Method::POST,
            url,
            HeaderProfile::Ajax,
            false,
            Retry::Once,
            |request| {
                request
                    .header(header::COOKIE, &cookie)
                    .header(header::ORIGIN, "https://weibo.com")
                    .header("x-xsrf-token", &token)
                    .form(form)
            },
        )
        .await?,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

fn parse_cookie_pairs(raw: &str) -> Vec<(String, String)> {
    let mut pairs = Vec::new();
    for segment in raw.split(';') {
        if let Some((name, value)) = segment.split_once('=') {
            let name = name.trim();
            if !name.is_empty() {
                upsert_cookie_pair(&mut pairs, name, value.trim());
            }
        }
    }
    pairs
}

fn upsert_cookie_pair(pairs: &mut Vec<(String, String)>, name: &str, value: &str) {
    if let Some((_, existing)) = pairs.iter_mut().find(|(key, _)| key == name) {
        *existing = value.to_owned();
    } else {
        pairs.push((name.to_owned(), value.to_owned()));
    }
}

fn format_cookie_pairs(pairs: &[(String, String)]) -> String {
    pairs
        .iter()
        .map(|(name, value)| format!("{name}={value}"))
        .collect::<Vec<_>>()
        .join("; ")
}

fn decode_xsrf_token(value: &str) -> Option<String> {
    let escaped = value
        .replace('+', "%2B")
        .replace('&', "%26")
        .replace('#', "%23");
    query_pairs(Some(&format!("token={escaped}")))
        .into_iter()
        .next()
        .map(|(_, decoded)| decoded)
        .filter(|decoded| !decoded.is_empty())
}

fn positive_comment_id(value: &str) -> ApiResult<String> {
    let trimmed = value.trim();
    let parsed = trimmed
        .parse::<i64>()
        .map_err(|_| bad_request("评论数字 ID 必须大于 0。"))?;
    if parsed <= 0 {
        return Err(bad_request("评论数字 ID 必须大于 0。"));
    }
    Ok(parsed.to_string())
}

fn normalize_max_id(value: Option<&str>) -> ApiResult<Option<String>> {
    let Some(trimmed) = value.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    let parsed = trimmed
        .parse::<i64>()
        .map_err(|_| bad_request("maxId 格式无效。"))?;
    if parsed < 0 {
        return Err(bad_request("maxId 格式无效。"));
    }
    Ok(Some(parsed.to_string()))
}

fn validate_comment_count(count: i32) -> ApiResult<()> {
    if (1..=50).contains(&count) {
        Ok(())
    } else {
        Err(bad_request("count 必须介于 1 和 50 之间。"))
    }
}

async fn query_comments(
    state: &AppState,
    post_id: i64,
    post_uid: i64,
    max_id: Option<&str>,
    count: i32,
) -> ApiResult<Value> {
    positive_post(post_id)?;
    if post_uid <= 0 {
        return Err(bad_request("博主 UID 必须大于 0。"));
    }
    validate_comment_count(count)?;
    let cursor = normalize_max_id(max_id)?;
    let mut query = vec![
        ("flow", "0".to_owned()),
        ("is_reload", "1".to_owned()),
        ("id", post_id.to_string()),
        ("is_show_bulletin", "2".to_owned()),
        ("is_mix", "0".to_owned()),
        ("count", count.to_string()),
        ("uid", post_uid.to_string()),
        ("fetch_level", "0".to_owned()),
        ("locale", "zh-CN".to_owned()),
    ];
    let cursor = cursor.filter(|value| value != "0");
    let first_page = cursor.is_none();
    if let Some(cursor) = cursor {
        query.push(("max_id", cursor));
    }
    let body = fetch_comments(state, &query).await?;
    Ok(parse_comment_page(&body, post_uid, true, first_page))
}

async fn query_comment_replies(
    state: &AppState,
    root_comment_id: &str,
    post_uid: i64,
    max_id: Option<&str>,
    count: i32,
) -> ApiResult<Value> {
    let root_id = positive_comment_id(root_comment_id)?;
    if post_uid <= 0 {
        return Err(bad_request("博主 UID 必须大于 0。"));
    }
    validate_comment_count(count)?;
    let cursor = normalize_max_id(max_id)?.unwrap_or_else(|| "0".to_owned());
    let first_page = cursor == "0";
    let query = vec![
        ("flow", "0".to_owned()),
        ("is_reload", "1".to_owned()),
        ("id", root_id),
        ("is_show_bulletin", "2".to_owned()),
        ("is_mix", "1".to_owned()),
        ("fetch_level", "1".to_owned()),
        ("max_id", cursor),
        ("count", count.to_string()),
        ("uid", post_uid.to_string()),
        ("locale", "zh-CN".to_owned()),
    ];
    let body = fetch_comments(state, &query).await?;
    Ok(parse_comment_page(&body, post_uid, false, first_page))
}

async fn fetch_comments(state: &AppState, query: &[(&str, String)]) -> ApiResult<Value> {
    let url = weibo::with_query(&format!("{STATUSES_URL}/buildComments"), query);
    let response = weibo::request(
        state,
        Method::GET,
        &url,
        HeaderProfile::Ajax,
        true,
        Retry::RateLimit,
        |request| request,
    )
    .await?;
    let status = response.status();
    let contents = weibo::text(response).await?;
    let body: Value = serde_json::from_str(&contents)
        .map_err(|_| upstream_error("微博评论接口返回无效响应，请稍后重试。"))?;
    if status != StatusCode::OK || to_int(&body["ok"]) <= 0 {
        return Err(upstream_error("微博评论接口请求失败，请稍后重试。"));
    }
    Ok(body)
}

fn parse_comment_page(
    body: &Value,
    post_uid: i64,
    include_replies: bool,
    first_page: bool,
) -> Value {
    let items: Vec<Value> = body["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|item| item.is_object())
        .map(|item| parse_comment(item, post_uid, include_replies))
        .collect();
    let total = non_negative_i32(&body["total_number"]);
    let all_accounted = first_page
        && total > 0
        && accounted_comment_count(&items, include_replies) >= total as usize;
    let next_max_id = if items.is_empty() || all_accounted {
        None
    } else {
        integer(&body["max_id"])
            .filter(|value| *value > 0)
            .map(|value| value.to_string())
    };
    let has_more = next_max_id.is_some();
    json!({
        "items": items,
        "total": total,
        "nextMaxId": next_max_id,
        "hasMore": has_more
    })
}

fn accounted_comment_count(items: &[Value], include_replies: bool) -> usize {
    let mut seen = HashSet::new();
    let mut count = 0_usize;
    for item in items {
        let id = string(&item["id"]);
        if !id.is_empty() && !seen.insert(id.to_owned()) {
            continue;
        }
        count = count.saturating_add(1);
        if include_replies {
            let reply_count = non_negative_i32(&item["replyCount"]) as usize;
            let preview_len = item["replies"].as_array().map_or(0, Vec::len);
            count = count.saturating_add(reply_count.max(preview_len));
        }
    }
    count
}

fn parse_comment(node: &Value, post_uid: i64, include_replies: bool) -> Value {
    let id = non_blank_id(node, "idstr", "id");
    let root_id = {
        let candidate = non_blank_id(node, "rootidstr", "rootid");
        if candidate.is_empty() {
            id.clone()
        } else {
            candidate
        }
    };
    let user = &node["user"];
    let user_uid = to_int(&user["id"]);
    let avatar = {
        let large = string(&user["avatar_large"]).trim();
        if large.is_empty() {
            string(&user["profile_image_url"]).trim()
        } else {
            large
        }
    };
    let like_count = if node.get("like_counts").is_some() {
        non_negative_i32(&node["like_counts"])
    } else {
        non_negative_i32(&node["like_count"])
    };
    let (reply_count, replies) = if include_replies {
        let items: Vec<Value> = node["comments"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|child| child.is_object())
            .map(|child| parse_comment(child, post_uid, false))
            .collect();
        (non_negative_i32(&node["total_number"]), items)
    } else {
        (0, Vec::new())
    };
    let reply_to = parse_reply_target(&node["reply_comment"]);
    let created_at = weibo_timestamp(string(&node["created_at"])).unwrap_or_default();
    let region = strip_tags(string(&node["source"])).trim().to_owned();
    json!({
        "id": id,
        "rootId": root_id,
        "content": string(&node["text"]),
        "contentRaw": string(&node["text_raw"]),
        "createdAt": created_at,
        "region": region,
        "liked": node["liked"].as_bool().unwrap_or_default(),
        "likeCount": like_count,
        "author": user_uid > 0 && user_uid == post_uid,
        "likedByAuthor": node["isLikedByMblogAuthor"].as_bool().unwrap_or_default(),
        "user": {
            "uid": user_uid,
            "screenName": string(&user["screen_name"]),
            "avatar": avatar,
            "profileUrl": string(&user["profile_url"]),
            "verified": user["verified"].as_bool().unwrap_or_default()
        },
        "pics": parse_comment_pics(node),
        "replyCount": reply_count,
        "replies": replies,
        "replyTo": reply_to
    })
}

fn parse_reply_target(reply: &Value) -> Value {
    if !reply.is_object() {
        return Value::Null;
    }
    let comment_id = non_blank_id(reply, "idstr", "id");
    let user = &reply["user"];
    let uid = to_int(&user["id"]);
    let screen_name = string(&user["screen_name"]);
    if comment_id.is_empty() && screen_name.is_empty() {
        return Value::Null;
    }
    json!({
        "commentId": comment_id,
        "uid": uid,
        "screenName": screen_name
    })
}

fn parse_comment_pics(node: &Value) -> Vec<Value> {
    if node.get("pic_num").is_some_and(|value| !value.is_null())
        && non_negative_i32(&node["pic_num"]) == 0
        && !node["pic"].is_object()
    {
        return Vec::new();
    }
    let comment_id = non_blank_id(node, "idstr", "id");
    let mut pics = Vec::new();
    let mut seen = HashSet::new();
    for entry in node["url_struct"].as_array().into_iter().flatten() {
        if !url_struct_belongs_to_comment(node, entry, &comment_id) {
            continue;
        }
        let Some(pic_infos) = entry["pic_infos"].as_object() else {
            continue;
        };
        if pic_infos.is_empty() {
            continue;
        }
        let pic_ids = entry["pic_ids"].as_array();
        if let Some(ids) = pic_ids.filter(|ids| !ids.is_empty()) {
            for pid in ids.iter().filter_map(Value::as_str).map(str::trim) {
                if !pid.is_empty()
                    && seen.insert(pid.to_owned())
                    && let Some(info) = pic_infos.get(pid)
                    && let Some(view) = build_comment_pic(pid, info)
                {
                    pics.push(view);
                }
            }
        } else {
            for (pid, info) in pic_infos {
                if !pid.is_empty()
                    && seen.insert(pid.clone())
                    && let Some(view) = build_comment_pic(pid, info)
                {
                    pics.push(view);
                }
            }
        }
    }
    if pics.is_empty() && node["pic"].is_object() {
        let pid = string(&node["pic"]["pid"]).trim();
        let pid = if pid.is_empty() { "comment-pic" } else { pid };
        if let Some(view) = build_comment_pic(pid, &node["pic"]) {
            pics.push(view);
        }
    }
    pics
}

fn url_struct_belongs_to_comment(node: &Value, entry: &Value, comment_id: &str) -> bool {
    let owner_id = non_blank_id(&entry["vip_gif"], "comment_id_str", "comment_id");
    if !owner_id.is_empty() && !comment_id.is_empty() {
        return owner_id == comment_id;
    }
    let short_url = string(&entry["short_url"]).trim();
    if short_url.is_empty() {
        return true;
    }
    if let Some(mix_media_ids) = node["mix_media_ids"].as_array() {
        return mix_media_ids
            .iter()
            .any(|item| string(item).trim() == short_url);
    }
    let text_raw = string(&node["text_raw"]);
    let text = string(&node["text"]);
    if !text_raw.is_empty() || !text.is_empty() {
        return text_raw.contains(short_url) || text.contains(short_url);
    }
    true
}

fn build_comment_pic(pid: &str, info: &Value) -> Option<Value> {
    if !info.is_object() {
        return None;
    }
    let thumbnail = first_comment_image(info, &["bmiddle", "thumbnail", "large"]);
    let original = first_comment_image(
        info,
        &["woriginal", "largest", "original", "large", "bmiddle"],
    );
    let mut thumb_url = thumbnail
        .map(|value| proxy_comment_image(string(&value["url"])))
        .unwrap_or_default();
    let mut orig_url = original
        .map(|value| proxy_comment_image(string(&value["url"])))
        .unwrap_or_default();
    if thumb_url.is_empty() && orig_url.is_empty() {
        return None;
    }
    if thumb_url.is_empty() {
        thumb_url = orig_url.clone();
    }
    if orig_url.is_empty() {
        orig_url = thumb_url.clone();
    }
    Some(json!({
        "pid": pid,
        "thumbnailWidth": thumbnail.map(|value| non_negative_i32(&value["width"])).unwrap_or_default(),
        "thumbnailHeight": thumbnail.map(|value| non_negative_i32(&value["height"])).unwrap_or_default(),
        "originalWidth": original.map(|value| non_negative_i32(&value["width"])).unwrap_or_default(),
        "originalHeight": original.map(|value| non_negative_i32(&value["height"])).unwrap_or_default(),
        "thumbnailUrl": thumb_url,
        "originalUrl": orig_url
    }))
}

fn first_comment_image<'a>(info: &'a Value, keys: &[&str]) -> Option<&'a Value> {
    for key in keys {
        let candidate = &info[*key];
        if candidate.is_object() && !string(&candidate["url"]).trim().is_empty() {
            return Some(candidate);
        }
    }
    if !string(&info["url"]).trim().is_empty() {
        Some(info)
    } else {
        None
    }
}

fn proxy_comment_image(raw_url: &str) -> String {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let normalized = if trimmed.starts_with("//") {
        format!("https:{trimmed}")
    } else {
        trimmed.to_owned()
    };
    let Ok(parsed) = reqwest::Url::parse(&normalized) else {
        return String::new();
    };
    if !matches!(parsed.scheme(), "http" | "https")
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || !parsed
            .host_str()
            .is_some_and(|host| host.to_ascii_lowercase().ends_with(".sinaimg.cn"))
    {
        return String::new();
    }
    format!("/chat/image?url={}", encode(&normalized))
}

fn non_blank_id(node: &Value, primary: &str, fallback: &str) -> String {
    let value = string(&node[primary]).trim();
    if !value.is_empty() {
        return value.to_owned();
    }
    if let Some(parsed) = integer(&node[fallback]) {
        return parsed.to_string();
    }
    string(&node[fallback]).trim().to_owned()
}

fn non_negative_i32(value: &Value) -> i32 {
    let number = integer(value).unwrap_or_default();
    if number <= 0 {
        0
    } else {
        i32::try_from(number).unwrap_or(i32::MAX)
    }
}

async fn like_success(response: reqwest::Response) -> ApiResult<Value> {
    let status = response.status();
    let contents = weibo::text(response).await?;
    let body: Value = serde_json::from_str(&contents)
        .map_err(|_| upstream_error("微博点赞接口返回无效响应，请稍后重试。"))?;
    if status != StatusCode::OK || to_int(&body["ok"]) <= 0 {
        let code = to_int(&body["error_code"]);
        return Err(upstream_error(if matches!(code, 20062 | 20067) {
            "微博要求安全验证，请前往微博网页版完成验证后重试。"
        } else {
            "微博点赞接口请求失败，请稍后重试。"
        }));
    }
    Ok(body)
}
