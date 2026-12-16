use super::*;
use crate::model_chat::{
    actions::{Effect, Policy},
    agent::extensions::{
        Candidate, Capability, Context, Handle, Inspection, InspectionScope, Offer, Proposal,
    },
    Disclosure,
};
use serde_json::{json, Value};

const NAME: &str = "case.evidence.search";
pub(super) struct Lookup<F>(pub F);
fn parse(v: &Value) -> DriverResult<Search> {
    let query: Search = serde_json::from_value(v.clone()).map_err(|_| invalid())?;
    query.validate()?;
    privacy::check(&query.query)?;
    Ok(query)
}
impl<F: CaseFiles> Lookup<F> {
    fn scope<'a>(&'a self, s: &'a InspectionScope) -> Access<'a, F> {
        Access {
            history: &s.history,
            files: &self.0,
            owner: &s.owner,
            case: &s.case,
        }
    }
}
impl<F: CaseFiles + Send + Sync> Capability for Lookup<F> {
    fn policy(&self) -> Policy {
        Policy::v1(NAME, Effect::Read)
    }
    fn title(&self) -> &'static str {
        "检索本案证据摘录"
    }
    fn offer(&self, ctx: &Context<'_>) -> DriverResult<Option<Offer>> {
        if ctx.owner.trim().is_empty()
            || !Uuid::parse_str(ctx.case).is_ok_and(|id| !id.is_nil())
            || !store::available(ctx.history, ctx.owner, ctx.case)?
        {
            return Ok(None);
        }
        Ok(Some(Offer{version:1,private:json!({}),guidance:concat!(
            r#"复用本案已整理证据时可用 {"tool":"extension","name":"case.evidence.search","input":{"query":"争点、文件名或原文中的词","timeline":true,"offset":0}}"#,
            "。可留空按日期查，review 可选 pending、checked、disputed。每页 4 条，下一页 offset 加 4。",
            "仅返回用户选中且重新匹配原文的摘录。人工标注是意见，待补项不是事实，不得从未提供的内容推断。"
        ).into()}))
    }
    fn propose(&self, input: &Value, _: &Offer) -> DriverResult<Proposal> {
        let q = parse(input)?;
        let target = if q.query.is_empty() {
            "本案证据摘录".into()
        } else {
            format!("本案证据摘录 · {}", q.query)
        };
        Ok(Proposal::Inspect {
            target: format!(
                "{target} · {} · {} · 从第 {} 条起",
                q.review.map_or("全部状态", Review::title),
                if q.timeline {
                    "按日期"
                } else {
                    "最近修改"
                },
                q.offset + 1
            ),
            purpose: "在本机比对版本和引文。仅向当前模型提供你勾选的原句、出处和人工标注。".into(),
        })
    }
    fn inspect(
        &self,
        scope: &InspectionScope,
        input: &Value,
        _: &Offer,
    ) -> DriverResult<Inspection> {
        let page = self.scope(scope);
        let q = parse(input)?;
        let found = page.search(&q, 4)?;
        let count = found.rows.len();
        let mut rows = vec![];
        for mut entry in found.rows {
            entry.proof = page.proof(&entry.source);
            if !entry.proof.confirmed() {
                continue;
            }
            rows.push(Candidate {
                text: entry.excerpt()?,
                locator: json!(entry.target.key),
                evidence: Some(entry.source),
                history: None,
            });
        }
        Ok(Inspection {
            local_scope: None,
            disclosure: Some(Disclosure::Excerpts),
            summary: format!(
                "本页 {} 条可核实，{} 条无法匹配原文，已跳过。{}",
                rows.len(),
                count - rows.len(),
                if found.more {
                    "还有下一页。"
                } else {
                    "已到末页。"
                }
            ),
            rows,
        })
    }
    fn disclose(
        &self,
        scope: &InspectionScope,
        selected: &[&Candidate],
    ) -> DriverResult<Vec<Handle>> {
        let keys = selected
            .iter()
            .map(|c| serde_json::from_value(c.locator.clone()).map_err(|_| stale()))
            .collect::<DriverResult<Vec<Key>>>()?;
        for (entry, prior) in self.scope(scope).check(&keys)?.into_iter().zip(selected) {
            if entry.excerpt()? != prior.text || prior.evidence.as_ref() != Some(&entry.source) {
                return Err(stale());
            }
        }
        Ok(vec![])
    }
}
