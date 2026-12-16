//! The provider can propose anchored edits only to the excerpts released in
//! this run. The host replays the saved proposal on the pinned original twice,
//! first for review and again on confirmation. It never overwrites a library.
use super::{
    err, expired, extension, hash, inspect,
    reading::{available, Excerpt},
    storage,
    store::original_bytes,
    Base, ModelChat, ResultView,
};
use crate::{
    errors::core_error,
    model_chat::{
        actions::{Effect, Policy},
        agent::{
            extensions::{Capability, Context, Offer, Proposal},
            Step,
        },
    },
};
use hm_core::word_comments::{self, Replacement, WordPlan};
use hm_runtime::platform::DriverResult;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Composition {
    pub base: Base,
    pub key: String,
    pub digest: String,
    pub name: String,
    pub changes: Vec<Replacement>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    reference: String,
    name: String,
    changes: Vec<Replacement>,
}

pub(super) struct Compose;
fn invalid() -> hm_runtime::platform::DriverError {
    err("word_edit_anchor")
}
impl Capability for Compose {
    fn policy(&self) -> Policy {
        Policy::v1("resource.compose", Effect::Propose)
    }
    fn title(&self) -> &'static str {
        "按底本起草"
    }
    fn offer(&self, ctx: &Context<'_>) -> DriverResult<Option<Offer>> {
        if ctx.case == uuid::Uuid::nil().to_string() || !available(ctx)? {
            return Ok(None);
        }
        Ok(Some(Offer{guidance:r#"按底本起草文件时，先查阅获准底本和本案依据。仅使用本轮 resource.read 返回的引用和原文，保留未知字段。输出 {"tool":"extension","name":"resource.compose","input":{"reference":"R…","name":"新文件.docx","changes":[{"before":"段内唯一原文","after":"结合本案改写的文字"}]}}。支持 docx、txt、md、xlsx、pptx，扩展名不变。表格与幻灯片只改一个单元格或段落中的唯一文字，不改公式，数值须整格。新的案件材料须审阅后保存。"#.into(),private:json!({}),..Default::default()}))
    }
    fn propose(&self, input: &Value, offer: &Offer) -> DriverResult<Proposal> {
        let Input {
            reference,
            name,
            changes,
        } = serde_json::from_value(input.clone()).map_err(|_| invalid())?;
        let source = Excerpt::get(offer, &reference)?;
        let ext = extension(&name);
        if ext != extension(&source.name)
            || !matches!(ext.as_str(), "docx" | "txt" | "md" | "xlsx" | "pptx")
            || name.starts_with('.')
            || name.trim() != name
            || name.chars().count() > 180
            || name.contains(['\\', '/', ':', '*', '?', '"', '<', '>', '|'])
            || name.chars().any(char::is_control)
            || changes.is_empty()
            || changes.len() > 40
            || input.to_string().len() > 65536
        {
            return Err(invalid());
        }
        let allowed = offer
            .private
            .as_object()
            .ok_or_else(invalid)?
            .values()
            .filter_map(|item| serde_json::from_value::<Excerpt>(item.clone()).ok())
            .filter(|e| e.base == source.base && e.key == source.key && e.digest == source.digest)
            .collect::<Vec<_>>();
        for edit in &changes {
            if edit.before.trim().is_empty()
                || edit.before == edit.after
                || edit.after.len() > 16384
                || edit.after.contains('\0')
                || !allowed.iter().any(|e| e.text.contains(&edit.before))
            {
                return Err(invalid());
            }
        }
        let count = changes.len();
        Ok(Proposal::Draft(Box::new(Step{
            label:self.title().into(),
            detail:format!("已拟好《{name}》的 {count} 处修改。请核对本案事实、未填项和底本中保留的信息，确认后另存到本案。"),
            composition:Some(Composition{base:source.base,key:source.key,digest:source.digest,name,changes}),
            ..Default::default()
        })))
    }
}

impl Composition {
    pub(super) fn render(&self, original: &str, bytes: &[u8]) -> DriverResult<WordPlan> {
        let ext = extension(original);
        if self.digest != hash(bytes) || ext != extension(&self.name) || self.changes.is_empty() {
            return Err(expired());
        }
        if matches!(ext.as_str(), "xlsx" | "pptx") {
            let format = if ext == "xlsx" {
                hm_core::office::Format::Workbook
            } else {
                hm_core::office::Format::Presentation
            };
            return hm_core::office::plan(bytes, format, &self.changes).map_err(core_error);
        }
        if ext == "docx" {
            return word_comments::plan_replacements(bytes, &self.changes).map_err(core_error);
        }
        if !matches!(ext.as_str(), "txt" | "md") {
            return Err(err("agent_source_format"));
        }
        let text = std::str::from_utf8(bytes).map_err(|_| err("agent_source_format"))?;
        let mut ranges = vec![];
        for edit in &self.changes {
            let start = text.find(&edit.before).ok_or_else(invalid)?;
            let first = edit.before.chars().next().ok_or_else(invalid)?;
            if text[start + first.len_utf8()..].contains(&edit.before) {
                return Err(invalid());
            }
            ranges.push((start, start + edit.before.len(), edit.after.as_str()));
        }
        ranges.sort_by_key(|v| v.0);
        let mut result = String::new();
        let mut end = 0;
        for (start, next, after) in ranges {
            if start < end {
                return Err(invalid());
            }
            result.push_str(&text[end..start]);
            result.push_str(after);
            end = next;
        }
        result.push_str(&text[end..]);
        if result.trim().is_empty() || result == text {
            return Err(invalid());
        }
        Ok(WordPlan {
            bytes: result.into_bytes(),
            mixed: vec![],
        })
    }
}

pub(super) fn load(
    db: &Connection,
    owner: &str,
    case: &str,
    request: &str,
) -> DriverResult<Composition> {
    let data:Option<String>=db.query_row(
        "SELECT json_extract(step.value,'$.composition') FROM turns t JOIN sessions s ON s.id=t.session_id
           JOIN turn_agent_steps a ON a.seq=t.seq,json_each(a.steps) step
           WHERE t.state='complete' AND t.request_id=?1 AND s.case_id=?2
           AND EXISTS(SELECT 1 FROM assistant_attempts x WHERE x.owner=?3 AND x.request_id=t.request_id AND x.session_id=s.id)
           AND json_extract(step.value,'$.receipt.tool')='resource.compose'
           AND json_extract(step.value,'$.receipt.state')='review' AND json_type(step.value,'$.composition')='object'",
        params![request,case,owner],|r|r.get(0)).optional().map_err(storage)?;
    serde_json::from_str(&data.ok_or_else(expired)?).map_err(storage)
}
impl ModelChat {
    pub(super) fn review_composition(
        &self,
        owner: &str,
        case: &str,
        request: &str,
    ) -> DriverResult<ResultView> {
        let db = self.history()?.open()?;
        let draft = load(&db, owner, case, request)?;
        let (original, bytes) = original_bytes(&db, owner, case, &draft.base, &draft.key)?;
        let plan = draft.render(&original, &bytes)?;
        let review = inspect::analyze(&draft.name, &plan.bytes)?;
        let mut chars = review.text.chars();
        let text = chars.by_ref().take(60_000).collect();
        Ok(ResultView::Reviewed {
            digest: hash(&plan.bytes),
            original,
            text,
            truncated: chars.next().is_some(),
            mixed: plan.mixed,
        })
    }
}
