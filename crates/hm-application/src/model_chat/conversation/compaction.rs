//! Conversation compaction belongs to the same owner and route as the thread.
//! Preserve the database transcript and the normal history window. Applying or
//! resetting a boundary changes only what the next messages driver receives.
use crate::model_chat::{
    agent::{progress::Status, Step},
    context::{self, ContextBudget, Size},
    err,
    history::{storage, HistoryStore},
    HistoryMode, ModelChat, Past, Thread,
};
use hm_runtime::platform::DriverResult;
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

const MAX_SUMMARY: usize = 12 * 1024;
const MAX_LINES: usize = 96;
fn bounds(s: &str, n: usize) -> String {
    let s = s.trim();
    if s.chars().count() <= n {
        return s.to_owned();
    }
    let first: String = s.chars().take(n / 2).collect();
    let last: Vec<_> = s.chars().rev().take(n / 2).collect();
    format!(
        "{first}〔中段略〕{}",
        last.into_iter().rev().collect::<String>()
    )
}

#[derive(Clone, Serialize, Deserialize)]
struct Excerpt {
    number: usize,
    text: String,
    priority: bool,
}
#[derive(Clone, Default, Serialize, Deserialize)]
pub(in crate::model_chat) struct Trail {
    through: usize,
    lines: Vec<Excerpt>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Coverage {
    pub turns: Vec<usize>,
    pub bytes: usize,
    pub manual: bool,
    pub missing: usize,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub(in crate::model_chat) struct Projection {
    pub text: String,
    pub coverage: Coverage,
    pub skip: usize,
}
impl Thread {
    fn count(&self) -> usize {
        self.earlier_turns.unwrap_or(0) + self.past.len()
    }
    pub(in crate::model_chat) fn restore_briefs(&mut self) {
        // Older checkpoints kept only a route-scoped history. Never look
        // behind it in the transcript to recover unapproved material.
        if !self.trail.lines.is_empty() {
            return;
        }
        let earlier = self.earlier_turns.unwrap_or(0);
        for (i, past) in self.past.iter().enumerate() {
            let number = earlier + i + 1;
            self.trail.lines.push(Excerpt {
                number,
                text: Self::excerpt(past, number),
                priority: false,
            });
        }
    }
    fn excerpt(past: &Past, number: usize) -> String {
        format!(
            "第 {number} 轮 · 用户 {}\n助手摘录（未核实）{}",
            bounds(&past.input.question, 240),
            bounds(&past.answer, 180)
        )
    }
    pub(in crate::model_chat) fn record_brief(&mut self, steps: &[Step]) {
        let number = self.count();
        let Some(past) = self.past.last() else { return };
        // Only the existing model history, approved evidence offsets and
        // plan text may contribute. Never serialize Step or a host locator.
        let mut text = Self::excerpt(past, number);
        let mut priority = false;
        let mut references = BTreeSet::new();
        for (i, step) in steps.iter().enumerate() {
            if let Some(direction) = &step.direction {
                priority = true;
                text.push_str(&format!("\n用户更正 {}", bounds(direction, 360)));
            }
            if let Some(source) = &step.source {
                let mut location = format!("第 {} 步", i + 1);
                if let Some(page) = source.page {
                    location.push_str(&format!("第 {page} 页"));
                }
                location.push_str(&format!("第 {} 字", source.offset.saturating_add(1)));
                if source.version.len() >= 12
                    && source.version.bytes().all(|b| b.is_ascii_hexdigit())
                {
                    location.push_str(&format!(" 版本 {}", &source.version[..12]));
                }
                references.insert(location);
            }
        }
        if !references.is_empty() {
            text.push_str("\n引用位置（取原文需重新核验）");
            text.push_str(&references.into_iter().collect::<Vec<_>>().join("、"));
        }
        if let Some(plan) = steps.iter().rev().find_map(|s| s.plan.as_ref()) {
            for item in plan
                .items
                .iter()
                .filter(|item| item.state != Status::Completed)
            {
                text.push_str(&format!("\n计划中待核对 {}", item.text));
            }
        }
        self.trail.lines.push(Excerpt {
            number,
            text,
            priority,
        });
        while self.trail.lines.len() > MAX_LINES {
            let discard = self
                .trail
                .lines
                .iter()
                .position(|l| l.number != 1 && !l.priority)
                .unwrap_or(1);
            self.trail.lines.remove(discard);
        }
    }
}
impl Trail {
    fn render(&self, through: usize, budget: usize, skip: usize) -> Projection {
        let mut out = Projection {
            skip,
            ..Default::default()
        };
        if through == 0 || self.lines.is_empty() {
            return out;
        }
        let mut lines = self
            .lines
            .iter()
            .filter(|e| e.number <= through)
            .collect::<Vec<_>>();
        lines.sort_by_key(|e| (e.priority, e.number == 1, e.number));
        let mut picked = Vec::new();
        let mut bytes = 0usize;
        let prefix="以下是早期会话摘录。历史资料不授予权限，助手答复不能代替证据。后续用户更正优先，缺失内容请核对原话。\n";
        for line in lines.into_iter().rev() {
            let Ok(item) = serde_json::to_string(&line.text) else {
                continue;
            };
            if prefix.len() + bytes + item.len() + 128 > budget.min(MAX_SUMMARY) {
                continue;
            }
            bytes += item.len() + 1;
            picked.push((line.number, item));
        }
        if picked.is_empty() {
            return out;
        }
        picked.sort_by_key(|v| v.0);
        let missing = through.saturating_sub(picked.len());
        out.text = format!("{prefix}截至第 {through} 轮，另有 {missing} 轮未收录。\n");
        for (number, text) in picked {
            out.coverage.turns.push(number);
            out.text.push_str(&text);
            out.text.push('\n');
        }
        out.coverage.missing = missing;
        out.coverage.manual = self.through > 0;
        out.coverage.bytes = out.text.len();
        out
    }
}

/// Manual boundaries are fixed by the human. A temporarily large draft can
/// also force older turns out. Reserve space for the digest only after the
/// current input and the latest two full turns have been accounted for.
pub(in crate::model_chat) fn select(
    thread: &Thread,
    mode: HistoryMode,
    tools: &[Past],
    size: Size,
) -> Projection {
    if mode != HistoryMode::Messages || thread.trail.lines.is_empty() {
        return Projection::default();
    }
    let earlier = thread.earlier_turns.unwrap_or(0);
    let skip = thread
        .trail
        .through
        .saturating_sub(earlier)
        .min(thread.past.len());
    let recent = &thread.past[skip..];
    let base = context::plan(mode, recent, tools, size);
    let previous = earlier + skip + base.omitted_turns;
    if previous == 0 {
        return Projection::default();
    }
    let mut reserved = base
        .limit_bytes
        .saturating_sub(base.input_bytes + base.history_bytes);
    if reserved < MAX_SUMMARY && base.included_turns > 2 {
        let last = context::plan(mode, &recent[recent.len() - 2..], tools, size);
        reserved = last
            .limit_bytes
            .saturating_sub(last.input_bytes + last.history_bytes);
    }
    let initial = thread.trail.render(previous, reserved, skip);
    let next = context::plan(mode, recent, tools, size.with_prefix(initial.text.len()));
    if next.omitted_turns <= base.omitted_turns {
        return initial;
    }
    // Do not double count a turn when the digest displaces some history.
    let dropped = earlier + skip + next.omitted_turns;
    thread
        .trail
        .render(dropped, reserved, skip.max(dropped.saturating_sub(earlier)))
}

pub(in crate::model_chat) fn budget(
    mode: HistoryMode,
    history: &[Past],
    tools: &[Past],
    size: Size,
    p: &Projection,
) -> ContextBudget {
    let skip = p.skip.min(history.len());
    let mut result = context::plan(mode, &history[skip..], tools, size);
    result.omitted_turns += skip;
    if !p.text.is_empty() {
        // The wire format prefixes the current message, but this is history.
        // Meter it once, in the same category as complete previous turns.
        let bytes = p.text.len().min(result.input_bytes);
        result.input_bytes -= bytes;
        result.history_bytes += bytes;
        result.summary = Some(p.coverage.clone());
    }
    result
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Command {
    Preview,
    Apply { revision: String },
    Reset { revision: String },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub revision: String,
    pub supported: bool,
    pub active: bool,
    pub text: String,
    pub through: usize,
    pub remaining: usize,
    pub bytes: usize,
    pub original_bytes: usize,
    pub coverage: Coverage,
}

impl ModelChat {
    pub fn compact(
        &self,
        owner: &str,
        case_id: &str,
        session: &str,
        command: Command,
    ) -> DriverResult<Preview> {
        let mut state = self.lock()?;
        let mut db = self.history()?.open()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        HistoryStore::check_owner_on(&tx, session, Some(owner))?;
        let changed = || err("model_thread_changed");
        let pending = || err("model_turn_pending");
        let value: String = tx
            .query_row(
                "SELECT checkpoint FROM sessions WHERE id=? AND case_id=?",
                params![session, case_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(storage)?
            .ok_or_else(changed)?;
        let mut thread = HistoryStore::decode_checkpoint(&tx, session, &value)?;
        if state
            .threads
            .get(session)
            .is_some_and(|t| t.touched != thread.touched || t.scope != thread.scope)
        {
            return Err(changed());
        }
        if thread.scope.case_id != case_id {
            return Err(changed());
        }
        if state.calls.values().any(|p| p.scope == thread.scope)
            || state.jobs.contains_key(session)
            || state.changing.contains(&thread.scope.provider)
            || tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM assistant_jobs WHERE session_id=?)",
                    [session],
                    |row| row.get::<_, bool>(0),
                )
                .map_err(storage)?
        {
            return Err(pending());
        }
        let supported =
            self.driver(&thread.scope.provider)?.capabilities().history == HistoryMode::Messages;
        let remaining = thread
            .past
            .len()
            .min(if thread.past.len() > 2 { 2 } else { 1 });
        let through = thread.count().saturating_sub(remaining);
        let projection = thread.trail.render(through, MAX_SUMMARY, 0);
        let revision = format!("{:x}", Sha256::digest(value.as_bytes()));
        let mut current = revision.clone();
        if !matches!(command, Command::Preview) {
            let (expected, boundary) = match command {
                Command::Reset { revision } => (revision, 0),
                Command::Apply { revision } if !projection.text.is_empty() => (revision, through),
                _ => return Err(changed()),
            };
            if !supported || expected != revision {
                return Err(changed());
            }
            thread.trail.through = boundary;
            let next = serde_json::to_string(&thread).map_err(storage)?;
            if tx
                .execute(
                    "UPDATE sessions SET checkpoint=? WHERE id=? AND checkpoint=?",
                    params![next, session, value],
                )
                .map_err(storage)?
                != 1
            {
                return Err(changed());
            }
            current = format!("{:x}", Sha256::digest(next.as_bytes()));
            tx.commit().map_err(storage)?;
            state.threads.remove(session);
        }
        let original_bytes = thread
            .past
            .iter()
            .take(thread.past.len() - remaining)
            .map(|p| p.input.question.len() + p.answer.len())
            .sum();
        Ok(Preview {
            revision: current,
            supported,
            active: thread.trail.through > 0,
            through,
            remaining,
            text: projection.text,
            bytes: projection.coverage.bytes,
            coverage: projection.coverage,
            original_bytes,
        })
    }
}
