use std::collections::HashMap;
use std::fmt::Write as _;

use rusqlite::{
    Connection, OptionalExtension, Row, params, params_from_iter,
    types::{Type, Value as SqlValue},
};
use serde::Serialize;
use serde_json::{Value, value::RawValue};

use super::{CursorQuery, MessageQuery, string};

const MESSAGE_COLUMNS: &str = "mid, gid, msg_type, msg_type_name, media_type, sender_id, sender_name, sender_avatar, text, fid, video_cover_fid, url_objects, pic_infos, template, template_data, recall_mids, recall_by, created_at, saved_at";
const GROUP_COLUMNS: &str = "g.gid, g.name, g.avatar, g.member_count, g.max_member, g.owner_id, g.admins, g.summary, g.group_type";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GroupView {
    pub(crate) gid: i64,
    pub(crate) name: String,
    pub(crate) avatar: Option<String>,
    pub(crate) member_count: i64,
    pub(crate) max_member: i64,
    pub(crate) owner_id: i64,
    pub(crate) admins: Box<RawValue>,
    pub(crate) summary: Option<String>,
    pub(crate) group_type: i64,
}

impl GroupView {
    fn empty(gid: i64) -> Self {
        Self {
            gid,
            name: String::new(),
            avatar: Some(String::new()),
            member_count: 0,
            max_member: 0,
            owner_id: 0,
            admins: RawValue::from_string("[]".to_owned()).expect("valid empty array JSON"),
            summary: Some(String::new()),
            group_type: 0,
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GroupListItem {
    pub(crate) gid: i64,
    pub(crate) name: String,
    pub(crate) avatar: Option<String>,
    pub(crate) member_count: i64,
    pub(crate) max_member: i64,
    pub(crate) owner_id: i64,
    pub(crate) admins: Box<RawValue>,
    pub(crate) summary: Option<String>,
    pub(crate) group_type: i64,
    pub(crate) auto_capture: bool,
    pub(crate) latest_sender_name: String,
    pub(crate) latest_message: String,
    pub(crate) message_count: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MessageView {
    pub(crate) mid: i64,
    pub(crate) gid: i64,
    pub(crate) msg_type: i64,
    pub(crate) msg_type_name: Option<String>,
    pub(crate) media_type: i64,
    pub(crate) sender_id: i64,
    pub(crate) sender_name: Option<String>,
    pub(crate) sender_avatar: Option<String>,
    pub(crate) text: Option<String>,
    pub(crate) url_objects: Box<RawValue>,
    pub(crate) pic_infos: Box<RawValue>,
    pub(crate) template: Option<String>,
    pub(crate) template_data: Box<RawValue>,
    pub(crate) recall_mids: Box<RawValue>,
    pub(crate) recall_by: Option<String>,
    pub(crate) created_at: i64,
    pub(crate) saved_at: i64,
    pub(crate) preview_url: String,
    pub(crate) original_url: String,
    pub(crate) video_url: String,
    pub(crate) file_url: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MessagePageView {
    pub(crate) group: GroupView,
    pub(crate) items: Vec<MessageView>,
    pub(crate) page: i64,
    pub(crate) size: i64,
    pub(crate) total: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CursorPageView {
    pub(crate) group: GroupView,
    pub(crate) items: Vec<MessageView>,
    pub(crate) size: i64,
    pub(crate) has_more: bool,
    pub(crate) next_before_created_at: Option<i64>,
    pub(crate) next_before_mid: Option<i64>,
    pub(crate) next_after_created_at: Option<i64>,
    pub(crate) next_after_mid: Option<i64>,
}

pub(super) struct BriefMessageRow {
    pub(super) mid: i64,
    pub(super) sender_name: String,
    pub(super) text: String,
    pub(super) created_at: i64,
}

pub(super) fn list_groups(connection: &Connection) -> rusqlite::Result<Vec<GroupListItem>> {
    let mut counts = HashMap::new();
    {
        let mut statement =
            connection.prepare_cached("SELECT gid, COUNT(*) FROM messages GROUP BY gid")?;
        let mut rows = statement.query([])?;
        while let Some(row) = rows.next()? {
            counts.insert(row.get::<_, i64>(0)?, row.get::<_, i64>(1)?);
        }
    }
    let mut statement = connection.prepare_cached(
        "SELECT g.gid, g.name, g.avatar, g.member_count, g.max_member, g.owner_id, g.admins, g.summary, g.group_type,
                (gs.gid IS NOT NULL), m.mid, m.sender_name, m.text, m.msg_type_name
         FROM groups g
         LEFT JOIN groups_sync gs ON gs.gid = g.gid
         LEFT JOIN messages m ON m.mid = g.max_mid
         ORDER BY g.updated_at DESC, g.gid DESC",
    )?;
    statement
        .query_map([], |row| {
            let gid = row.get::<_, i64>(0)?;
            let auto_capture = row_number(row, 9)? != 0;
            let latest_mid = row.get::<_, Option<i64>>(10)?;
            let latest_text = row_string(row, 12)?;
            let latest_message = if latest_mid.is_some() && latest_text.trim().is_empty() {
                format!("[{}]", row_string(row, 13)?)
            } else {
                latest_text
            };
            Ok(GroupListItem {
                gid,
                name: row.get::<_, String>(1)?,
                avatar: row.get::<_, Option<String>>(2)?,
                member_count: row_number(row, 3)?,
                max_member: row_number(row, 4)?,
                owner_id: row_number(row, 5)?,
                admins: raw_json_column(row, 6, "[]")?,
                summary: row.get::<_, Option<String>>(7)?,
                group_type: row_number(row, 8)?,
                auto_capture,
                latest_sender_name: row_string(row, 11)?,
                latest_message,
                message_count: counts.get(&gid).copied().unwrap_or(0),
            })
        })?
        .collect()
}

pub(super) fn set_auto_capture(
    connection: &mut Connection,
    gid: i64,
    enabled: bool,
) -> rusqlite::Result<bool> {
    let exists = connection
        .prepare_cached("SELECT 1 FROM groups WHERE gid = ?1")?
        .query_row([gid], |_| Ok(()))
        .optional()?
        .is_some();
    if !exists {
        return Ok(false);
    }
    if enabled {
        let now = jiff::Timestamp::now().as_millisecond();
        connection
            .prepare_cached("INSERT OR IGNORE INTO groups_sync (gid, created_at) VALUES (?1, ?2)")?
            .execute(params![gid, now])?;
    } else {
        connection
            .prepare_cached("DELETE FROM groups_sync WHERE gid = ?1")?
            .execute([gid])?;
    }
    Ok(true)
}

pub(super) fn enabled_auto_capture_gids(connection: &Connection) -> rusqlite::Result<Vec<i64>> {
    let mut statement = connection.prepare_cached(
        "SELECT g.gid FROM groups g
         INNER JOIN groups_sync gs ON gs.gid = g.gid
         ORDER BY g.updated_at DESC, g.gid DESC",
    )?;
    statement
        .query_map([], |row| row.get::<_, i64>(0))?
        .collect()
}

pub(super) fn is_auto_capture_enabled(connection: &Connection, gid: i64) -> rusqlite::Result<bool> {
    connection
        .prepare_cached("SELECT 1 FROM groups_sync WHERE gid = ?1")?
        .query_row([gid], |_| Ok(()))
        .optional()
        .map(|row| row.is_some())
}

pub(super) fn group_records(connection: &Connection) -> rusqlite::Result<Vec<GroupView>> {
    let mut statement = connection.prepare_cached(&format!(
        "SELECT {GROUP_COLUMNS} FROM groups g ORDER BY g.updated_at DESC, g.gid DESC"
    ))?;
    statement.query_map([], group_record)?.collect()
}

fn group(connection: &Connection, gid: i64) -> rusqlite::Result<GroupView> {
    let mut statement = connection.prepare_cached(&format!(
        "SELECT {GROUP_COLUMNS} FROM groups g WHERE gid = ?1"
    ))?;
    Ok(statement
        .query_row([gid], group_record)
        .optional()?
        .unwrap_or_else(|| GroupView::empty(gid)))
}

fn group_record(row: &Row<'_>) -> rusqlite::Result<GroupView> {
    Ok(GroupView {
        gid: row.get::<_, i64>(0)?,
        name: row.get::<_, String>(1)?,
        avatar: row.get::<_, Option<String>>(2)?,
        member_count: row_number(row, 3)?,
        max_member: row_number(row, 4)?,
        owner_id: row_number(row, 5)?,
        admins: raw_json_column(row, 6, "[]")?,
        summary: row.get::<_, Option<String>>(7)?,
        group_type: row_number(row, 8)?,
    })
}

pub(super) fn query_messages(
    connection: &Connection,
    query: MessageQuery,
    start: Option<i64>,
    end: Option<i64>,
) -> rusqlite::Result<MessagePageView> {
    let sender = query.sender_name.filter(|name| !name.trim().is_empty());
    let keyword = query.keyword.filter(|text| !text.trim().is_empty());
    let offset = (query.page - 1).saturating_mul(query.size);
    let (where_clause, mut args) =
        build_filter(query.gid, start, end, sender.as_deref(), keyword.as_deref());
    let total: i64 = connection
        .prepare_cached(&format!(
            "SELECT COUNT(*) FROM messages WHERE {where_clause}"
        ))?
        .query_row(params_from_iter(&args), |row| row.get(0))?;
    args.push(SqlValue::Integer(query.size));
    args.push(SqlValue::Integer(offset));
    let mut statement = connection.prepare_cached(&format!(
        "SELECT {MESSAGE_COLUMNS} FROM messages WHERE {where_clause} ORDER BY created_at DESC, mid DESC LIMIT ? OFFSET ?"
    ))?;
    let items = statement
        .query_map(params_from_iter(&args), message_view)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(MessagePageView {
        group: group(connection, query.gid)?,
        items,
        page: query.page,
        size: query.size,
        total,
    })
}

pub(super) fn query_messages_brief(
    connection: &Connection,
    query: MessageQuery,
    start: Option<i64>,
    end: Option<i64>,
) -> rusqlite::Result<(i64, Vec<BriefMessageRow>)> {
    let sender = query.sender_name.filter(|name| !name.trim().is_empty());
    let keyword = query.keyword.filter(|text| !text.trim().is_empty());
    let offset = (query.page - 1).saturating_mul(query.size);
    let (where_clause, mut args) =
        build_filter(query.gid, start, end, sender.as_deref(), keyword.as_deref());
    let total: i64 = connection
        .prepare_cached(&format!(
            "SELECT COUNT(*) FROM messages WHERE {where_clause}"
        ))?
        .query_row(params_from_iter(&args), |row| row.get(0))?;
    args.push(SqlValue::Integer(query.size));
    args.push(SqlValue::Integer(offset));
    let mut statement = connection.prepare_cached(&format!(
        "SELECT mid, sender_name, text, created_at FROM messages WHERE {where_clause} ORDER BY created_at DESC, mid DESC LIMIT ? OFFSET ?"
    ))?;
    let rows = statement
        .query_map(params_from_iter(&args), |row| {
            Ok(BriefMessageRow {
                mid: row.get(0)?,
                sender_name: row_string(row, 1)?,
                text: row_string(row, 2)?,
                created_at: row.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok((total, rows))
}

fn build_filter(
    gid: i64,
    start: Option<i64>,
    end: Option<i64>,
    sender: Option<&str>,
    keyword: Option<&str>,
) -> (String, Vec<SqlValue>) {
    let mut clause = String::from("gid = ?");
    let mut args = Vec::with_capacity(7);
    args.push(SqlValue::Integer(gid));
    if let Some(sender) = sender {
        clause.push_str(" AND sender_name = ?");
        args.push(SqlValue::Text(sender.to_owned()));
    }
    if let Some(start) = start {
        clause.push_str(" AND created_at >= ?");
        args.push(SqlValue::Integer(start));
    }
    if let Some(end) = end {
        clause.push_str(" AND created_at <= ?");
        args.push(SqlValue::Integer(end));
    }
    if let Some(keyword) = keyword {
        let escaped = keyword
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        clause.push_str(r" AND text LIKE ? ESCAPE '\'");
        args.push(SqlValue::Text(format!("%{escaped}%")));
    }
    (clause, args)
}

pub(super) fn query_cursor(
    connection: &Connection,
    query: CursorQuery,
) -> rusqlite::Result<CursorPageView> {
    let after = query.after_created_at.zip(query.after_mid);
    let before = query.before_created_at.zip(query.before_mid);
    let mut items = if let Some((time, mid)) = after {
        let mut statement = connection.prepare_cached(&format!(
            "SELECT {MESSAGE_COLUMNS} FROM messages WHERE gid = ?1 AND (created_at, mid) > (?2, ?3) ORDER BY created_at ASC, mid ASC LIMIT ?4"
        ))?;
        statement
            .query_map(params![query.gid, time, mid, query.size + 1], message_view)?
            .collect::<rusqlite::Result<Vec<_>>>()?
    } else if let Some((time, mid)) = before {
        let mut statement = connection.prepare_cached(&format!(
            "SELECT {MESSAGE_COLUMNS} FROM messages WHERE gid = ?1 AND (created_at, mid) < (?2, ?3) ORDER BY created_at DESC, mid DESC LIMIT ?4"
        ))?;
        statement
            .query_map(params![query.gid, time, mid, query.size + 1], message_view)?
            .collect::<rusqlite::Result<Vec<_>>>()?
    } else {
        let mut statement = connection.prepare_cached(&format!(
            "SELECT {MESSAGE_COLUMNS} FROM messages WHERE gid = ?1 ORDER BY created_at DESC, mid DESC LIMIT ?2"
        ))?;
        statement
            .query_map(params![query.gid, query.size + 1], message_view)?
            .collect::<rusqlite::Result<Vec<_>>>()?
    };
    let has_more = items.len() > query.size as usize;
    items.truncate(query.size as usize);
    let next = if has_more { items.last() } else { None };
    let next_time = next.map(|view| view.created_at);
    let next_mid = next.map(|view| view.mid);
    let (next_before, next_after) = if after.is_some() {
        items.reverse();
        ((None, None), (next_time, next_mid))
    } else {
        ((next_time, next_mid), (None, None))
    };
    Ok(CursorPageView {
        group: group(connection, query.gid)?,
        items,
        size: query.size,
        has_more,
        next_before_created_at: next_before.0,
        next_before_mid: next_before.1,
        next_after_created_at: next_after.0,
        next_after_mid: next_after.1,
    })
}

fn message_view(row: &Row<'_>) -> rusqlite::Result<MessageView> {
    let mid = row.get::<_, i64>(0)?;
    let gid = row.get::<_, i64>(1)?;
    let media_type = row_number(row, 4)?;
    let text = row.get::<_, Option<String>>(8)?;
    let fid = row_string(row, 9)?;
    let video_cover = row_string(row, 10)?;
    let pic_infos = raw_json_column(row, 12, "[]")?;
    let mut preview = String::new();
    let mut original = String::new();
    let mut video = String::new();
    let mut file = String::new();
    if media_type == 1 && !fid.trim().is_empty() {
        preview = format!("/chat/media?gid={gid}&mid={mid}&variant=preview");
        original = format!("/chat/media?gid={gid}&mid={mid}&variant=original");
    } else if media_type == 10
        || (media_type == 13 && !text.as_deref().unwrap_or_default().contains("收到红包消息"))
    {
        if !video_cover.trim().is_empty() {
            preview = format!("/chat/media?gid={gid}&mid={mid}&variant=preview");
        }
        video = format!("/chat/media?gid={gid}&mid={mid}&variant=video");
    } else if media_type == 5 && !fid.trim().is_empty() {
        file = format!("/chat/media?gid={gid}&mid={mid}&variant=file");
    } else if media_type == 15 {
        let parsed: Value = serde_json::from_str(pic_infos.get()).unwrap_or(Value::Null);
        let sticker = string(&parsed[0]["original_pic"]);
        preview = if reqwest::Url::parse(&sticker)
            .is_ok_and(|url| matches!(url.scheme(), "http" | "https"))
        {
            encode_image_proxy_url(&sticker)
        } else {
            sticker
        };
        original.clone_from(&preview);
    }
    Ok(MessageView {
        mid,
        gid,
        msg_type: row_number(row, 2)?,
        msg_type_name: row.get::<_, Option<String>>(3)?,
        media_type,
        sender_id: row_number(row, 5)?,
        sender_name: row.get::<_, Option<String>>(6)?,
        sender_avatar: row.get::<_, Option<String>>(7)?,
        text,
        url_objects: raw_json_column(row, 11, "[]")?,
        pic_infos,
        template: row.get::<_, Option<String>>(13)?,
        template_data: raw_json_column(row, 14, "{}")?,
        recall_mids: raw_json_column(row, 15, "[]")?,
        recall_by: row.get::<_, Option<String>>(16)?,
        created_at: row.get::<_, i64>(17)?,
        saved_at: row.get::<_, i64>(18)?,
        preview_url: preview,
        original_url: original,
        video_url: video,
        file_url: file,
    })
}

fn encode_image_proxy_url(target: &str) -> String {
    let mut out = String::with_capacity("/chat/image?url=".len() + target.len() + 16);
    out.push_str("/chat/image?url=");
    for byte in target.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'*') {
            out.push(char::from(byte));
        } else if byte == b' ' {
            out.push('+');
        } else {
            let _ = write!(out, "%{byte:02X}");
        }
    }
    out
}

fn raw_json_column(
    row: &Row<'_>,
    column: usize,
    fallback: &'static str,
) -> rusqlite::Result<Box<RawValue>> {
    let text = row_string(row, column)?;
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Ok(RawValue::from_string(fallback.to_owned()).expect("valid static fallback JSON"));
    }
    if trimmed == "[]" || trimmed == "{}" {
        return Ok(RawValue::from_string(trimmed.to_owned()).expect("valid empty JSON literal"));
    }
    serde_json::from_str::<Box<RawValue>>(trimmed).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(column, Type::Text, Box::new(error))
    })
}

fn row_number(row: &Row<'_>, column: usize) -> rusqlite::Result<i64> {
    Ok(row.get::<_, Option<i64>>(column)?.unwrap_or_default())
}

fn row_string(row: &Row<'_>, column: usize) -> rusqlite::Result<String> {
    Ok(row.get::<_, Option<String>>(column)?.unwrap_or_default())
}

pub(super) fn json_column(
    row: &Row<'_>,
    column: usize,
    fallback: Value,
) -> rusqlite::Result<Value> {
    let text = row_string(row, column)?;
    if text.trim().is_empty() {
        return Ok(fallback);
    }
    serde_json::from_str(&text).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(column, Type::Text, Box::new(error))
    })
}
