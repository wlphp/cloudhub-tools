use super::open_db;
use crate::core::crypto::{decrypt_secret, encrypt_secret};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

const PAGE_SIZE: usize = 9;
pub const DEFAULT_SESSION_ID: &str = "default";

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub name: String,
    pub text: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Turn {
    pub user: String,
    pub reply: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachment: Option<Attachment>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub artifacts: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_summary: Option<String>,
}

#[derive(Serialize)]
pub struct Record {
    id: i64,
    #[serde(flatten)]
    turn: Turn,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    turns: Vec<Record>,
    has_older: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub id: String,
    pub title: String,
    pub workspace_path: String,
    pub updated_at: i64,
}

pub fn normalize_session_id(raw: Option<&str>) -> String {
    match raw.map(str::trim).filter(|s| !s.is_empty()) {
        Some(id) if id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')) => {
            id.to_string()
        }
        _ => DEFAULT_SESSION_ID.to_string(),
    }
}

fn connection() -> Result<Connection, String> {
    let db = open_db()?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS pet_chat_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            profile_id TEXT NOT NULL,
            revision INTEGER NOT NULL,
            ciphertext TEXT NOT NULL,
            session_id TEXT NOT NULL DEFAULT 'default'
        );
        CREATE TABLE IF NOT EXISTS pet_chat_sessions (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            workspace_path TEXT NOT NULL DEFAULT '',
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pet_chat_history_profile ON pet_chat_history(profile_id, revision, id);",
    )
    .map_err(|_| "无法初始化本地聊天记录")?;
    // 兼容旧数据库：若缺少 session_id 列则平滑迁移
    let has_session_col: bool = db
        .prepare("PRAGMA table_info(pet_chat_history)")
        .and_then(|mut stmt| {
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                if row.get::<_, String>(1).ok().as_deref() == Some("session_id") {
                    return Ok(true);
                }
            }
            Ok(false)
        })
        .unwrap_or(false);
    if !has_session_col {
        let _ = db.execute(
            "ALTER TABLE pet_chat_history ADD COLUMN session_id TEXT NOT NULL DEFAULT 'default'",
            [],
        );
    }
    let _ = db.execute(
        "CREATE INDEX IF NOT EXISTS idx_pet_chat_history_session ON pet_chat_history(session_id, id)",
        [],
    );
    Ok(db)
}

fn decode(ciphertext: &str) -> Result<Turn, String> {
    let json = zeroize::Zeroizing::new(
        decrypt_secret(ciphertext).map_err(|_| "无法解密本地聊天记录")?,
    );
    serde_json::from_str(&json).map_err(|_| "本地聊天记录格式无效".into())
}

pub(super) fn list_sessions() -> Result<Vec<SessionInfo>, String> {
    let db = connection()?;
    let now = chrono::Utc::now().timestamp_millis();
    // 确保默认会话记录存在
    let _ = db.execute(
        "INSERT OR IGNORE INTO pet_chat_sessions(id, title, workspace_path, updated_at) VALUES (?1, ?2, '', ?3)",
        params![DEFAULT_SESSION_ID, "默认对话", now],
    );
    let mut query = db
        .prepare("SELECT id, title, workspace_path, updated_at FROM pet_chat_sessions ORDER BY updated_at DESC LIMIT 30")
        .map_err(|_| "无法读取会话列表")?;
    let rows = query
        .query_map([], |row| {
            Ok(SessionInfo {
                id: row.get(0)?,
                title: row.get(1)?,
                workspace_path: row.get(2)?,
                updated_at: row.get(3)?,
            })
        })
        .map_err(|_| "无法读取会话列表")?;
    rows.map(|r| r.map_err(|_| "读取会话项失败".to_string())).collect()
}

pub(super) fn create_session(title: Option<&str>, workspace_path: Option<&str>) -> Result<SessionInfo, String> {
    let db = connection()?;
    let id = uuid::Uuid::new_v4().to_string();
    let title = title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(40).collect::<String>())
        .unwrap_or_else(|| "新对话".into());
    let ws = workspace_path.map(str::trim).unwrap_or("").chars().take(2048).collect::<String>();
    let now = chrono::Utc::now().timestamp_millis();
    db.execute(
        "INSERT INTO pet_chat_sessions(id, title, workspace_path, updated_at) VALUES (?1, ?2, ?3, ?4)",
        params![id, title, ws, now],
    )
    .map_err(|_| "无法创建新会话")?;
    Ok(SessionInfo {
        id,
        title,
        workspace_path: ws,
        updated_at: now,
    })
}

pub(super) fn delete_session(session_id: &str) -> Result<(), String> {
    let sid = normalize_session_id(Some(session_id));
    let db = connection()?;
    db.execute("PRAGMA secure_delete=ON;", []).ok();
    db.execute("DELETE FROM pet_chat_history WHERE session_id = ?1", params![sid])
        .map_err(|_| "无法删除会话消息")?;
    if sid != DEFAULT_SESSION_ID {
        db.execute("DELETE FROM pet_chat_sessions WHERE id = ?1", params![sid])
            .map_err(|_| "无法删除会话")?;
    }
    Ok(())
}

