use super::*;
use crate::model_chat::{
    actions::{Effect, Policy},
    agent::{
        extensions::{
            Candidate, Capability, Context, Handle, Inspection, InspectionScope, Offer, Proposal,
            Registry,
        },
        Step,
    },
    Disclosure,
};
use serde_json::{json, Value};

const READ: &str = "workspace.read";
const PROPOSE: &str = "workspace.propose";
struct Inspect(Arc<Workspaces>);
struct Propose(Arc<Workspaces>);
pub(super) fn install(reg: &mut Registry, w: Arc<Workspaces>) {
    reg.install(Inspect(w.clone()));
    reg.install(Propose(w));
}
impl Workspaces {
    fn offer(&self, c: &Context<'_>, write: bool, guidance: &str) -> DriverResult<Option<Offer>> {
        let Some(session) = c.session else {
            return Ok(None);
        };
        let key = Key::new(c.owner, c.case, session);
        let map = self.mounts.lock().map_err(|_| changed())?;
        let Some(m) = map.get(&key).filter(|m| !write || m.writable) else {
            return Ok(None);
        };
        Ok(Some(Offer {
            guidance: guidance.into(),
            private: json!({"mount":m.id,"session":session}),
            ..Default::default()
        }))
    }
    fn with_mount<T>(
        &self,
        scope: &InspectionScope,
        data: &Value,
        run: impl FnOnce(&Mount) -> DriverResult<T>,
    ) -> DriverResult<T> {
        let key = Key::new(
            &scope.owner,
            &scope.case,
            data["session"].as_str().ok_or_else(changed)?,
        );
        let map = self.mounts.lock().map_err(|_| changed())?;
        run(map
            .get(&key)
            .filter(|m| data["mount"] == m.id)
            .ok_or_else(changed)?)
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Query {
    path: String,
    #[serde(default)]
    directory: bool,
    #[serde(default)]
    offset: usize,
}
impl Query {
    fn parse(input: &Value) -> DriverResult<(Self, Relative)> {
        let q: Self = serde_json::from_value(input.clone()).map_err(|_| invalid())?;
        let path = Relative::parse(&q.path, q.directory)?;
        Ok((q, path))
    }
}
impl Capability for Inspect {
    fn policy(&self) -> Policy {
        Policy::v1(READ, Effect::Read)
    }
    fn title(&self) -> &'static str {
        "查看会话工作区"
    }
    fn offer(&self, c: &Context<'_>) -> DriverResult<Option<Offer>> {
        self.0.offer(c,false,r#"会话目录 {"tool":"extension","name":"workspace.read","input":{"path":"","directory":true,"offset":0}}。文件用相对路径、directory=false，offset 为字符序号，按用户选定内容核对。"#)
    }
    fn propose(&self, input: &Value, _: &Offer) -> DriverResult<Proposal> {
        let (q, _) = Query::parse(input)?;
        let path = if q.path.is_empty() {
            "根目录"
        } else {
            &q.path
        };
        Ok(Proposal::Inspect {
            target: format!("会话工作区 · {path} · 从 {} 开始", q.offset),
            purpose: "只在本机预览，勾选后才会把相对名称或正文发给当前模型。".into(),
        })
    }
    fn inspect(
        &self,
        scope: &InspectionScope,
        input: &Value,
        offer: &Offer,
    ) -> DriverResult<Inspection> {
        let (q, path) = Query::parse(input)?;
        self.0.with_mount(scope, &offer.private, |m| {
            let mut rows = vec![];
            let summary = if q.directory {
                let list = m.folder.list(&path)?;
                let count = list.entries.len();
                let mut budget = crate::model_chat::sources::SHARE_BYTES;
                for row in list
                    .entries
                    .into_iter()
                    .skip(q.offset)
                    .take(crate::model_chat::sources::MAX_ROWS)
                {
                    let child = path.child(&row.name, row.directory)?;
                    let suffix = if row.directory { "/" } else { "" };
                    let Some(left) = budget.checked_sub(child.as_str().len() + suffix.len() + 1)
                    else {
                        break;
                    };
                    budget = left;
                    rows.push(Candidate {
                        history: None,
                        evidence: None,
                        text: format!("{}{suffix}", child.as_str()),
                        locator: offer.private.clone(),
                    })
                }
                format!(
                    "目录本机可见 {count} 项，跳过 {} 项{}。起点 {}，本页 {} 项",
                    list.skipped,
                    if list.incomplete { "，未列全" } else { "" },
                    q.offset,
                    rows.len()
                )
            } else {
                let text = read(m.folder.as_ref(), &path)?;
                let excerpt: String = text.chars().skip(q.offset).take(1800).collect();
                let id = format!("F{}", Uuid::new_v4().simple());
                let end = q.offset.saturating_add(excerpt.chars().count());
                let summary = format!(
                    "工作区正文 {} 至 {end}，共 {} 字符",
                    q.offset,
                    text.chars().count()
                );
                if excerpt.is_empty() && (q.offset > 0 || !text.is_empty()) {
                    return Err(invalid());
                }
                let mut locator = offer.private.clone();
                locator["file"] =
                    json!({"id":id,"path":q.path,"digest":digest(text),"excerpt":excerpt});
                rows.push(Candidate {
                    history: None,
                    evidence: None,
                    text: format!("{} · 文件凭据 {id}\n{excerpt}", q.path),
                    locator,
                });
                summary
            };
            Ok(Inspection {
                local_scope: Some(m.folder.location().into()),
                summary,
                rows,
                disclosure: Some(if q.directory {
                    Disclosure::Names
                } else {
                    Disclosure::Excerpts
                }),
            })
        })
    }
    fn disclose(
        &self,
        scope: &InspectionScope,
        selected: &[&Candidate],
    ) -> DriverResult<Vec<Handle>> {
        let mut handles = vec![];
        for row in selected {
            self.0.with_mount(scope, &row.locator, |m| {
                let file = &row.locator["file"];
                if let Some(id) = file["id"].as_str() {
                    let path = Relative::parse(file["path"].as_str().ok_or_else(invalid)?, false)?;
                    if digest(read(m.folder.as_ref(), &path)?) != file["digest"] {
                        return Err(changed());
                    }
                    handles.push(Handle {
                        capability: PROPOSE,
                        key: id.to_owned(),
                        value: file.clone(),
                    })
                }
                Ok(())
            })?
        }
        Ok(handles)
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    file: Option<String>,
    path: Option<String>,
    edit: Edit,
}
impl Capability for Propose {
    fn policy(&self) -> Policy {
        Policy::v1(PROPOSE, Effect::Propose)
    }
    fn title(&self) -> &'static str {
        "提出工作区变更"
    }
    fn offer(&self, c: &Context<'_>) -> DriverResult<Option<Offer>> {
        self.0.offer(c,true,r#"只拟变更，用户复核后才写入。{"tool":"extension","name":"workspace.propose","input":{"file":"F开头的本轮文件凭据","edit":{"kind":"patch","find":"获准的唯一原文","replace":"替换文字"}}}。移到已有目录用 move 加 destination，移除用 delete。新建用 path 替代 file，edit 为 {"kind":"create","text":"全文"}。仅相对路径，使用 / 分隔。"#)
    }
    fn propose(&self, input: &Value, offer: &Offer) -> DriverResult<Proposal> {
        let i: Input = serde_json::from_value(input.clone()).map_err(|_| invalid())?;
        let (path, version) = match (&i.edit, i.file, i.path) {
            (Edit::Create { .. }, None, Some(path)) => (path, None),
            (Edit::Patch { .. } | Edit::Move { .. } | Edit::Delete, Some(file), None)
                if file.starts_with('F') =>
            {
                let entry = &offer.private[&file];
                if let Edit::Patch { find, .. } = &i.edit {
                    if !entry["excerpt"].as_str().is_some_and(|s| s.contains(find)) {
                        return Err(denied());
                    }
                }
                (
                    entry["path"].as_str().ok_or_else(denied)?.to_owned(),
                    Some(entry["digest"].as_str().ok_or_else(denied)?.to_owned()),
                )
            }
            _ => return Err(denied()),
        };
        let change = Change {
            path,
            edit: i.edit,
            digest: version,
        };
        change.check()?;
        let mount = offer.private["mount"]
            .as_str()
            .ok_or_else(changed)?
            .to_owned();
        Ok(Proposal::Draft(Box::new(Step {
            label: "工作区变更".into(),
            detail: format!(
                "已拟好《{}》的变更。请核对差异，确认后才会写入。",
                change.path
            ),
            workspace: Some(Draft { mount, change }),
            ..Default::default()
        })))
    }
}
