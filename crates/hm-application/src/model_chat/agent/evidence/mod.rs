//! Reconcile already disclosed passages. The model proposes an interpretation,
//! never a quote, filename, version, amount result or access grant.
use super::{
    extensions::{Capability, Context, Offer, Proposal},
    Observation, Run,
};
use crate::model_chat::{
    actions::{Effect, Policy},
    err,
};
use hm_runtime::platform::DriverResult;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::HashSet, sync::LazyLock};
use uuid::Uuid;
pub mod ledger;
pub(in crate::model_chat) struct Compare;
pub(super) const NAME: &str = "case.evidence.compare";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Line {
    reference: String,
    relation: Relation,
    reason: String,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Relation {
    Supports,
    Conflicts,
    Unclear,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Amount {
    reference: String,
    literal: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Allocation {
    total: Amount,
    outside: Amount,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::model_chat) struct Request {
    issue: String,
    lines: Vec<Line>,
    gap: String,
    allocation: Option<Allocation>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Comparison {
    pub issue: String,
    pub lines: Vec<Line>,
    pub gap: String,
    pub note: String,
    pub scope: Option<Breakdown>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Breakdown {
    total: Amount,
    outside: Amount,
    pub result: String,
    pub basis: String,
    pub reported: bool,
}
fn invalid() -> hm_runtime::platform::DriverError {
    err("agent_evidence_invalid")
}
impl Capability for Compare {
    fn policy(&self) -> Policy {
        Policy::v1(NAME, Effect::Propose)
    }
    fn title(&self) -> &'static str {
        "核对证据与争议金额"
    }
    fn offer(&self, ctx: &Context<'_>) -> DriverResult<Option<Offer>> {
        if ctx.case == Uuid::nil().to_string() {
            return Ok(None);
        }
        Ok(Some(Offer{guidance:concat!(
          "对照矛盾事实、核查证据时，读到至少两份不同正文后可调用 ",
          r#"{"tool":"extension","name":"case.evidence.compare","input":{"issue":"争点","lines":[{"reference":"E1","relation":"supports","reason":"说明"},{"reference":"E2","relation":"conflicts","reason":"说明"}],"gap":"待核事项"}}"#,
          "。只用本轮工具标出的 E 编号，存疑用 unclear。若需核算另案归属，可在 input 加 ",
          r#""allocation":{"total":{"reference":"E1","literal":"原文总额含单位"},"outside":{"reference":"U","literal":"另案金额含单位"}}"#,
          "。U 仅指最新用户补充或当轮原话。另案款与已还款分开。"
        ).into(),private:Value::Null,version:1}))
    }
    fn propose(&self, input: &Value, _: &Offer) -> DriverResult<Proposal> {
        let req: Request = serde_json::from_value(input.clone()).map_err(|_| invalid())?;
        let valid = |text: &str, max: usize| {
            !text.trim().is_empty()
                && text.chars().count() <= max
                && !text.chars().any(char::is_control)
        };
        if !valid(&req.issue, 96)
            || !valid(&req.gap, 160)
            || !(2..=8).contains(&req.lines.len())
            || req
                .lines
                .iter()
                .any(|l| !valid(&l.reason, 120) || !valid(&l.reference, 5))
        {
            return Err(invalid());
        }
        Ok(Proposal::Compare(req))
    }
}
fn amount(text: &str, literal: &str) -> DriverResult<i64> {
    // Require a complete amount including the unit. Do not extract 18 from
    // 118, silently round fractional fen or infer a currency from an ID.
    static VALUE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"[0-9][0-9,，]*(?:\.[0-9]+)?[ \t]*(?:万元|万|元)").unwrap());
    if literal.len() > 48 {
        return Err(invalid());
    }
    let m = VALUE
        .find_iter(text)
        .find(|m| m.as_str() == literal)
        .ok_or_else(invalid)?;
    if text[..m.start()].ends_with(['-', '−', '负', '.']) {
        return Err(invalid());
    }
    let unit = if literal.contains('万') {
        1_000_000i64
    } else {
        100
    };
    let raw = literal.trim_end_matches(['元', '万']).trim_end();
    let (whole, fraction) = raw.split_once('.').unwrap_or((raw, ""));
    if fraction.len() > if unit == 100 { 2 } else { 6 } {
        return Err(invalid());
    }
    if whole.contains([',', '，']) {
        let mut groups = whole.split([',', '，']);
        if groups.next().is_none_or(|v| v.is_empty() || v.len() > 3) || groups.any(|v| v.len() != 3)
        {
            return Err(invalid());
        }
    }
    let value = whole
        .replace([',', '，'], "")
        .parse::<i64>()
        .ok()
        .and_then(|n| n.checked_mul(unit))
        .ok_or_else(invalid)?;
    let extra = if fraction.is_empty() {
        0
    } else {
        fraction.parse::<i64>().map_err(|_| invalid())? * (unit / 10i64.pow(fraction.len() as u32))
    };
    value
        .checked_add(extra)
        .filter(|n| *n > 0)
        .ok_or_else(invalid)
}
fn outside_basis(text: &str, value: &str) -> DriverResult<String> {
    // A label elsewhere in the passage is insufficient. Only use an
    // affirmative assignment in the same clause. Ambiguity goes to review.
    let clauses = text
        .split(['。', '！', '？', '\n', '；', ';', '，', ','])
        .filter(|part| part.contains(value) && part.contains("另案"))
        .collect::<Vec<_>>();
    let [part] = clauses.as_slice() else {
        return Err(invalid());
    };
    amount(part, value)?;
    let flat = part.split_whitespace().collect::<String>();
    let amount = value.split_whitespace().collect::<String>();
    if [
        "不", "未", "无", "并非", "疑", "可能", "假设", "是否", "撤回", "改为", "待定", "否认",
        "或",
    ]
    .iter()
    .any(|s| flat.contains(s))
        || !(["属于", "是", "为", "系", "归", "计入", "应归", "属", "划归"]
            .iter()
            .any(|link| flat.contains(&format!("{amount}{link}另案")))
            || ["另案款", "另案金额", "另案"]
                .iter()
                .any(|key| flat.contains(&format!("{key}{amount}"))))
        || part.chars().count() > 180
    {
        return Err(invalid());
    }
    Ok(part.trim().to_owned())
}

impl Run {
    pub(super) fn reconcile(&self, request: Request, question: &str) -> DriverResult<Observation> {
        let source = |key: &str| {
            let n = key.strip_prefix('E')?.parse::<usize>().ok()?;
            if format!("E{n}") != key {
                return None;
            }
            self.steps
                .get(n.checked_sub(1)?)?
                .source
                .as_ref()
                .filter(|s| !s.version.is_empty() && !s.quote.trim().is_empty())
        };
        let mut versions = HashSet::new();
        let mut keys = HashSet::new();
        for item in &request.lines {
            if !keys.insert(&item.reference) {
                return Err(invalid());
            }
            let pinned = source(&item.reference).ok_or_else(invalid)?;
            versions.insert(&pinned.version);
        }
        if versions.len() < 2 {
            return Err(invalid());
        }
        let mut message = format!(
            "已核对 {} 份不同版本的摘录编号和出处。关系及理由是分析意见，非已确认事实。",
            versions.len()
        );
        let scope = if let Some(Allocation { total, outside }) = request.allocation {
            if !keys.contains(&total.reference) {
                return Err(invalid());
            }
            let gross = amount(
                &source(&total.reference).ok_or_else(invalid)?.quote,
                &total.literal,
            )?;
            let reported = outside.reference == "U";
            let latest = self
                .steps
                .iter()
                .rev()
                .find_map(|s| s.direction.as_deref())
                .unwrap_or(question);
            let basis = if reported {
                latest
            } else {
                if !keys.contains(&outside.reference) || latest.contains("另案") {
                    return Err(invalid());
                }
                &source(&outside.reference).ok_or_else(invalid)?.quote
            };
            let part = amount(basis, &outside.literal)?;
            if part > gross {
                return Err(invalid());
            }
            let basis = outside_basis(basis, &outside.literal)?;
            let remaining = gross - part;
            let result = format!("{}.{:02} 元", remaining / 100, remaining % 100);
            message.push_str(&format!("按{}试算，{} 减另案归属 {}，本案范围暂计 {}。另案归属只调整计算范围，不能据此推定已经还款或认定欠款余额。",if reported{"用户陈述，待核"}else{"已读取的摘录，待核"},total.literal,outside.literal,result));
            Some(Breakdown {
                total,
                outside,
                result,
                basis,
                reported,
            })
        } else {
            None
        };
        let mut observation = Observation::notice("对照证据", &message);
        let mut note = format!("【待核】{}。", request.issue);
        if let Some(ref allocation) = scope {
            note.push_str(&format!(
                "按{}，{}中{}属于另案，本案范围暂计{}。未据此认定还款。",
                if allocation.reported {
                    "用户陈述"
                } else {
                    "查阅摘录"
                },
                allocation.total.literal,
                allocation.outside.literal,
                allocation.result
            ));
        }
        note.push_str(&format!("需核实：{}", request.gap));
        observation.step.comparison = Some(Comparison {
            note,
            issue: request.issue,
            lines: request.lines,
            gap: request.gap,
            scope,
        });
        observation
            .step
            .record(NAME, super::goal::State::Observed, None);
        Ok(observation)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reconciliation_rejects_duplicates_fabricated_sources_and_stale_user_allocations() {
        use super::super::{Source, Step};
        let mut run = Run::start("test", None, &Default::default(), None, false, false, "");
        for (index, text) in ["合计18万元，未分案。", "声称全部计入。"]
            .iter()
            .enumerate()
        {
            run.steps.push(Step {
                source: Some(Source {
                    id: index.to_string(),
                    version: format!("{index:064x}"),
                    origin: (index > 0).then(|| "source.test".into()),
                    name: format!("证据{index}"),
                    page: None,
                    offset: 0,
                    quote: text.to_string(),
                }),
                ..Default::default()
            });
        }
        let proposal = |reference: &str, gross: &str| {
            let data = serde_json::json!({"issue":"归属有争议","lines":[
                {"reference":"E1","relation":"supports","reason":"总额未分列"},
                {"reference":reference,"relation":"conflicts","reason":"相关方陈述不同"}],
                "gap":"请补充另案清单",
                "allocation":{"total":{"reference":"E1","literal":gross},"outside":{"reference":"U","literal":"3万元"}}});
            let Proposal::Compare(value) = Compare.propose(&data, &Offer::default()).unwrap()
            else {
                panic!()
            };
            value
        };
        let original = "当事人说3万元属于另案，尚未查明还款。";
        assert!(run.reconcile(proposal("E1", "18万元"), original).is_err());
        assert!(run.reconcile(proposal("E8", "18万元"), original).is_err());
        assert!(run.reconcile(proposal("E2", "8万元"), original).is_err());
        let item = run.reconcile(proposal("E2", "18万元"), original).unwrap();
        let record = item.step.comparison.unwrap();
        assert!(record.note.contains("未据此认定还款"));
        assert_eq!(record.scope.unwrap().result, "150000.00 元");
        let update = Step {
            direction: Some("更正，3万元的归属尚待核实。".into()),
            ..Default::default()
        };
        run.steps.push(update);
        assert!(run.reconcile(proposal("E2", "18万元"), original).is_err());
        run.steps.last_mut().unwrap().direction = Some("其中3万元属于另案。".into());
        assert!(run.reconcile(proposal("E2", "18万元"), "全额主张").is_ok());
        run.steps[1].source.as_mut().unwrap().version = "0".repeat(64);
        assert!(run.reconcile(proposal("E2", "18万元"), original).is_err());
    }

    #[test]
    fn exact_quantities_require_units_and_affirmative_scope() {
        for (text, expected) in [
            ("18万元", 18000000),
            ("0.030005万", 30005),
            ("10,002.01元", 1000201),
            ("3.20元", 320),
        ] {
            assert_eq!(amount(text, text).unwrap(), expected);
        }
        for (text, wrong) in [
            ("118万元", "18万元"),
            ("18万元", "18万"),
            ("1.002元", "1.002元"),
            ("15,60元", "15,60元"),
            ("-6元", "6元"),
            ("90", "90"),
        ] {
            assert!(amount(text, wrong).is_err())
        }
        for bad in [
            "3万元不属于另案",
            "3万元是否属于另案",
            "3万元已支付，另案未付",
            "3万元属于另案，3万元属于另案",
        ] {
            assert!(outside_basis(bad, "3万元").is_err())
        }
    }
}
