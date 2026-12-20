use rusqlite::{
    Connection, OptionalExtension, Row, params, params_from_iter, types::Value as SqlValue,
};
use serde::Serialize;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupQaAgent {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub command_path: String,
    pub proxy: String,
    pub model: String,
    pub effort: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug)]
pub struct GroupQaSessionRow {
    pub id: String,
    pub gid: i64,
    pub title: String,
    pub agent_id: String,
    pub provider: String,
    pub model: String,
    pub effort: String,
    pub external_session_id: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupQaSessionSummary {
    pub id: String,
    pub gid: i64,
    pub title: String,
    pub agent_id: String,
    pub provider: String,
    pub model: String,
    pub effort: String,
    pub created_at: i64,
    pub updated_at: i64,
}

impl From<GroupQaSessionRow> for GroupQaSessionSummary {
    fn from(row: GroupQaSessionRow) -> Self {
        Self {
            id: row.id,
            gid: row.gid,
            title: row.title,
            agent_id: row.agent_id,
            provider: row.provider,
            model: row.model,
            effort: row.effort,
            created_at: row.created_at,
            updated_at: row.updated_at,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupQaTurn {
    pub id: i64,
    pub question: String,
    pub answer: String,
    pub model: String,
    pub effort: String,
    pub status: String,
    pub created_at: i64,
}

pub(super) fn recover_interrupted_turns(connection: &Connection) -> rusqlite::Result<usize> {
    connection.execute(
        "UPDATE group_qa_turns SET status = 'FAILED' WHERE status = 'RUNNING'",
        [],
    )
}

pub(super) fn list_agents(connection: &Connection) -> rusqlite::Result<Vec<GroupQaAgent>> {
    let mut statement = connection.prepare_cached(
        "SELECT id, name, provider, command_path, proxy, model, effort, created_at, updated_at
         FROM group_qa_agents
         ORDER BY updated_at DESC",
    )?;
    statement.query_map([], map_agent)?.collect()
}

pub(super) fn find_agent(
    connection: &Connection,
    id: &str,
) -> rusqlite::Result<Option<GroupQaAgent>> {
    connection
        .prepare_cached(
            "SELECT id, name, provider, command_path, proxy, model, effort, created_at, updated_at
             FROM group_qa_agents
             WHERE id = ?1",
        )?
        .query_row([id], map_agent)
        .optional()
}

pub(super) fn insert_agent(
    connection: &Connection,
    agent: &GroupQaAgent,
) -> rusqlite::Result<usize> {
    connection.execute(
        "INSERT INTO group_qa_agents
         (id, name, provider, command_path, proxy, model, effort, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            agent.id,
            agent.name,
            agent.provider,
            agent.command_path,
            agent.proxy,
            agent.model,
            agent.effort,
            agent.created_at,
            agent.updated_at,
        ],
    )
}

pub(super) fn update_agent(
    connection: &Connection,
    agent: &GroupQaAgent,
) -> rusqlite::Result<usize> {
    connection.execute(
        "UPDATE group_qa_agents
         SET name = ?2, provider = ?3, command_path = ?4, proxy = ?5,
             model = ?6, effort = ?7, updated_at = ?8
         WHERE id = ?1",
        params![
            agent.id,
            agent.name,
            agent.provider,
            agent.command_path,
            agent.proxy,
            agent.model,
            agent.effort,
            agent.updated_at,
        ],
    )
}

pub(super) fn delete_agent(connection: &Connection, id: &str) -> rusqlite::Result<usize> {
    connection.execute("DELETE FROM group_qa_agents WHERE id = ?1", [id])
}

pub(super) fn list_sessions(
    connection: &Connection,
    gid: i64,
    recent: bool,
    cutoff: i64,
    page: i64,
    size: i64,
) -> rusqlite::Result<(Vec<GroupQaSessionSummary>, i64, bool)> {
    let op = if recent { ">=" } else { "<" };
    let total: i64 = connection
        .prepare_cached(&format!(
            "SELECT COUNT(*) FROM group_qa_sessions WHERE gid = ?1 AND updated_at {op} ?2"
        ))?
        .query_row(params![gid, cutoff], |row| row.get(0))?;
    let offset = (page - 1).saturating_mul(size);
    let mut statement = connection.prepare_cached(&format!(
        "SELECT id, gid, title, agent_id, provider, model, effort, external_session_id, created_at, updated_at
         FROM group_qa_sessions
         WHERE gid = ?1 AND updated_at {op} ?2
         ORDER BY updated_at DESC, id DESC
         LIMIT ?3 OFFSET ?4"
    ))?;
    let items = statement
        .query_map(params![gid, cutoff, size, offset], |row| {
            Ok(GroupQaSessionSummary::from(map_session(row)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let has_more = offset.saturating_add(items.len() as i64) < total;
    Ok((items, total, has_more))
}

pub(super) fn find_session(
    connection: &Connection,
    gid: i64,
    id: &str,
) -> rusqlite::Result<Option<GroupQaSessionRow>> {
    connection
        .prepare_cached(
            "SELECT id, gid, title, agent_id, provider, model, effort, external_session_id, created_at, updated_at
             FROM group_qa_sessions
             WHERE id = ?1 AND gid = ?2",
        )?
        .query_row(params![id, gid], map_session)
        .optional()
}

pub(super) fn insert_session(
    connection: &Connection,
    session: &GroupQaSessionRow,
) -> rusqlite::Result<usize> {
    connection.execute(
        "INSERT INTO group_qa_sessions
         (id, gid, title, agent_id, provider, model, effort, external_session_id, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            session.id,
            session.gid,
            session.title,
            session.agent_id,
            session.provider,
            session.model,
            session.effort,
            session.external_session_id,
            session.created_at,
            session.updated_at,
        ],
    )
}

pub(super) fn touch_session(
    connection: &Connection,
    id: &str,
    updated_at: i64,
) -> rusqlite::Result<usize> {
    connection.execute(
        "UPDATE group_qa_sessions SET updated_at = ?2 WHERE id = ?1",
        params![id, updated_at],
    )
}

pub(super) fn update_external_session_and_touch(
    connection: &Connection,
    id: &str,
    external_session_id: &str,
    updated_at: i64,
) -> rusqlite::Result<usize> {
    connection.execute(
        "UPDATE group_qa_sessions SET external_session_id = ?2, updated_at = ?3 WHERE id = ?1",
        params![id, external_session_id, updated_at],
    )
}

pub(super) fn list_turns(
    connection: &Connection,
    session_id: &str,
) -> rusqlite::Result<Vec<GroupQaTurn>> {
    let mut statement = connection.prepare_cached(
        "SELECT id, question, answer, model, effort, status, created_at
         FROM group_qa_turns
         WHERE session_id = ?1
         ORDER BY id ASC",
    )?;
    statement.query_map([session_id], map_turn)?.collect()
}

pub(super) fn insert_turn(
    connection: &Connection,
    session_id: &str,
    question: &str,
    model: &str,
    effort: &str,
    status: &str,
    created_at: i64,
) -> rusqlite::Result<i64> {
    connection.execute(
        "INSERT INTO group_qa_turns
         (session_id, question, answer, model, effort, status, created_at)
         VALUES (?1, ?2, '', ?3, ?4, ?5, ?6)",
        params![session_id, question, model, effort, status, created_at],
    )?;
    Ok(connection.last_insert_rowid())
}

pub(super) fn update_turn_outcome(
    connection: &Connection,
    turn_id: i64,
    answer: &str,
    status: &str,
) -> rusqlite::Result<usize> {
    connection.execute(
        "UPDATE group_qa_turns SET answer = ?2, status = ?3 WHERE id = ?1",
        params![turn_id, answer, status],
    )
}

pub(super) struct BriefMessageQuery {
    pub(super) gid: i64,
    pub(super) start: Option<i64>,
    pub(super) end: Option<i64>,
    pub(super) sender_name: Option<String>,
    pub(super) keyword: Option<String>,
    pub(super) page: i64,
    pub(super) size: i64,
}

pub(super) struct BriefMessageRow {
    pub(super) mid: i64,
    pub(super) sender_name: String,
    pub(super) text: String,
    pub(super) created_at: i64,
}

pub(super) fn query_messages_brief(
    connection: &Connection,
    query: &BriefMessageQuery,
) -> rusqlite::Result<(i64, Vec<BriefMessageRow>)> {
    let mut clause = String::from("gid = ?");
    let mut args = Vec::with_capacity(7);
    args.push(SqlValue::Integer(query.gid));
    if let Some(sender) = query
        .sender_name
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        clause.push_str(" AND sender_name = ?");
        args.push(SqlValue::Text(sender.to_owned()));
    }
    if let Some(start_ms) = query.start {
        clause.push_str(" AND created_at >= ?");
        args.push(SqlValue::Integer(start_ms));
    }
    if let Some(end_ms) = query.end {
        clause.push_str(" AND created_at <= ?");
        args.push(SqlValue::Integer(end_ms));
    }
    if let Some(word) = query
        .keyword
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        let escaped = word
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        clause.push_str(r" AND text LIKE ? ESCAPE '\'");
        args.push(SqlValue::Text(format!("%{escaped}%")));
    }
    let total: i64 = connection
        .prepare_cached(&format!("SELECT COUNT(*) FROM messages WHERE {clause}"))?
        .query_row(params_from_iter(&args), |row| row.get(0))?;
    let offset = (query.page - 1).saturating_mul(query.size);
    args.push(SqlValue::Integer(query.size));
    args.push(SqlValue::Integer(offset));
    let mut statement = connection.prepare_cached(&format!(
        "SELECT mid, sender_name, text, created_at FROM messages WHERE {clause} ORDER BY created_at DESC, mid DESC LIMIT ? OFFSET ?"
    ))?;
    let rows = statement
        .query_map(params_from_iter(&args), |row| {
            Ok(BriefMessageRow {
                mid: row.get(0)?,
                sender_name: row.get::<_, Option<String>>(1)?.unwrap_or_default(),
                text: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
                created_at: row.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok((total, rows))
}

pub(super) fn group_name(connection: &Connection, gid: i64) -> rusqlite::Result<String> {
    let name: Option<String> = connection
        .query_row("SELECT name FROM groups WHERE gid = ?1", [gid], |row| {
            row.get(0)
        })
        .optional()?;
    Ok(name
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| format!("群聊 {gid}")))
}

fn map_agent(row: &Row<'_>) -> rusqlite::Result<GroupQaAgent> {
    Ok(GroupQaAgent {
        id: row.get(0)?,
        name: row.get(1)?,
        provider: row.get(2)?,
        command_path: row.get(3)?,
        proxy: row.get(4)?,
        model: row.get(5)?,
        effort: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
    })
}

fn map_session(row: &Row<'_>) -> rusqlite::Result<GroupQaSessionRow> {
    Ok(GroupQaSessionRow {
        id: row.get(0)?,
        gid: row.get(1)?,
        title: row.get(2)?,
        agent_id: row.get(3)?,
        provider: row.get(4)?,
        model: row.get(5)?,
        effort: row.get(6)?,
        external_session_id: row.get(7)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
    })
}

fn map_turn(row: &Row<'_>) -> rusqlite::Result<GroupQaTurn> {
    Ok(GroupQaTurn {
        id: row.get(0)?,
        question: row.get(1)?,
        answer: row.get(2)?,
        model: row.get(3)?,
        effort: row.get(4)?,
        status: row.get(5)?,
        created_at: row.get(6)?,
    })
}
