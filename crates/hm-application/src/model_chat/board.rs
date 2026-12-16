//! A local board is a scheduler, not a second conversation store. Each step
//! points to one ordinary request. Only its exact receipt can unlock a successor.
use super::{
    err,
    history::{storage, HistoryStore},
    privacy,
    task_runtime::{Progress, Receipts, RequestScope},
    ModelChat, Scope,
};
use hm_runtime::platform::{DriverError, DriverResult};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

mod aside;
mod control;
pub mod links;
mod tools;
pub(super) use tools::register;
mod runner;
mod store;
pub(super) use runner::Live;

pub(super) fn initialize(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS work_plans(
        id TEXT PRIMARY KEY,owner TEXT NOT NULL,case_id TEXT NOT NULL,
        version TEXT NOT NULL,updated INTEGER NOT NULL,plan TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS work_plans_case ON work_plans(owner,case_id,updated);
        CREATE TABLE IF NOT EXISTS work_runs(
        id TEXT PRIMARY KEY,owner TEXT NOT NULL,parent TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        updated INTEGER NOT NULL,body TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS work_runs_parent ON work_runs(owner,parent,updated);")
}
fn stale() -> DriverError {
    err("agent_board_changed")
}
fn invalid() -> DriverError {
    err("agent_board_invalid")
}
fn key() -> String {
    Uuid::new_v4().to_string()
}
fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}
fn validate(text: &str, limit: usize) -> DriverResult<()> {
    privacy::check(text)?;
    if text.trim().is_empty() || text.contains('\0') || text.chars().count() > limit {
        return Err(invalid());
    }
    Ok(())
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Member {
    name: String,
    role: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Step {
    task: String,
    member: usize,
    after: Vec<usize>,
    hold: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Plan {
    name: String,
    members: Vec<Member>,
    steps: Vec<Step>,
}
impl Plan {
    fn validate(&self, launch: bool) -> DriverResult<()> {
        validate(&self.name, 60)?;
        if !(1..=8).contains(&self.members.len())
            || self.steps.len() > 12
            || (launch && self.steps.is_empty())
        {
            return Err(invalid());
        }
        let mut names = HashSet::new();
        for m in &self.members {
            validate(&m.name, 32)?;
            validate(&m.role, 600)?;
            if !names.insert(m.name.trim().to_lowercase()) {
                return Err(invalid());
            }
        }
        // Author steps in topological order. Multiple parents and fan-out are allowed.
        for (i, step) in self.steps.iter().enumerate() {
            validate(&step.task, 1600)?;
            let mut predecessors = HashSet::new();
            if step.member >= self.members.len()
                || step
                    .after
                    .iter()
                    .any(|p| *p >= i || !predecessors.insert(*p))
            {
                return Err(invalid());
            }
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
enum Phase {
    Queued,
    Held,
    Running,
    Stopping,
    Waiting,
    Receiving,
    Complete,
    Truncated,
    Stopped,
    Failed,
    Interrupted,
}
impl Phase {
    fn pending(self) -> bool {
        matches!(self, Self::Queued | Self::Held)
    }
    fn executing(self) -> bool {
        matches!(self, Self::Running | Self::Stopping)
    }
}
#[derive(Serialize, Deserialize)]
struct Item {
    request: String,
    session: Option<String>,
    phase: Phase,
    notes: Vec<String>,
    error: Option<String>,
    started: Option<i64>,
    ended: Option<i64>,
}
impl Item {
    fn new(s: &Step) -> Self {
        Self {
            request: key(),
            session: None,
            phase: if s.hold { Phase::Held } else { Phase::Queued },
            notes: vec![],
            error: None,
            started: None,
            ended: None,
        }
    }
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Version {
    id: String,
    version: String,
}
#[derive(Serialize)]
struct Saved {
    base: Version,
    plan: Plan,
}
#[derive(Serialize, Deserialize)]
pub(super) struct Run {
    base: Version,
    source: String,
    plan: Plan,
    model: Option<String>,
    provider: String,
    connection: String,
    checkpoint: String,
    digest: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    aside: Option<aside::Aside>,
    started: i64,
    items: Vec<Item>,
    paused: bool,
}
impl Run {
    fn touch(&mut self) {
        self.base.version = key()
    }
    fn ready(&self, i: usize) -> bool {
        self.items[i].phase == Phase::Queued
            && self.plan.steps[i]
                .after
                .iter()
                .all(|&a| self.items[a].phase == Phase::Complete)
    }
    fn is_open(&self) -> bool {
        self.items.iter().any(|v| {
            v.phase.pending()
                || v.phase.executing()
                || matches!(v.phase, Phase::Waiting | Phase::Receiving)
        })
    }
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    token: String,
    request: String,
    digest: String,
}
#[derive(Serialize)]
struct Preview {
    selection: Selection,
    body: String,
    count: usize,
    earlier: usize,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Panel {
    saved: Vec<Saved>,
    runs: Vec<Run>,
    preview: Option<Preview>,
    model: Option<String>,
    supported: bool,
    more: bool,
    origin: Option<String>,
    summaries: HashMap<String, String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    answer: Option<aside::Answer>,
}
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Status {
        before: Option<i64>,
    },
    Preview {
        request: String,
    },
    PreviewAside {
        request: String,
    },
    AskAside {
        question: String,
        include: bool,
        selection: Selection,
        model: String,
    },
    ReadAside {
        base: Version,
    },
    Save {
        base: Option<Version>,
        plan: Plan,
    },
    Remove {
        base: Version,
    },
    Start {
        plan: Plan,
        selection: Selection,
        model: Option<String>,
    },
    Update {
        base: Version,
        change: Change,
    },
}
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Change {
    Pause,
    Resume,
    StopAll,
    Stop { index: usize },
    Release { index: usize },
    Hold { index: usize },
    Assign { index: usize, member: usize },
    Message { index: usize, body: String },
}

/// Holds identity and scope only. The host never receives a worker prompt.
#[derive(Clone)]
pub struct Work {
    owner: String,
    scope: Scope,
    parent: String,
    id: String,
}
impl Work {
    fn matched(&self, run: &Run) -> bool {
        run.base.id == self.id
            && self.scope.connection == run.connection
            && self.scope.provider == run.provider
    }
}
