//! Session-owned goals and user input. Keep this local even when the provider
//! maintains the conversation. Queue entries have no authority to use tools.
use super::{
    err,
    history::{storage, HistoryStore},
    jobs::Job,
    Input,
};
use hm_runtime::platform::DriverResult;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

mod rounds;
pub(super) use rounds::RoundCommit;

pub(super) fn initialize(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS assistant_goals(
        session TEXT PRIMARY KEY REFERENCES sessions ON DELETE CASCADE,
        owner TEXT NOT NULL,provider TEXT NOT NULL,connection TEXT NOT NULL,body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS assistant_inbox(
        id TEXT PRIMARY KEY,session TEXT NOT NULL REFERENCES sessions ON DELETE CASCADE,
        owner TEXT NOT NULL,provider TEXT NOT NULL,connection TEXT NOT NULL,
        request TEXT NOT NULL,mode TEXT NOT NULL,revision TEXT NOT NULL,body TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS assistant_inbox_session ON assistant_inbox(session,owner,request);
        CREATE VIEW IF NOT EXISTS assistant_session_owners AS SELECT session_id,owner FROM session_actors
        UNION ALL SELECT session,owner FROM assistant_inbox UNION ALL SELECT session,owner FROM assistant_goals;")
}
fn stale() -> hm_runtime::platform::DriverError {
    err("agent_control_changed")
}
fn revision() -> String {
    Uuid::new_v4().to_string()
}
fn valid_text(s: &str, limit: usize) -> bool {
    !s.trim().is_empty() && !s.contains('\0') && s.chars().count() <= limit
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Active,
    Paused,
    Complete,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Goal {
    pub text: String,
    pub revision: String,
    pub phase: Phase,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rounds: Option<rounds::Rounds>,
}
impl Goal {
    pub fn initial(text: &str) -> DriverResult<Self> {
        if !valid_text(text, 4000) {
            return Err(err("agent_control_invalid"));
        }
        Ok(Self {
            text: text.into(),
            phase: Phase::Active,
            rounds: None,
            revision: revision(),
        })
    }
    pub(super) fn guidance(&self) -> String {
        if self.phase == Phase::Active {
            format!("会话目标（持续有效，用户可随时更正）：{}\n本轮若是追问，先回答问题并保留原目标。目标不代表授权。\n",self.text)
        } else {
            String::new()
        }
    }
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    Queue,
    Steer,
}
impl Mode {
    fn key(self) -> &'static str {
        match self {
            Mode::Queue => "queue",
            Mode::Steer => "steer",
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Command {
    List,
    Add {
        mode: Mode,
        request: String,
        text: String,
    },
    Edit {
        id: String,
        revision: String,
        text: String,
    },
    Remove {
        id: String,
        revision: String,
    },
    SetGoal {
        text: String,
        revision: Option<String>,
    },
    Advance {
        revision: String,
        limit: u8,
    },
    Change {
        revision: String,
        phase: Phase,
    },
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: String,
    pub revision: String,
    pub text: String,
    pub mode: Mode,
    pub request: String,
    pub held: bool,
}
#[derive(Serialize, Debug)]
pub struct Panel {
    pub goal: Option<Goal>,
    pub messages: Vec<Message>,
    pub advance: Option<Message>,
}

fn goal_on(db: &Connection, session: &str, owner: &str) -> DriverResult<Option<Goal>> {
    let value: Option<String> = db
        .query_row(
            "SELECT g.body FROM assistant_goals g JOIN sessions s ON s.id=g.session
        WHERE g.session=? AND g.owner=? AND s.provider=g.provider AND s.connection=g.connection",
            params![session, owner],
            |r| r.get(0),
        )
        .optional()
        .map_err(storage)?;
    value
        .map(|s| serde_json::from_str(&s).map_err(storage))
        .transpose()
}
pub(super) fn panel(db: &Connection, session: &str, owner: &str) -> DriverResult<Panel> {
    let goal = goal_on(db, session, owner)?;
    let mut statement=db.prepare("SELECT m.id,m.revision,m.body,m.mode,m.request,
        (m.provider<>s.provider OR m.connection<>s.connection OR
        EXISTS(SELECT 1 FROM assistant_attempts a WHERE a.attempt_id=m.id) OR
        (m.mode='steer' AND NOT EXISTS(SELECT 1 FROM assistant_jobs j WHERE j.session_id=m.session AND j.request_id=m.request)))
        FROM assistant_inbox m JOIN sessions s ON s.id=m.session WHERE m.session=? AND m.owner=? ORDER BY m.rowid").map_err(storage)?;
    let messages = statement
        .query_map(params![session, owner], |r| {
            Ok(Message {
                id: r.get(0)?,
                revision: r.get(1)?,
                text: r.get(2)?,
                mode: if r.get::<_, String>(3)? == "steer" {
                    Mode::Steer
                } else {
                    Mode::Queue
                },
                request: r.get(4)?,
                held: r.get(5)?,
            })
        })
        .map_err(storage)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(storage)?;
    let advance = match goal.as_ref() {
        Some(g) if messages.is_empty() => g.advance_on(db, session)?,
        _ => None,
    };
    Ok(Panel {
        goal,
        messages,
        advance,
    })
}

impl HistoryStore {
    pub fn control(
        &self,
        owner: &str,
        case: &str,
        session: &str,
        command: Command,
    ) -> DriverResult<Panel> {
        if owner.is_empty() {
            return Err(stale());
        }
        let mut db = self.open()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        Self::check_owner_on(&tx, session, Some(owner))?;
        let (provider, connection): (String, String) = tx
            .query_row(
                "SELECT provider,connection FROM sessions WHERE id=? AND case_id=?",
                params![session, case],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(storage)?
            .ok_or_else(stale)?;
        if let Command::Add { text, .. }
        | Command::Edit { text, .. }
        | Command::SetGoal { text, .. } = &command
        {
            super::privacy::check(text)?;
        }
        let mut state = panel(&tx, session, owner)?;
        let mut update = None;
        match command{
            Command::List=>return Ok(state),
            Command::SetGoal{text,revision:rev}=>{
                if state.goal.as_ref().map(|g|&g.revision)!=rev.as_ref(){return Err(stale());}
                update=Some(Goal::initial(text.trim())?);
            }
            Command::Advance{revision:rev,limit}=>{
                let mut goal=state.goal.take().filter(|g|g.revision==rev && g.phase==Phase::Active).ok_or_else(stale)?;
                if !state.messages.is_empty() || tx.query_row("SELECT EXISTS(SELECT 1 FROM assistant_jobs WHERE session_id=?)",[session],|r|r.get::<_,bool>(0)).map_err(storage)?{return Err(stale())}
                goal.begin(limit)?;
                update=Some(goal)
            }
            Command::Change{revision:rev,phase}=>{
                let mut goal=state.goal.take().filter(|g|g.revision==rev).ok_or_else(stale)?;
                goal.phase=phase;
                goal.rounds=None;
                goal.revision=revision();
                update=Some(goal);
            }
            Command::Add{mode,request,text}=>{
                if !valid_text(&text,8000) || state.messages.len()>=32 ||
                    state.messages.iter().map(|m|m.text.len()).sum::<usize>()+text.len()>64*1024 {
                    return Err(err("agent_control_invalid"));
                }
                let job:String=tx.query_row("SELECT data FROM assistant_jobs WHERE session_id=? AND request_id=?",
                  params![session,request],|r|r.get(0)).optional().map_err(storage)?.ok_or_else(stale)?;
                let job:Job=serde_json::from_str(&job).map_err(storage)?;
                if job.tool_owner.as_deref()!=Some(owner) || (mode==Mode::Steer && !job.can_steer()){return Err(stale())}
                tx.execute("INSERT INTO assistant_inbox VALUES(?,?,?,?,?,?,?,?,?)",
                   params![revision(),session,owner,provider,connection,request,mode.key(),revision(),text.trim()]).map_err(storage)?;
            }
            Command::Edit{id,revision:rev,text}=>{
                if !valid_text(&text,8000) || state.messages.iter().filter(|m|m.id!=id).map(|m|m.text.len()).sum::<usize>()+text.len()>64*1024 {return Err(err("agent_control_invalid"));}
                if !state.messages.iter().any(|m|m.id==id && !m.held) {return Err(stale())}
                if tx.execute("UPDATE assistant_inbox SET body=?,revision=? WHERE session=? AND owner=? AND id=? AND revision=?",
                    params![text.trim(),revision(),session,owner,id,rev]).map_err(storage)?!=1{return Err(stale());}
            }
            Command::Remove{id,revision:rev}=>{
                if tx.execute("DELETE FROM assistant_inbox WHERE session=? AND owner=? AND id=? AND revision=?",
                    params![session,owner,id,rev]).map_err(storage)?!=1{return Err(stale());}
            }
        }
        if let Some(goal) = update {
            tx.execute("INSERT INTO assistant_goals VALUES(?,?,?,?,?) ON CONFLICT(session) DO UPDATE SET
               owner=excluded.owner,provider=excluded.provider,connection=excluded.connection,body=excluded.body",
               params![session,owner,provider,connection,serde_json::to_string(&goal).map_err(storage)?]).map_err(storage)?;
        }
        let result = panel(&tx, session, owner)?;
        tx.commit().map_err(storage)?;
        Ok(result)
    }
    pub(super) fn current_goal(&self, session: &str, owner: &str) -> DriverResult<Option<Goal>> {
        goal_on(&self.open()?, session, owner)
    }
}

// Verify and reserve the exact plain-text head of this route's queue in the
// same transaction as claim_attempt. A crashed attempt is held for inspection.
pub(super) fn check_queue(
    db: &Connection,
    input: &Input,
    session: &str,
) -> DriverResult<Option<Goal>> {
    let Some(rev) = input.queue_revision.as_ref() else {
        if db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM assistant_inbox WHERE id=?)",
                [&input.request_id],
                |r| r.get::<_, bool>(0),
            )
            .map_err(storage)?
        {
            return Err(stale());
        }
        if input.collect_request_id.is_none() {
            rounds::supersede(db, session, input)?;
        }
        return Ok(None);
    };
    let owner = input.tool_owner.as_deref().ok_or_else(stale)?;
    if !input.interactive
        || input.collect_request_id.is_some()
        || input.goal.is_some()
        || input.research_first
        || input.research_provider.is_some()
        || input.annotate_material.is_some()
        || input.edit_material.is_some()
        || input.decision.is_some()
        || input.conversation_id.as_deref() != Some(session)
        || input.auto_local
        || input.workspace_read
        || input.case_agent
        || input.skill.is_some()
        || input.plan_only
        || !input.input.files.is_empty()
        || !input.local_files.is_empty()
        || !input.history.is_empty()
        || input.wechat != super::WechatIntent::None
        || !input
            .display
            .as_ref()
            .is_some_and(|d| d.question == input.input.question && d.refs.is_empty())
    {
        return Err(stale());
    }
    let state = panel(db, session, owner)?;
    let msg = state
        .messages
        .iter()
        .find(|m| m.mode == Mode::Queue)
        .or(state.advance.as_ref())
        .ok_or_else(stale)?;
    if msg.held || msg.id!=input.request_id || &msg.revision!=rev || msg.text!=input.input.question
       || state.goal.as_ref().is_some_and(|g|g.phase==Phase::Paused)
       || !db.query_row("SELECT EXISTS(SELECT 1 FROM sessions WHERE id=? AND case_id=? AND provider=? AND connection=?)",
        params![session,input.case_id,input.provider,input.connection],|r|r.get::<_,bool>(0)).map_err(storage)?{
       return Err(stale())
    }
    if state.advance.is_some() {
        Ok(state.goal)
    } else {
        rounds::supersede(db, session, input)?;
        Ok(None)
    }
}

pub(super) fn checkpoint(db: &Connection, job: &Job) -> DriverResult<()> {
    let Some(owner) = job.tool_owner.as_deref() else {
        return Ok(());
    };
    let view = &job.view;
    if let Some(goal) = job.agent.as_ref().and_then(|r| r.goal.as_ref()) {
        db.execute(
            "INSERT OR IGNORE INTO assistant_goals VALUES(?,?,?,?,?)",
            params![
                view.conversation_id,
                owner,
                job.scope.provider,
                job.scope.connection,
                serde_json::to_string(goal).map_err(storage)?
            ],
        )
        .map_err(storage)?;
    }
    db.execute(
        "DELETE FROM assistant_inbox WHERE session=? AND id=? AND owner=? AND mode='queue'",
        params![view.conversation_id, view.request_id, owner],
    )
    .map_err(storage)?;
    Ok(())
}
