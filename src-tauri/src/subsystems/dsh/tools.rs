//! Anjian MCP adapter. A model can request a review, but only the local
//! window can reply. Confirmation is scoped to this exact pending call.
use super::{closed, error, Host, Result};
use hm_application::model_chat::{
    resources::{
        harness::{self, Skill},
        Request, ResultView,
    },
    ModelChat,
};
use serde_json::{json, Value};
use std::{fs, io::Write, sync::Arc};
use tauri::Manager;
use tokio::sync::oneshot;
use uuid::Uuid;

fn invalid() -> super::DriverError {
    error("agent_skill_invalid")
}
fn arg<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    v[k].as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(invalid)
}
impl Host {
    async fn review(&self, call: &str, kind: &str, detail: Value) -> Result<Value> {
        self.verify()?;
        let (tx, rx) = oneshot::channel();
        let id = Uuid::new_v4().to_string();
        self.pending.lock().map_err(closed)?.insert(id.clone(), tx);
        self.event(json!({"type":"ask","id":id,"kind":kind,"detail":detail,"call":call}));
        let answer = rx.await.map_err(closed)?;
        self.event(json!({"type":"settled","id":id}));
        self.verify()?;
        if answer["allow"] != true {
            return Err(error("用户已拒绝本次操作，不要再次请求相同操作"));
        }
        Ok(answer)
    }
    fn resources(&self, request: Request) -> Result<ResultView> {
        self.window
            .state::<ModelChat>()
            .resources(&self.owner, &self.case, request, || self.verify())
    }
    fn case_title(&self) -> Result<String> {
        if self.case == Uuid::nil().to_string() {
            return Err(error("当前是独立对话，请先进入目标案件"));
        }
        Ok(self
            .window
            .state::<crate::AppState>()
            .0
            .lock()?
            .case_header(&self.case)
            .map_err(|_| invalid())?
            .item
            .title)
    }
    async fn collect(self: &Arc<Self>, id: &str, args: &Value) -> Result<Value> {
        let title = arg(args, "title")?.trim();
        let location = args["location"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.trim().to_owned());
        let existing = args["library"].as_str().filter(|s| !s.is_empty());
        let cache = serde_json::to_string(&(&location, existing)).map_err(closed)?;
        if let Some(saved) = self
            .collections
            .lock()
            .map_err(closed)?
            .get(&cache)
            .cloned()
        {
            return Ok(saved);
        }
        let chat = self.window.state::<ModelChat>();
        let library = existing
            .map(|l| chat.library_base(&self.owner, &self.case, l))
            .transpose()?;
        if let Some(path) = &location {
            self.review(id,"permission",json!({"title":"允许在本机查找可复用的文件吗？","text":path,"note":"只在本机筛选、查重。下一步由你选择底本，未选文件不会提供给模型。","confirm":"开始查找"})).await?;
        }
        let session = Uuid::new_v4().to_string();
        let step = self.clone();
        let scan = Request::Scan {
            session: session.clone(),
            location,
        };
        self.event(json!({"type":"phase","text":"正在本机查找并去重…"}));
        let list = tauri::async_runtime::spawn_blocking(move || step.resources(scan))
            .await
            .map_err(closed)??;
        let result=async {
            let ResultView::List{rows,skipped,duplicates,incomplete}=list else{return Err(error("用户取消了目录选择，请停止查找"))};
            if rows.is_empty(){return Err(error("此目录没有可选底本，请核对目录或换用可读文档"))}
            let selection=self.review(id,"templates",json!({"title":"哪些文件要作为模板？","library":title,"existing":existing.is_some(),"rows":rows,"session":session,"skipped":skipped,"duplicates":duplicates,"incomplete":incomplete})).await?;
            let keys=serde_json::from_value(selection["keys"].clone()).map_err(|_|invalid())?;
            let title=if existing.is_some(){title.to_owned()}else{arg(&selection,"title")?.to_owned()};
            let step=self.clone();
            let save=Request::Save{title,library,draft:None,session:session.clone(),request:None,keys,personal:true};
            let result=tauri::async_runtime::spawn_blocking(move||step.resources(save)).await.map_err(closed)??;
            let ResultView::Saved{base,count,..}=result else{return Err(invalid())};
            let out=chat.template_catalog(&self.owner,&self.case,Some(&base.id))?;
            self.collections.lock().map_err(closed)?.insert(cache,out.clone());
            self.record(json!({"type":"entry","kind":"receipt","text":format!("已保存 {count} 份底本到个人模板库"),"library":base.id}))?;
            Ok(out)
        }.await;
        let _ = self.resources(Request::Close { session });
        result
    }
    async fn skill(&self, id: &str, args: Value) -> Result<Value> {
        let skill: Skill = serde_json::from_value(args).map_err(|_| invalid())?;
        let md = skill.markdown()?;
        let chat = self.window.state::<ModelChat>();
        let binding = skill
            .library
            .as_ref()
            .map(|l| chat.library_base(&self.owner, &self.case, l))
            .transpose()?;
        let dir = self.home.join("skills").join(&skill.slug);
        let path = dir.join("SKILL.md");
        if let Ok(previous) = fs::read_to_string(&path) {
            if previous == md {
                return Ok(json!({"skill":skill.slug,"saved":true}));
            }
            return Err(error("存在同名技能，请先询问用户是否另存为新名称"));
        }
        self.review(
            id,
            "permission",
            json!({"title":format!("保存技能「{}」？",skill.slug),"text":md,
            "note":"保存在本机，当前账户的新会话和其他案件均可使用。","confirm":"保存技能"}),
        )
        .await?;
        if let Some(b) = binding {
            if chat.library_base(&self.owner, &self.case, &b.id)? != b {
                return Err(error("agent_source_changed"));
            }
        }
        fs::create_dir_all(&dir).map_err(|_| invalid())?;
        let mut temp = tempfile::NamedTempFile::new_in(&dir).map_err(closed)?;
        temp.write_all(md.as_bytes()).map_err(closed)?;
        self.verify()?;
        temp.persist_noclobber(&path)
            .map_err(|_| error("agent_source_changed"))?;
        if fs::read_to_string(&path).map_err(closed)? != md {
            return Err(error("agent_source_changed"));
        }
        self.record(json!({"type":"entry","kind":"receipt","text":format!("已保存技能「{}」",skill.slug),"skill":skill.slug}))?;
        Ok(json!({"saved":true,"skill":skill.slug,"library":skill.library}))
    }
    fn material(&self, key: &str) -> Result<String> {
        harness::case_material(
            &*self.window.state::<crate::AppState>().0.lock()?,
            &self.case,
            key,
        )
    }
    fn summary(&self) -> Result<String> {
        harness::case_summary(&self.window.state::<crate::AppState>().0, &self.case)
    }
    pub(super) async fn tool(self: &Arc<Self>, id: &str, name: &str, args: Value) -> Result<Value> {
        self.verify()?;
        let chat = self.window.state::<ModelChat>();
        let (owner, case) = (&self.owner, &self.case);
        let value = match name {
            "features" => {
                serde_json::from_str(include_str!("../../../../docs/assistant-capabilities.json"))
                    .map_err(|_| invalid())?
            }
            "case_context" => {
                self.case_title()?;
                let text = self.summary()?;
                self.review(
                    id,
                    "provide",
                    json!({"title":"提供本案摘要给当前模型？","text":text}),
                )
                .await?;
                if self.summary()? != text {
                    return Err(error("agent_source_changed"));
                }
                json!({"text":text})
            }
            "case_material" => {
                let title = self.case_title()?;
                let files = self
                    .window
                    .state::<crate::AppState>()
                    .0
                    .lock()?
                    .case_files(case)
                    .map_err(|_| invalid())?
                    .into_iter()
                    .map(|f| json!({"key":f.id,"name":f.name}))
                    .collect::<Vec<_>>();
                if files.is_empty() {
                    return Err(error("当前案件没有可读材料"));
                }
                let answer=self.review(id,"material",json!({"title":format!("选择「{title}」的材料"),"note":args["purpose"],"rows":files})).await?;
                let key = arg(&answer, "key")?;
                let text = self.material(key)?;
                self.review(
                    id,
                    "provide",
                    json!({"title":"将选定的本案材料提供给当前模型？","text":text}),
                )
                .await?;
                if self.material(key)? != text {
                    return Err(error("agent_source_changed"));
                }
                json!({"text":text})
            }
            "template_library" => {
                let library = args["library"].as_str().filter(|s| !s.is_empty());
                let out = chat.template_catalog(owner, case, library)?;
                if !self
                    .collections
                    .lock()
                    .map_err(closed)?
                    .values()
                    .any(|s| s == &out)
                {
                    let files = out["files"]
                        .as_array()
                        .or_else(|| out["libraries"].as_array())
                        .ok_or_else(invalid)?;
                    if !files.is_empty() {
                        let names = files
                            .iter()
                            .filter_map(|f| f["name"].as_str().or_else(|| f["title"].as_str()))
                            .collect::<Vec<_>>()
                            .join("\n");
                        self.review(id,"permission",json!({"title":"允许模型查看这些名称吗？","text":names,"note":"只提供名称及模板标识。读取正文时会单独询问。","confirm":"提供名称"})).await?;
                        if chat.template_catalog(owner, case, library)? != out {
                            return Err(error("agent_source_changed"));
                        }
                    }
                    self.collections
                        .lock()
                        .map_err(closed)?
                        .insert(format!("catalog/{library:?}"), out.clone());
                }
                out
            }
            "select_templates" => self.collect(id, &args).await?,
            "save_skill" => self.skill(id, args).await?,
            "read_template" => {
                let (lib, key) = (arg(&args, "library")?, arg(&args, "key")?);
                let doc = chat.template(owner, case, lib, key)?;
                self.review(
                    id,
                    "provide",
                    json!({"title":"将这份底本提供给当前模型起草新文件？","text":doc.text}),
                )
                .await?;
                let current = chat.template(owner, case, lib, key)?;
                if current != doc {
                    return Err(error("agent_source_changed"));
                }
                let ref_id = Uuid::new_v4().to_string();
                let result = json!({"reference":ref_id,"text":doc.text});
                self.references.lock().map_err(closed)?.insert(ref_id, doc);
                result
            }
            "draft_document" => {
                let title = self.case_title()?;
                let input = self
                    .references
                    .lock()
                    .map_err(closed)?
                    .get(arg(&args, "reference")?)
                    .cloned()
                    .ok_or_else(|| error("请先使用 read_template 获取本次引用"))?;
                let file = arg(&args, "name")?.to_owned();
                let changes =
                    serde_json::from_value(args["changes"].clone()).map_err(|_| invalid())?;
                let draft =
                    chat.preview_template_edits(owner, case, &input, file.clone(), changes)?;
                self.review(id,"permission",json!({"title":format!("将「{file}」保存到「{title}」？"),"text":draft.preview,
                    "note":if draft.mixed.is_empty(){"以下为新文件正文。请核对旧案信息及待填字段，原底本保持不变。"}else{"部分替换跨越不同文字格式，请核对排版及旧案信息。原底本保持不变。"},
                    "confirm":"另存为本案材料"})).await?;
                let material = chat.save_template_edits(
                    &self.window.state::<crate::AppState>().0,
                    owner,
                    case,
                    id,
                    draft,
                )?;
                self.record(json!({"type":"entry","kind":"receipt","text":format!("已保存到本案 · {file}"),"material":material}))?;
                json!({"material":material,"name":file})
            }
            _ => return Err(invalid()),
        };
        self.verify()?;
        Ok(value)
    }
}
