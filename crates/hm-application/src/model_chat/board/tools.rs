use super::*;
use crate::model_chat::{
    actions::{Effect, Policy},
    agent::{
        extensions::{
            Candidate, Capability, Context, Inspection, InspectionScope, Offer, Proposal, Registry,
        },
        Step as Record,
    },
    Disclosure,
};
use serde_json::{json, Value};

struct Draft;
struct Inspect;
pub(in crate::model_chat) fn register(registry: &mut Registry) {
    registry.install(Draft);
    registry.install(Inspect);
}

impl Capability for Draft {
    fn policy(&self) -> Policy {
        Policy::v1("work.plan", Effect::Propose)
    }
    fn title(&self) -> &'static str {
        "拟定分支与分工"
    }
    fn offer(&self, _: &Context<'_>) -> DriverResult<Option<Offer>> {
        Ok(Some(Offer{
            guidance:r#"需要后台办理、分支、并行、团队分工或可复用工作流时可拟稿 {"tool":"extension","name":"work.plan","input":{"name":"工作名称","members":[{"name":"成员","role":"职责"}],"steps":[{"member":0,"task":"具体任务","after":[],"hold":false}]}}。成员及前置步骤编号从 0 开始，只能依赖更早步骤。hold 为 true 时须手动放行。送审后等人启动，不得声称已执行。"#.into(),
            ..Default::default()
        }))
    }
    fn propose(&self, input: &Value, _: &Offer) -> DriverResult<Proposal> {
        let plan: Plan = serde_json::from_value(input.clone()).map_err(|_| invalid())?;
        plan.validate(true)?;
        Ok(Proposal::Draft(Box::new(Record {
            label: self.title().into(),
            detail: format!(
                "已拟好「{}」，共 {} 名成员、{} 步。请核对分工和发送范围后再启动。",
                plan.name,
                plan.members.len(),
                plan.steps.len()
            ),
            workflow: Some(plan),
            ..Default::default()
        })))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Lookup {
    name: Option<String>,
}
fn lookup(input: &Value) -> DriverResult<Option<String>> {
    let value: Lookup = serde_json::from_value(input.clone()).map_err(|_| invalid())?;
    if let Some(name) = &value.name {
        validate(name, 60)?;
    }
    Ok(value.name)
}
impl Capability for Inspect {
    fn policy(&self) -> Policy {
        Policy::v1("work.results", Effect::Read)
    }
    fn title(&self) -> &'static str {
        "核对分支结果"
    }
    fn offer(&self, ctx: &Context<'_>) -> DriverResult<Option<Offer>> {
        let Some(session) = ctx.session else {
            return Ok(None);
        };
        let db = ctx.history.open()?;
        let has_runs:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM work_runs w JOIN sessions s ON w.parent=s.id WHERE w.parent=? AND w.owner=? AND s.case_id=? AND json_extract(w.body,'$.aside') IS NULL)",params![session,ctx.owner,ctx.case],|r|r.get(0)).map_err(storage)?;
        if !has_runs {
            return Ok(None);
        }
        Ok(Some(Offer{
            guidance:r#"核对本会话后台任务的答复可申请 {"tool":"extension","name":"work.results","input":{}}，默认最近一次，也可在 input 用 name 指定完整工作名称。只依据勾选的分支答复，均待核实。"#.into(),
            private:json!({"parent":session}),..Default::default()
        }))
    }
    fn propose(&self, input: &Value, _: &Offer) -> DriverResult<Proposal> {
        Ok(Proposal::Inspect {
            target: format!(
                "本会话任务 · {}",
                lookup(input)?.as_deref().unwrap_or("最近一次")
            ),
            purpose: "在本机核对已完成的分支，每步最多预览前 240 字。再由你勾选发给模型的答复。"
                .into(),
        })
    }
    fn inspect(
        &self,
        scope: &InspectionScope,
        input: &Value,
        offer: &Offer,
    ) -> DriverResult<Inspection> {
        let parent = offer.private["parent"].as_str().ok_or_else(stale)?;
        let name = lookup(input)?;
        let db = scope.history.open()?;
        HistoryStore::check_owner_on(&db, parent, Some(&scope.owner))?;
        let raw:Option<String>=db.query_row("SELECT w.body FROM work_runs w JOIN sessions s ON s.id=w.parent
            WHERE w.owner=?1 AND w.parent=?2 AND s.case_id=?3 AND json_extract(w.body,'$.aside') IS NULL AND (?4 IS NULL OR json_extract(w.body,'$.plan.name')=?4)
            ORDER BY json_extract(w.body,'$.started') DESC LIMIT 1",params![scope.owner,parent,scope.case,name],|r|r.get(0)).optional().map_err(storage)?;
        let mut rows = vec![];
        if let Some(raw) = raw {
            let run: Run = serde_json::from_str(&raw).map_err(storage)?;
            for (i, item) in run.items.iter().enumerate() {
                if matches!(
                    item.phase,
                    Phase::Stopped | Phase::Stopping | Phase::Failed | Phase::Interrupted
                ) {
                    continue;
                }
                let Some(receipt) = Receipts::get_on(
                    &db,
                    RequestScope {
                        id: &item.request,
                        owner: &scope.owner,
                        case_id: &scope.case,
                        provider: &run.provider,
                        connection: &run.connection,
                        session: item.session.as_deref(),
                    },
                )
                .map_err(storage)?
                else {
                    continue;
                };
                if receipt.progress != Progress::Complete {
                    continue;
                }
                HistoryStore::check_owner_on(&db, &receipt.session, Some(&scope.owner))?;
                let quote:Option<String>=db.query_row("SELECT substr(answer,1,240) FROM turns t LEFT JOIN assistant_folders f ON f.session=t.session_id AND f.owner=?
                    WHERE session_id=? AND request_id=? AND state='complete' AND coalesce(f.archived,0)=0",params![scope.owner,receipt.session,item.request],|r|r.get(0)).optional().map_err(storage)?;
                if let Some(value) = quote.filter(|s| !s.trim().is_empty()) {
                    let member = &run.plan.members[run.plan.steps[i].member];
                    let text = format!(
                        "{} · 第 {} 步 · {}（模型答复节选，待核实）\n{}",
                        run.plan.name,
                        i + 1,
                        member.name,
                        privacy::display(value)
                    );
                    rows.push(Candidate {
                        text,
                        locator: Value::Null,
                        evidence: None,
                        history: None,
                    });
                }
            }
        }
        Ok(Inspection {
            summary: if rows.is_empty() {
                "未找到可用的完整分支答复。请先核对任务记录。"
            } else {
                "仅使用用户勾选的助手答复节选。请回到原始资料核查，引用时标注步骤。"
            }
            .into(),
            rows,
            local_scope: None,
            disclosure: Some(Disclosure::Excerpts),
        })
    }
}
