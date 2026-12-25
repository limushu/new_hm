//! Application data and confirmed document imports for the desktop assistant.
pub mod artifact;
pub mod filing;
use super::{err, expired};
use crate::{
    errors::core_error,
    model_chat::{
        agent::capabilities, attachments, case_tools, originals, workspace::Relative, FileRef,
    },
    workspace::WorkspaceCell,
};
use hm_runtime::platform::DriverResult as Result;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// Share the application guide, excluding commands and behaviours of the older chat UI.
pub fn feature_map() -> Value {
    let mut entries = capabilities::directory()
        .iter()
        .filter_map(|[id, name, path, note]| match *id {
            "skills" => Some(json!([
                id,
                "技能",
                "案件助手 → 技能，或输入 /",
                "按名称和用途查找已安装的技能。"
            ])),
            "commands" => Some(json!([
                id,
                "会话指令",
                "案件助手 → 输入 /",
                "可查看目标、计划、权限、模型等入口。"
            ])),
            "permissions" => Some(json!([
                id,
                "权限",
                "案件助手 → 输入框下方的权限菜单",
                "仅可查看、工作区内修改、完全权限。案卷资料按账户与案件授权。"
            ])),
            "chat" => Some(json!([
                id,
                name,
                path,
                "工作区按案件组织会话，独立对话不关联案件。"
            ])),
            "references" => Some(json!([
                id,
                "引用材料",
                "案件助手 → 案卷或输入 @",
                "引用案卷材料时，@ 路径指向可编辑的文件副本。可直接使用文件工具，案卷原件独立保存。"
            ])),
            "register" => Some(json!([
                id,
                "案件索引",
                "工作区",
                "按名称查询案件及 case_id。create_case 可新建案件，archive_material 可指定目标案件。"
            ])),
            "materials" => Some(json!([
                id,
                name,
                path,
                "archive_material 复制文件或目录到目标案件材料，本案可省略 case_id。create_case 也可同时复制材料。"
            ])),
            "history" => Some(json!([
                id,
                "历史会话",
                "案件助手 → 工作区",
                "按案件或独立对话查找历史会话。"
            ])),
            "models" => Some(json!([id, name, path, "会话使用当前选择的模型连接。"])),
            "wechat" => Some(json!([id, "定时微信提醒", path, "自动化任务投递给本人，需预先授权。"])),
            "memory" | "evidence" | "word" | "context" | "research" | "sources" => None,
            _ => Some(json!([id, name, path, note])),
        })
        .collect::<Vec<_>>();
    entries.push(json!([
        "im", "IM 机器人、微信、飞书等即时消息", "案件助手 → 本案会话或案件工作区 → IM 机器人",
        "桌面会话即时发消息用 mcp__anjian__im_send，提供 text 和可选 channel。收件人、绑定及确认均在案笺操作，无需复制参数。"
    ]));
    Value::Array(entries)
}

