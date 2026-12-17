//! Business operations shared by native assistant hosts. The SDK can address a
//! case, a stored library or a reviewed proposal, never a path to a case file.
use super::{
    err, expired, extension, hash, store::original_bytes, text, Base, Composition, ModelChat,
    ResultView,
};
use crate::{
    errors::core_error,
    model_chat::{case_tools, documents},
    workspace::WorkspaceCell,
};
use hm_core::word_comments::Replacement;
use hm_runtime::platform::DriverResult as Result;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Clone, Debug, PartialEq)]
pub struct Template {
    base: Base,
    key: String,
    digest: String,
    name: String,
    pub text: String,
}
pub struct ReviewedDraft {
    composition: Composition,
    digest: String,
    pub preview: String,
    pub mixed: Vec<usize>,
    owner: String,
    case: String,
}
fn invalid() -> hm_runtime::platform::DriverError {
    err("agent_skill_invalid")
}
fn bounded(s: &str) -> Result<()> {
    if s.trim().is_empty() || s.chars().count() > 100_000 {
        return Err(err("agent_source_budget"));
    }
    Ok(())
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Skill {
    pub slug: String,
    pub description: String,
    pub instructions: String,
    pub library: Option<String>,
}

impl Skill {
    pub fn markdown(&self) -> Result<String> {
        let id = &self.slug;
        if id.is_empty()
            || id.len() > 64
            || id.starts_with('-')
            || id.ends_with('-')
            || id.contains("--")
            || !id
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
            || ["aux", "prn", "con", "nul"].contains(&id.as_str())
            || self.description.trim().is_empty()
            || self.description.chars().count() > 512
            || self.description.chars().any(char::is_control)
            || self.instructions.trim().is_empty()
            || self.instructions.len() > 32000
            || self.instructions.contains('\0')
        {
            return Err(invalid());
        }
        let mut md = format!(
            "---\nname: {id}\ndescription: {}\n---\n\n{}\n",
            json!(self.description),
            self.instructions.trim()
        );
        if let Some(library) = &self.library {
            uuid::Uuid::parse_str(library).map_err(|_| invalid())?;
            md.push_str(&format!("\n## 案笺模板库\n\n用 mcp__anjian__template_library 查询 library 值为 {library} 的已保存底本。沿用此库，无需选目录。仅有一个匹配项时直接使用，多项匹配用 ask_user_question 询问。用 mcp__anjian__read_template 获得本次引用，用 mcp__anjian__case_context 和必要的 case_material 核对当前案件。根据原文和本案事实逐段改写，核对所有旧案字段。用 mcp__anjian__draft_document 保留原格式生成新的本案文件。只有取得材料 ID 才能说明已保存。\n"));
        }
        Ok(md)
    }
}

impl ModelChat {
    pub fn library_base(&self, owner: &str, case: &str, id: &str) -> Result<Base> {
        let ResultView::Collections { rows } = self.collections(owner, case)? else {
            return Err(expired());
        };
        rows.into_iter()
            .find(|r| r.base.id == id)
            .map(|r| r.base)
            .ok_or_else(expired)
    }
    pub fn template_catalog(&self, owner: &str, case: &str, id: Option<&str>) -> Result<Value> {
        let Some(id) = id else {
            let ResultView::Collections { rows } = self.collections(owner, case)? else {
                return Err(expired());
            };
            return Ok(
                json!({"libraries": rows.into_iter().map(|r|json!({"library":r.base.id,"title":r.title,"count":r.count})).collect::<Vec<_>>()}),
            );
        };
        let base = self.library_base(owner, case, id)?;
        let ResultView::Library { rows, .. } = self.browse(owner, case, &base, None)? else {
            return Err(expired());
        };
        Ok(
            json!({"library": id, "files":rows.into_iter().filter(|r|r.enabled)
            .map(|r|json!({"key":r.key,"name":r.name,"category":r.category,"draft":matches!(extension(&r.name).as_str(),"docx"|"txt"|"md"|"xlsx"|"pptx")})).collect::<Vec<_>>()}),
        )
    }
    pub fn template(&self, owner: &str, case: &str, library: &str, key: &str) -> Result<Template> {
        let base = self.library_base(owner, case, library)?;
        let (name, bytes) = original_bytes(&self.history()?.open()?, owner, case, &base, key)?;
        let content = text::document(&name, &bytes)?.body().to_string();
        bounded(&content)?;
        Ok(Template {
            base,
            key: key.to_string(),
            digest: hash(&bytes),
            name,
            text: content,
        })
    }
    pub fn preview_template_edits(
        &self,
        owner: &str,
        case: &str,
        input: &Template,
        name: String,
        changes: Vec<Replacement>,
    ) -> Result<ReviewedDraft> {
        if uuid::Uuid::parse_str(case).map_or(true, |id| id.is_nil())
            || name.trim() != name
            || name.starts_with('.')
            || name.chars().count() > 180
            || name.contains(['\\', '/', ':', '*', '?', '"', '<', '>', '|'])
            || name.chars().any(char::is_control)
            || extension(&input.name) != extension(&name)
            || changes.is_empty()
            || changes.len() > 40
            || changes.iter().any(|e| {
                e.before.trim().is_empty()
                    || !input.text.contains(&e.before)
                    || e.before == e.after
                    || e.after.contains('\0')
                    || e.after.len() > 16384
            })
        {
            return Err(err("agent_asset_name"));
        }
        let composition = Composition {
            base: input.base.clone(),
            key: input.key.clone(),
            digest: input.digest.clone(),
            name,
            changes,
        };
        let (original, bytes) = original_bytes(
            &self.history()?.open()?,
            owner,
            case,
            &input.base,
            &input.key,
        )?;
        let plan = composition.render(&original, &bytes)?;
        let preview = text::document(&original, &plan.bytes)?.body().to_owned();
        bounded(&preview)?;
        Ok(ReviewedDraft {
            digest: hash(&plan.bytes),
            composition,
            preview,
            mixed: plan.mixed,
            owner: owner.into(),
            case: case.into(),
        })
    }
    /// Re-render under the original version and verify the bytes actually archived.
    pub fn save_template_edits(
        &self,
        workspace: &WorkspaceCell,
        owner: &str,
        case: &str,
        request: &str,
        draft: ReviewedDraft,
    ) -> Result<String> {
        if draft.owner != owner || draft.case != case {
            return Err(expired());
        }
        let c = draft.composition;
        let id =
            documents::material_id(case, request, &format!("dsh/{}/{}", c.name, draft.digest))?;
        let store = workspace.lock()?;
        let mut db = self.history()?.open()?;
        let tx = db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(super::storage)?;
        let (original, bytes) = original_bytes(&tx, owner, case, &c.base, &c.key)?;
        let plan = c.render(&original, &bytes)?;
        if hash(&plan.bytes) != draft.digest {
            return Err(expired());
        }
        store
            .import_reader_with_id(
                &documents::target(case),
                &c.name,
                &mut plan.bytes.as_slice(),
                &id,
            )
            .map_err(core_error)?;
        let file = store.material_path(&id).map_err(core_error)?;
        if std::fs::read(file).map_err(super::storage)? != plan.bytes {
            return Err(expired());
        }
        Ok(id)
    }
}

pub fn case_summary(workspace: &WorkspaceCell, case: &str) -> Result<String> {
    use crate::model_chat::agent::{CaseReader, Tool};
    let overview = workspace.observe(case, &Tool::Overview, &[])?.text;
    let mut people = Vec::new();
    for offset in (0..100).step_by(10) {
        let page = workspace
            .observe(case, &Tool::Parties { offset }, &[])?
            .text;
        let parsed: Value = serde_json::from_str(&page).map_err(|_| invalid())?;
        for person in parsed["parties"].as_array().ok_or_else(invalid)? {
            people.push(format!(
                "{} · {}",
                arg(person, "relation"),
                arg(person, "name")
            ));
        }
        if parsed["next_offset"].is_null() {
            break;
        }
        if offset == 90 {
            people.push("仅列前 100 位".into())
        }
    }
    fn arg<'a>(p: &'a Value, key: &str) -> &'a str {
        p[key].as_str().unwrap_or("待核实")
    }
    let store = workspace.lock()?;
    let store = &*store;
    let time = case_tools::run(store, case, case_tools::CaseTool::Timeline)?;
    let index = case_tools::run(store, case, case_tools::CaseTool::MaterialIndex)?;
    Ok(format!(
        "{}\n本案当事人\n{}\n{}\n{}",
        overview,
        people.join("\n"),
        time.text,
        index.text
    ))
}
pub fn case_material(store: &hm_core::Store, case: &str, key: &str) -> Result<String> {
    let (name, mime, bytes) = store.read_case_attachment(case, key).map_err(core_error)?;
    let body = if mime.starts_with("text/") {
        String::from_utf8(bytes).map_err(|_| invalid())?
    } else {
        text::document(&name, &bytes)?.body().to_string()
    };
    bounded(&body)?;
    Ok(format!("《{name}》\n{body}"))
}
