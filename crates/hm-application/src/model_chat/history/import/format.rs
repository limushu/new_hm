//! Read only finished user/assistant text pairs from the active branch.
//! No attachments, provider flags, embedded commands or thinking fragments
//! cross the boundary. ZIP entry names are never used as filesystem paths.
use super::{err, DriverResult, Import, Origin, Pair};
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashSet},
    io::{Cursor, Read},
};
use zip::ZipArchive;

const INDEX: u64 = 1024 * 1024;
const BODY: u64 = 4 * 1024 * 1024;
const TOTAL: u64 = 16 * 1024 * 1024;
const MAX_SESSIONS: usize = 100;
fn bad() -> hm_runtime::platform::DriverError {
    err("chat_import_invalid")
}
fn large() -> hm_runtime::platform::DriverError {
    err("chat_import_body")
}

pub(super) struct Parsed {
    pub sessions: Vec<Import>,
    pub skipped: usize,
    pub expanded: u64,
}
fn entry(
    archive: &mut ZipArchive<Cursor<&[u8]>>,
    file: &str,
    cap: u64,
    total: &mut u64,
) -> DriverResult<Value> {
    let part = archive.by_name(file).map_err(|_| bad())?;
    if part.size() > cap || part.size().saturating_add(*total) > TOTAL {
        return Err(large());
    }
    let mut bytes = Vec::new();
    part.take(cap + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| bad())?;
    *total += bytes.len() as u64;
    if bytes.len() as u64 > cap || *total > TOTAL {
        return Err(large());
    }
    serde_json::from_slice(&bytes).map_err(|_| bad())
}

pub(super) fn parse(name: &str, bytes: &[u8]) -> DriverResult<Parsed> {
    let mut parsed = Parsed {
        sessions: vec![],
        skipped: 0,
        expanded: 0,
    };
    if name.to_ascii_lowercase().ends_with(".zip") {
        let mut archive = ZipArchive::new(Cursor::new(bytes)).map_err(|_| bad())?;
        if archive.len() > 12000 {
            return Err(large());
        }
        let mut known = HashSet::new();
        for n in 0..archive.len() {
            let part = archive.by_index_raw(n).map_err(|_| bad())?;
            let path = part.name();
            if path.contains(['\\', ':', '\0'])
                || part.enclosed_name().is_none()
                || path.split('/').any(|s| matches!(s, "." | ".."))
                || !known.insert(path.to_string())
            {
                return Err(bad());
            }
        }
        let manifest = entry(&mut archive, "manifest.json", INDEX, &mut parsed.expanded)?;
        if manifest["export_format_version"].as_u64() != Some(3) {
            return Err(err("chat_import_version"));
        }
        let index = entry(
            &mut archive,
            "chat_session_index.json",
            INDEX,
            &mut parsed.expanded,
        )?;
        let mut sessions = index.as_array().ok_or_else(bad)?.iter().collect::<Vec<_>>();
        sessions
            .sort_by_key(|row| std::cmp::Reverse(row["updated_at"].as_str().unwrap_or_default()));
        parsed.skipped = sessions.len().saturating_sub(MAX_SESSIONS);
        for row in sessions.into_iter().take(MAX_SESSIONS) {
            let id = row["id"]
                .as_str()
                .filter(|id| {
                    !id.is_empty()
                        && id.len() <= 128
                        && id
                            .bytes()
                            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
                })
                .ok_or_else(bad)?;
            let raw = match entry(
                &mut archive,
                &format!("chat_sessions/{id}.json"),
                BODY,
                &mut parsed.expanded,
            ) {
                Ok(v) if v["id"] == id => v,
                Err(e) if e.code == "chat_import_body" => return Err(e),
                _ => {
                    parsed.skipped += 1;
                    continue;
                }
            };
            parsed.add(&raw, true)?;
        }
    } else if name.to_ascii_lowercase().ends_with(".json") {
        if bytes.len() as u64 > TOTAL {
            return Err(large());
        }
        parsed.expanded = bytes.len() as u64;
        let data: Value =
            serde_json::from_slice(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes))
                .map_err(|_| bad())?;
        let sessions = data
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_else(|| std::slice::from_ref(&data));
        parsed.skipped = sessions.len().saturating_sub(MAX_SESSIONS);
        for row in sessions.iter().take(MAX_SESSIONS) {
            let tree = row.get("current_message_id").is_some()
                || row["messages"][0].get("fragments").is_some();
            parsed.add(row, tree)?;
        }
    } else {
        return Err(bad());
    }
    if parsed.sessions.is_empty() {
        return Err(bad());
    }
    Ok(parsed)
}
impl Parsed {
    fn add(&mut self, raw: &Value, tree: bool) -> DriverResult<()> {
        match conversation(raw, tree) {
            Ok(data) => self.sessions.push(data),
            Err(e) if e.code == "chat_import_body" => return Err(e),
            Err(_) => self.skipped += 1,
        }
        Ok(())
    }
}

