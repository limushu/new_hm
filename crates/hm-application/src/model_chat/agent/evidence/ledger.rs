//! Personal annotations reference a persisted tool receipt. Neither quotes,
//! date inferences nor replacement files are accepted from the renderer.
use super::Relation;
use crate::model_chat::{
    agent::{Source, Step},
    attachments::{self, CaseFiles},
    err,
    history::{storage, HistoryStore},
    privacy, resources, sources, ModelChat,
};
use chrono::NaiveDate;
use hm_runtime::platform::{DriverError, DriverResult};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use uuid::Uuid;

mod store;
#[cfg(test)]
mod tests;
mod tool;

pub(in crate::model_chat) use store::initialize;
fn invalid() -> DriverError {
    err("agent_evidence_entry")
}
fn stale() -> DriverError {
    err("agent_evidence_changed")
}
fn uid() -> String {
    Uuid::new_v4().to_string()
}
fn digest(v: &impl Serialize) -> DriverResult<String> {
    Ok(format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(v).map_err(storage)?)
    ))
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(deny_unknown_fields)]
pub struct Key {
    id: String,
    version: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(deny_unknown_fields)]
pub struct Address {
    session: String,
    turn: usize,
    step: usize,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Target {
    at: Address,
    seal: String,
    key: Option<Key>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Review {
    Pending,
    Checked,
    Disputed,
}
impl Review {
    fn title(self) -> &'static str {
        match self {
            Self::Pending => "待核查",
            Self::Checked => "已对照原文",
            Self::Disputed => "有异议",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Annotation {
    issue: String,
    date: Option<String>,
    relation: Relation,
    reason: String,
    gap: String,
    review: Review,
}
fn valid(s: &str, limit: usize) -> bool {
    s.trim() == s && s.chars().count() <= limit && sources::safe_text(s)
}
impl Annotation {
    fn validate(&self) -> DriverResult<()> {
        if self.issue.is_empty()
            || !valid(&self.issue, 96)
            || !valid(&self.reason, 240)
            || !valid(&self.gap, 180)
            || (self.review != Review::Pending && self.reason.is_empty())
        {
            return Err(invalid());
        }
        if let Some(date) = &self.date {
            let parsed = NaiveDate::parse_from_str(date, "%Y-%m-%d").map_err(|_| invalid())?;
            if date.len() != 10 || date.starts_with("0000") || date != &parsed.to_string() {
                return Err(invalid());
            }
        }
        for value in [&self.issue, &self.reason, &self.gap] {
            privacy::check(value)?;
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Change {
    target: Target,
    form: Annotation,
}
#[derive(Debug, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Proof {
    Unchecked,
    Original,
    Library,
    Historical,
    Changed,
}
impl Proof {
    fn confirmed(self) -> bool {
        matches!(self, Self::Original | Self::Library)
    }
    fn title(self) -> &'static str {
        match self {
            Self::Original => "已比对案卷原件",
            Self::Library => "已比对资料库留存副本",
            Self::Historical => "历史摘录，未重新核实",
            Self::Changed => "当前无法匹配原文",
            Self::Unchecked => "尚未重新核实",
        }
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    target: Target,
    form: Annotation,
    source: Source,
    proof: Proof,
    updated: i64,
}
#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Search {
    query: String,
    review: Option<Review>,
    timeline: bool,
    offset: usize,
}
impl Search {
    fn validate(&self) -> DriverResult<()> {
        if !valid(&self.query, 120) || self.offset > 100000 {
            return Err(invalid());
        }
        Ok(())
    }
}
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    List { search: Search },
    Prepare { at: Address },
    Save { items: Vec<Change> },
    Check { keys: Vec<Key> },
    Remove { key: Key },
    Excerpt { keys: Vec<Key> },
}
#[derive(Default, Serialize)]
pub struct Panel {
    rows: Vec<Entry>,
    more: bool,
    excerpt: Option<String>,
}

struct Access<'a, F> {
    history: &'a HistoryStore,
    owner: &'a str,
    case: &'a str,
    files: &'a F,
}
impl<F: CaseFiles> Access<'_, F> {
    fn proof(&self, source: &Source) -> Proof {
        if source.version.len() != 64 {
            return Proof::Historical;
        }
        match source.origin.as_deref() {
            None => {
                if attachments::locate(self.files, self.case, source).is_ok() {
                    Proof::Original
                } else {
                    Proof::Changed
                }
            }
            Some("resource.read") => {
                if resources::locate(self.history, self.owner, self.case, source).is_ok() {
                    Proof::Library
                } else {
                    Proof::Changed
                }
            }
            Some(_) => Proof::Historical,
        }
    }
}
impl Entry {
    fn excerpt(&self) -> DriverResult<String> {
        if !self.proof.confirmed() {
            return Err(err("agent_evidence_unverified"));
        }
        let s = &self.source;
        let a = &self.form;
        let direction = match a.relation {
            Relation::Supports => "支持",
            Relation::Conflicts => "相反",
            Relation::Unclear => "待定",
        };
        let page = s
            .page
            .map_or(String::new(), |n| format!("PDF 第 {n} 页 · "));
        let date = a.date.as_deref().unwrap_or("日期待核");
        let mut body=format!("{date} · {}\n《{}》 · {page}第 {} 字起 · {} · SHA-256 前 12 位 {}\n原文「{}」\n人工标注（{direction} · {}）{}",
            a.issue,s.name,s.offset+1,self.proof.title(),&s.version[..12],s.quote,a.review.title(),a.reason);
        if !a.gap.is_empty() {
            body.push_str(&format!("\n待补　{}", a.gap));
        }
        privacy::check(&body)?;
        Ok(body)
    }
}