fn invalid() -> hm_runtime::platform::DriverError {
    err("research_arguments_invalid")
}
fn bounded(s: &str) -> Result<()> {
    if s.trim().is_empty() || s.chars().count() > 100_000 {
        return Err(err("agent_source_budget"));
    }
    Ok(())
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

/// A query is scoped by the authenticated host. A caller cannot supply another case ID.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceQuery {
    area: Area,
    #[serde(default)]
    query: String,
    #[serde(default)]
    offset: usize,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Area {
    Cases,
    Overview,
    Parties,
    Timeline,
    Tasks,
    Schedule,
    Fees,
    Records,
    Materials,
}

impl WorkspaceQuery {
    pub fn label(&self) -> &'static str {
        match self.area {
            Area::Cases => "案件名称索引",
            Area::Overview => "本案概况",
            Area::Parties => "本案当事人",
            Area::Timeline => "本案时间线",
            Area::Tasks => "本案未完成待办",
            Area::Schedule => "本案日程",
            Area::Fees => "本案费用",
            Area::Records => "本案工作记录",
            Area::Materials => "本案材料目录",
        }
    }

    // Only the page returned by this method is eligible for disclosure. Never send raw
    // Workspace, material IDs, contact cards, unrelated proceedings or retired rows.
    pub fn read(&self, workspace: &WorkspaceCell, case: &str) -> Result<Value> {
        use crate::model_chat::agent::{CaseReader, Tool};
        use Area::*;
        let needle = self.query.trim().to_lowercase();
        let offset = self.offset;
        if needle.chars().count() > 160
            || (!needle.is_empty() && !matches!(self.area, Cases | Materials))
            || offset > i64::MAX as usize
        {
            return Err(err("research_arguments_invalid"));
        }
        if !matches!(self.area, Cases) && case == uuid::Uuid::nil().to_string() {
            return Err(err("当前是独立对话，请先在会话中关联目标案件"));
        }
        let data = match self.area {
            Cases => page(
                workspace
                    .lock()?
                    .case_index()
                    .map_err(core_error)?
                    .into_iter()
                    .filter(|(_, title)| title.to_lowercase().contains(&needle))
                    .map(|(id, title)| json!({"case_id":id,"title":title})),
                offset,
            ),
            Overview => {
                let overview = workspace.observe(case, &Tool::Overview, &[])?.text;
                page(std::iter::once(json!(overview)), offset)
            }
            Parties => {
                let text = workspace
                    .observe(case, &Tool::Parties { offset }, &[])?
                    .text;
                let mut parties: Value = serde_json::from_str(&text).map_err(|_| invalid())?;
                json!({"rows":parties["parties"].take(),"next_offset":parties["next_offset"]})
            }
            _ => {
                let store = workspace.lock()?;
                store.case_header(case).map_err(core_error)?;
                match self.area {
                    Tasks => {
                        let pending = store.case_pending_tasks(case, offset).map_err(core_error)?;
                        let rows = pending.tasks.into_iter().map(|t| json!({
                            "title":t.title, "planned_date":t.due
                        })).collect::<Vec<_>>();
                        json!({"rows":rows, "next_offset":pending.next_offset})
                    }
                    Materials => page(
                        store.case_files(case).map_err(core_error)?.into_iter()
                            .filter(|f|f.name.to_lowercase().contains(&needle))
                            .map(|f|json!({"name":f.name,"size_bytes":f.size})), offset
                    ),
                    Timeline => page(
                        store.case_events().map_err(core_error)?.into_iter()
                            .filter(|e|e.case_id == case)
                            .map(|e|json!({"date":e.event_date,"title":e.title,"kind":e.kind,"notes":e.notes})), offset
                    ),
                    Schedule => page(
                        store.workspace().map_err(core_error)?.calendar_events.into_iter()
                            .filter(|e|e.case_id.as_deref() == Some(case))
                            .map(|e|json!({"title":e.title, "start_date":e.start_date, "start_time":e.start_time,
                                "end_date":e.end_date,"end_time":e.end_time,"location":e.location,"reminder_minutes":e.reminder_minutes})), offset
                    ),
                    Records => page(
                        store.workspace().map_err(core_error)?.work_records.into_iter()
                            .filter(|r|r.case_id == case)
                            .map(|r|json!({"created_at":r.created_at,"body":r.body})), offset
                    ),
                    Fees => {
                        let scoped = store.workspace().map_err(core_error)?;
                        let agreement = scoped.case_details.into_iter()
                            .filter(|d|d.case_id==case && scoped.confirmed_fee_cases.iter().any(|id| id==case))
                            .map(|d|json!({"type":"agreement","amount_cents":d.agreed_fee_cents}));
                        let plans = scoped.fee_plans.into_iter().filter(|p|p.case_id==case)
                            .map(|p|json!({"type":"plan","title":p.title,"amount_cents":p.amount_cents,
                                "due_date":p.due_date,"condition":p.condition,"ready":p.ready}));
                        let ledger = scoped.ledger_entries.into_iter().filter(|e|e.case_id==case)
                            .map(|e|json!({"type":"ledger","kind":e.kind,"amount_cents":e.amount_cents,
                                "date":e.entry_date,"category":e.category,"reimbursement":e.reimbursement}));
                        page(agreement.chain(plans).chain(ledger),offset)
                    }
                    Cases | Overview | Parties => unreachable!(),
                }
            }
        };
        let result = json!({"area":self.area,"offset":offset,"rows":data["rows"],"next_offset":data["next_offset"]});
        bounded(&result.to_string())?;
        Ok(result)
    }
}

fn page(items: impl Iterator<Item = Value>, offset: usize) -> Value {
    const CHUNK: usize = 10;
    let mut rows = items.skip(offset).take(CHUNK + 1).collect::<Vec<_>>();
    let next = (rows.len() > CHUNK).then(|| offset.saturating_add(CHUNK));
    rows.truncate(CHUNK);
    json!({"rows":rows, "next_offset":next})
}

/// Applies only after the driver has verified a local, case-scoped owner grant.
/// Other operations still require interaction on the device.
#[derive(Debug, PartialEq, Eq)]
pub enum OwnerReview {
    Read,
    Material,
    Confirm,
    Desktop,
}

pub fn owner_review(kind: &str) -> OwnerReview {
    match kind {
        "provide" => OwnerReview::Read,
        "material" => OwnerReview::Material,
        "archive" | "filing" => OwnerReview::Confirm,
        _ => OwnerReview::Desktop,
    }
}