pub(super) fn page(session_id: Option<&str>, before: Option<i64>) -> Result<Page, String> {
    let sid = normalize_session_id(session_id);
    let db = connection()?;
    let mut query = db
        .prepare("SELECT id, ciphertext FROM pet_chat_history WHERE session_id = ?1 AND id < ?2 ORDER BY id DESC LIMIT ?3")
        .map_err(|_| "无法读取本地聊天记录")?;
    let mut rows = query
        .query(params![sid, before.unwrap_or(i64::MAX), PAGE_SIZE + 1])
        .map_err(|_| "无法读取本地聊天记录")?;
    let mut turns = Vec::with_capacity(PAGE_SIZE);
    while turns.len() < PAGE_SIZE {
        let Some(row) = rows.next().map_err(|_| "无法读取本地聊天记录")? else {
            break;
        };
        turns.push(Record {
            id: row.get(0).map_err(|_| "无法读取聊天记录编号")?,
            turn: decode(&row.get::<_, String>(1).map_err(|_| "无法读取本地聊天内容")?)?,
        });
    }
    let has_older = rows
        .next()
        .map_err(|_| "无法读取本地聊天记录")?
        .is_some();
    turns.reverse();
    Ok(Page { turns, has_older })
}

pub(super) fn recent(session_id: &str, profile: &str, revision: i64) -> Result<Vec<Turn>, String> {
    let sid = normalize_session_id(Some(session_id));
    let db = connection()?;
    let mut query = db
        .prepare("SELECT ciphertext FROM pet_chat_history WHERE session_id = ?1 AND profile_id = ?2 AND revision = ?3 ORDER BY id DESC LIMIT 12")
        .map_err(|_| "无法读取聊天上下文")?;
    let rows = query
        .query_map(params![sid, profile, revision], |row| row.get::<_, String>(0))
        .map_err(|_| "无法读取聊天上下文")?;
    rows.map(|row| decode(&row.map_err(|_| "无法读取聊天上下文")?))
        .collect()
}

pub(super) fn append(
    session_id: &str,
    profile: &str,
    revision: i64,
    workspace_path: &str,
    turn: Turn,
) -> Result<Record, String> {
    let sid = normalize_session_id(Some(session_id));
    let auto_title: String = turn
        .user
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(24)
        .collect();
    let json = zeroize::Zeroizing::new(serde_json::to_string(&turn).map_err(|_| "无法整理聊天记录")?);
    let ciphertext = encrypt_secret(&json).map_err(|_| "无法加密聊天记录")?;
    let db = connection()?;
    let now = chrono::Utc::now().timestamp_millis();
    db.execute(
        "INSERT OR IGNORE INTO pet_chat_sessions(id, title, workspace_path, updated_at) VALUES (?1, ?2, ?3, ?4)",
        params![
            sid,
            if sid == DEFAULT_SESSION_ID { "默认对话".to_string() } else if auto_title.is_empty() { "新对话".to_string() } else { auto_title.clone() },
            workspace_path,
            now
        ],
    )
    .ok();
    if !auto_title.is_empty() && sid != DEFAULT_SESSION_ID {
        let _ = db.execute(
            "UPDATE pet_chat_sessions SET title = CASE WHEN title IN ('新对话', '') THEN ?1 ELSE title END, workspace_path = ?2, updated_at = ?3 WHERE id = ?4",
            params![auto_title, workspace_path, now, sid],
        );
    } else {
        let _ = db.execute(
            "UPDATE pet_chat_sessions SET workspace_path = ?1, updated_at = ?2 WHERE id = ?3",
            params![workspace_path, now, sid],
        );
    }
    db.execute(
        "INSERT INTO pet_chat_history(profile_id, revision, ciphertext, session_id) VALUES (?1, ?2, ?3, ?4)",
        params![profile, revision, ciphertext, sid],
    )
    .map_err(|_| "无法保存聊天记录")?;
    Ok(Record {
        id: db.last_insert_rowid(),
        turn,
    })
}

pub(super) fn clear(session_id: Option<&str>) -> Result<(), String> {
    let db = connection()?;
    db.execute("PRAGMA secure_delete=ON;", []).ok();
    match session_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(sid) => {
            let sid = normalize_session_id(Some(sid));
            db.execute("DELETE FROM pet_chat_history WHERE session_id = ?1", params![sid])
                .map_err(|_| "无法清空当前会话记录".to_string())?;
        }
        None => {
            db.execute("DELETE FROM pet_chat_history", [])
                .map_err(|_| "无法清空聊天记录".to_string())?;
        }
    }
    Ok(())
}