fn branch<'a>(raw: &Value, all: &'a [Value]) -> DriverResult<Vec<&'a Value>> {
    let mut by_id = BTreeMap::new();
    for m in all {
        if by_id.insert(m["id"].as_u64().ok_or_else(bad)?, m).is_some() {
            return Err(bad());
        }
    }
    let mut current = if raw["current_message_id"].is_null() {
        by_id.last_key_value().map(|(id, _)| *id)
    } else {
        Some(raw["current_message_id"].as_u64().ok_or_else(bad)?)
    };
    let mut path = Vec::new();
    while let Some(id) = current {
        let item = by_id.remove(&id).ok_or_else(bad)?;
        current = if item["parent_id"].is_null() {
            None
        } else {
            Some(item["parent_id"].as_u64().ok_or_else(bad)?)
        };
        path.push(item);
    }
    path.reverse();
    Ok(path)
}
fn stamp(s: &Value) -> Option<String> {
    let text = s.as_str()?.trim();
    (!text.is_empty()
        && text.len() <= 40
        && text
            .chars()
            .all(|c| c.is_ascii_digit() || " T:+-.Z".contains(c)))
    .then(|| text.into())
}
fn conversation(raw: &Value, tree: bool) -> DriverResult<Import> {
    let all = raw["messages"].as_array().ok_or_else(bad)?;
    if all.len() > 4096 {
        return Err(large());
    }
    let path = if tree {
        branch(raw, all)?
    } else {
        all.iter().collect()
    };
    let mut omitted = all.len() - path.len();
    let mut pairs = vec![];
    let mut pending = None;
    for node in path {
        let user = match node["role"].as_str() {
            Some("user" | "USER") => true,
            Some("assistant" | "ASSISTANT") => false,
            _ => {
                omitted += 1;
                continue;
            }
        };
        if (tree && node["status"] != "FINISHED")
            || (!tree
                && node.get("status").is_some()
                && !matches!(
                    node["status"].as_str(),
                    Some("complete" | "finished" | "FINISHED")
                ))
        {
            omitted += 1;
            pending = None;
            continue;
        }
        let text = if tree {
            let required = if user { "REQUEST" } else { "RESPONSE" };
            let fragments = node["fragments"].as_array().ok_or_else(bad)?;
            fragments
                .iter()
                .filter_map(|entry| {
                    let part = entry["content"]
                        .as_str()
                        .filter(|_| entry["type"] == required);
                    if part.is_none() {
                        omitted += 1
                    }
                    part
                })
                .collect::<Vec<_>>()
                .join("\n")
        } else {
            node["content"].as_str().unwrap_or_default().to_string()
        };
        if text.len() > 512 * 1024 {
            return Err(large());
        }
        if text.trim().is_empty() || text.contains('\0') {
            omitted += 1;
            pending = None;
            continue;
        }
        let text = crate::model_chat::privacy::display(text);
        if user {
            if pending.replace(text).is_some() {
                omitted += 1;
            }
        } else if let Some(question) = pending.take() {
            pairs.push(Pair {
                question,
                answer: text,
                at: stamp(&node["inserted_at"]).or_else(|| stamp(&node["timestamp"])),
            })
        } else {
            omitted += 1;
        }
    }
    if pending.is_some() {
        omitted += 1
    }
    if pairs.is_empty() {
        return Err(bad());
    }
    let title = crate::model_chat::privacy::display(
        raw["title"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&pairs[0].question)
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(100)
            .filter(|c| !c.is_control())
            .collect::<String>(),
    );
    Ok(Import {
        title,
        origin: if tree {
            Origin::Deepseek
        } else {
            Origin::Messages
        },
        omitted,
        pairs,
    })
}