/// Do not disclose internal file IDs or let a remote caller select by path,
/// substring or list position. Reuse the pinned copy path used on desktop.
pub fn unique_material<'a>(files: &'a [MaterialChoice], name: &str) -> Result<&'a str> {
    let mut matching = files.iter().filter(|f| f.name == name);
    let file = matching
        .next()
        .filter(|f| f.available())
        .ok_or_else(|| err("未找到可用的同名材料，请核对本案材料目录中的完整文件名"))?;
    if matching.next().is_some() {
        return Err(err("本案有多份同名材料，请在电脑上区分文件名后再试"));
    }
    Ok(&file.key)
}

/// Lightweight local list. No document is extracted before selection.
pub struct MaterialChoice {
    pub key: String,
    pub name: String,
    stamp: Option<(u64, std::time::SystemTime)>,
}

fn stamp(store: &hm_core::Store, key: &str) -> Option<(u64, std::time::SystemTime)> {
    let meta = store.material_path(key).ok()?.metadata().ok()?;
    Some((meta.len(), meta.modified().ok()?))
}

pub fn material_choices(workspace: &WorkspaceCell, case: &str) -> Result<Vec<MaterialChoice>> {
    let store = workspace.lock()?;
    Ok(store
        .case_files(case)
        .map_err(core_error)?
        .into_iter()
        .map(|f| MaterialChoice {
            stamp: stamp(&store, &f.id),
            key: f.id,
            name: f.name,
        })
        .collect())
}

impl MaterialChoice {
    pub fn available(&self) -> bool {
        self.stamp.is_some() && check_filename(&self.name).is_ok()
    }
    pub fn pin(&self, workspace: &WorkspaceCell, case: &str) -> Result<FileRef> {
        if !self.available() || stamp(&*workspace.lock()?, &self.key) != self.stamp {
            return Err(expired());
        }
        let pin = pin_material(workspace, case, &self.key)?;
        if pin.name != self.name || stamp(&*workspace.lock()?, &self.key) != self.stamp {
            return Err(expired());
        }
        Ok(pin)
    }
}

fn check_filename(name: &str) -> Result<()> {
    Relative::parse("", true)?.child(name, true)?;
    artifact::check_document(name)
}

/// A reference pins exact archive bytes. It does not run an extractor or an upload.
pub fn pin_material(workspace: &WorkspaceCell, case: &str, key: &str) -> Result<FileRef> {
    use attachments::CaseFiles;
    let (name, file) = workspace.case_file(case, key)?;
    check_filename(&name)?;
    let size = file.metadata()?.len();
    if size == 0 {
        return Err(err("research_attachment_empty"));
    }
    let digest = artifact::digest(&file, size, None)?;
    Ok(FileRef {
        id: key.into(),
        mime: originals::mime(&name)
            .unwrap_or("application/octet-stream")
            .into(),
        size: usize::try_from(size).map_err(|_| err("agent_artifact_too_large"))?,
        name,
        digest,
    })
}

/// The driver supplies a new private destination. Verify the copied bytes and
/// live case membership before making its path available to the session.
pub fn copy_material(
    workspace: &WorkspaceCell,
    case: &str,
    pin: &FileRef,
    output: &mut std::fs::File,
) -> Result<()> {
    use attachments::CaseFiles;
    use std::io::{Read, Seek};
    let (name, source) = workspace.case_file(case, &pin.id)?;
    check_filename(&name)?;
    let size = source.metadata()?.len();
    if name != pin.name || size != pin.size as u64 || size == 0 || size == u64::MAX {
        return Err(err("research_attachment_changed"));
    }
    if std::io::copy(&mut source.take(size + 1), output)? != size {
        return Err(err("research_attachment_changed"));
    }
    output.sync_all()?;
    output.rewind()?;
    if artifact::digest(output, size, None)? != pin.digest {
        return Err(err("research_attachment_changed"));
    }
    pin.verify_current(&pin_material(workspace, case, &pin.id)?)
}

#[cfg(test)]
mod owner_tests {
    use super::*;

    #[test]
    fn case_access_never_approves_writes_or_ambiguous_materials() {
        assert_eq!(owner_review("provide"), OwnerReview::Read);
        for action in ["archive", "filing"] {
            assert_eq!(owner_review(action), OwnerReview::Confirm);
        }
        for action in ["delivery", "create_case", "delete", ""] {
            assert_eq!(owner_review(action), OwnerReview::Desktop);
        }
        let file = |key: &str| MaterialChoice {
            key: key.to_owned(),
            name: "合同.docx".to_owned(),
            stamp: Some((1, std::time::SystemTime::UNIX_EPOCH)),
        };
        let mut files = vec![file("1")];
        assert_eq!(unique_material(&files, "合同.docx").unwrap(), "1");
        for input in ["合同", "../合同.docx", "1", ""] {
            assert!(unique_material(&files, input).is_err());
        }
        files.push(file("2"));
        assert!(unique_material(&files, "合同.docx").is_err());
        files[0].stamp = None;
        assert!(unique_material(&files[..1], "合同.docx").is_err());
    }
}
