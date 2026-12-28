//! Case-local recall is always a quote from a prior conversation. It never
//! becomes a document citation or a lasting grant to use a saved note.
use crate::model_chat::{
    actions::{Effect, Policy},
    agent::extensions::{
        Candidate, Capability, Context, Inspection, InspectionScope, Offer, Proposal,
    },
    err,
    history::{storage, HistoryStore},
    memory::Entry,
    Disclosure,
};
use hm_runtime::platform::DriverResult;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Excerpt {
    pub reference: String,
    pub session: String,
    pub turn: i64,
    pub role: Role,
    pub quote: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    User,
    Assistant,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(in crate::model_chat) enum Audience {
    Local,
    Selection,
}

fn valid(query: &str) -> bool {
    !query.trim().is_empty() && query.chars().count() <= 120 && !query.chars().any(char::is_control)
}

impl HistoryStore {
    /// Both the viewer and the tool use literal, bounded matches on completed
    /// turns. For the tool the SQL cannot match notes or return private metadata.
    pub(in crate::model_chat) fn search_history(
        &self,
        owner: &str,
        case: &str,
        query: &str,
        audience: Audience,
    ) -> DriverResult<Vec<Entry>> {
        if owner.trim().is_empty() || Uuid::parse_str(case).ok().is_none_or(|v| v.is_nil()) {
            return Err(err("agent_case_required"));
        }
        if !valid(query) {
            return Err(err("agent_note_size"));
        }
        let local = audience == Audience::Local;
        let db = self.open()?;
        let mut stmt=db.prepare(
            "WITH hits AS (
                SELECT t.session_id AS session,t.seq,
                    CASE WHEN ?4 THEN coalesce(p.title,s.title) ELSE '' END AS title,
                    t.question,t.answer,n.body,n.version,
                    instr(lower(t.question), lower(?3)) AS q,
                    instr(lower(t.answer), lower(?3)) AS a
                FROM turns t JOIN sessions s ON t.session_id=s.id
                LEFT JOIN assistant_folders p ON p.session=s.id AND p.owner=?1
                LEFT JOIN case_notes n ON ?4 AND n.seq=t.seq AND n.owner=?1
                WHERE s.case_id=?2 AND t.state='complete'
                  AND (?4 OR coalesce(p.archived,0)=0)
                  AND (?4 OR NOT EXISTS(SELECT 1 FROM imported_turns i WHERE i.seq=t.seq))
                  AND NOT EXISTS(SELECT 1 FROM conversation_owners WHERE session_id=s.id AND owner IS NOT ?1)
            )
            SELECT session,(SELECT count(*) FROM turns prev WHERE prev.session_id=hits.session AND prev.seq<hits.seq),
                   title,body,version,
                   CASE WHEN q THEN substr(question,max(1,q-60),min(q-1,60)+length(?3)+60) ELSE '' END,
                   CASE WHEN a THEN substr(answer,max(1,a-60),min(a-1,60)+length(?3)+60) ELSE '' END
            FROM hits WHERE q OR a OR instr(lower(body),lower(?3))
            ORDER BY seq DESC LIMIT CASE WHEN ?4 THEN 30 ELSE 9 END"
        ).map_err(storage)?;
        let results = stmt
            .query_map(params![owner, case, query.trim(), local], |r| {
                Ok(Entry {
                    session: r.get(0)?,
                    turn: r.get(1)?,
                    title: crate::model_chat::privacy::display(r.get(2)?),
                    text: r.get(3)?,
                    version: r.get(4)?,
                    question: crate::model_chat::privacy::display(r.get(5)?),
                    answer: crate::model_chat::privacy::display(r.get(6)?),
                    enabled: false,
                    refs: vec![],
                    excerpts: vec![],
                })
            })
            .map_err(storage)?;
        results.collect::<Result<Vec<_>, _>>().map_err(storage)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Query {
    query: String,
}
fn parse(input: &Value) -> DriverResult<String> {
    serde_json::from_value::<Query>(input.clone())
        .ok()
        .map(|q| q.query)
        .filter(|q| valid(q) && q.trim() == q)
        .ok_or_else(|| err("permission_denied"))
}
pub(in crate::model_chat) struct FindHistory;
impl Capability for FindHistory {
    fn policy(&self) -> Policy {
        Policy::v1("case.history.search", Effect::Read)
    }
    fn title(&self) -> &'static str {
        "搜索本案历史问答"
    }
    fn offer(&self, ctx: &Context<'_>) -> DriverResult<Option<Offer>> {
        if ctx.owner.is_empty() || Uuid::parse_str(ctx.case).ok().is_none_or(|v| v.is_nil()) {
            return Ok(None);
        }
        Ok(Some(Offer{
           guidance:r#"查找本案其他会话原话，先申请 {"tool":"extension","name":"case.history.search","input":{"query":"原话关键词"}}。仅能用用户选定的片段。区分用户陈述和助手答复，均非证据，引用时标 H 编号，不推定事实或期限。"#.into(),
           private:json!({}),..Default::default()
        }))
    }
    fn propose(&self, input: &Value, _: &Offer) -> DriverResult<Proposal> {
        let query = parse(input)?;
        Ok(Proposal::Inspect{target:format!("本案历史问答 ·「{query}」"),purpose:"在本机查找已完成的问答，最多预览 8 段。下一步由你选择发给模型的原话，不含要点和附件。".into()})
    }
    fn inspect(
        &self,
        scope: &InspectionScope,
        input: &Value,
        _: &Offer,
    ) -> DriverResult<Inspection> {
        let query = parse(input)?;
        let matches =
            scope
                .history
                .search_history(&scope.owner, &scope.case, &query, Audience::Selection)?;
        let mut rows = vec![];
        for entry in matches {
            for (role, label, quote) in [
                (Role::User, "用户陈述", entry.question),
                (Role::Assistant, "助手答复，待核实", entry.answer),
            ] {
                if quote.is_empty() {
                    continue;
                }
                // References remain unambiguous across multiple searches in one turn.
                let id = format!("{}:{}:{label}:{quote}", entry.session, entry.turn);
                let reference = format!("H{:.8}", format!("{:x}", Sha256::digest(id)));
                let text = format!("{reference} · 第 {} 轮 · {label}｜{quote}", entry.turn + 1);
                rows.push(Candidate {
                    text,
                    locator: Value::Null,
                    evidence: None,
                    history: Some(Excerpt {
                        reference,
                        session: entry.session.clone(),
                        turn: entry.turn,
                        role,
                        quote,
                    }),
                });
            }
        }
        let summary = match rows.len() {
            0 => "本案已完成的问答中未找到该关键词。请勿推测。",
            1..=8 => "本案历史原话，仅作线索，不是证据。引用须区分发言人并标注 H 编号。",
            _ => {
                "仅显示最近 8 段本案历史原话，未覆盖全部。仅作线索，引用须区分发言人并标注 H 编号。"
            }
        };
        rows.truncate(8);
        Ok(Inspection {
            local_scope: None,
            disclosure: Some(Disclosure::Excerpts),
            summary: summary.into(),
            rows,
        })
    }
}
