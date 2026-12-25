//! The SDK owns execution. Anjian exposes its case data and material archive.
use super::{closed, error, outputs, Host, Result};
use hm_application::model_chat::resources::harness;
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::Manager;
use tokio::sync::oneshot;
use uuid::Uuid;

fn arg<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    v[k].as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| error("research_arguments_invalid"))
}
impl Host {
    pub(super) async fn review(&self, call: &str, kind: &str, detail: Value) -> Result<Value> {
        self.verify()?;
        if let Some(answer) = super::im::review_owner(self, call, kind, &detail).await? {
            self.verify()?;
            return Ok(answer);
        }
        let (tx, rx) = oneshot::channel();
        let id = Uuid::new_v4().to_string();
        self.pending.lock().map_err(closed)?.insert(id.clone(), tx);
        self.event(json!({"type":"ask","id":id,"kind":kind,"detail":detail,"call":call}));
        let answer = rx.await.map_err(closed)?;
        self.event(json!({"type":"settled","id":id}));
        self.verify()?;
        if answer["allow"] != true {
            return Err(error(if kind == "delivery" {
                "用户已取消发送，不要重试或改用其他渠道。"
            } else if kind == "filing" {
                "用户已取消，未新建案件或写入材料"
            } else if kind == "archive" {
                "用户已取消归档，未写入案件材料"
            } else {
                "用户未授权提供本次数据"
            }));
        }
        Ok(answer)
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
            .map_err(|_| error("model_thread_changed"))?
            .item
            .title)
    }
    fn summary(&self) -> Result<String> {
        harness::case_summary(&self.window.state::<crate::AppState>().0, &self.case)
    }
    async fn workspace_query(&self, id: &str, args: Value) -> Result<Value> {
        let request: harness::WorkspaceQuery =
            serde_json::from_value(args).map_err(|_| error("research_arguments_invalid"))?;
        let read = || request.read(&self.window.state::<crate::AppState>().0, &self.case);
        let data = read()?;
        let count = data["rows"].as_array().map_or(0, Vec::len);
        self.review(
            id,
            "provide",
            json!({
                "title": format!("提供{}给当前模型？（{} 项）",request.label(),count),
                "text": serde_json::to_string_pretty(&data).map_err(closed)?,
            }),
        )
        .await?;
        if read()? != data {
            return Err(error("agent_source_changed"));
        }
        Ok(data)
    }
    async fn archive_material(self: &Arc<Self>, id: &str, path: &str) -> Result<Value> {
        let title = self.case_title()?;
        let root = self.cwd.clone();
        let path = path.to_owned();
        let file = tauri::async_runtime::spawn_blocking(move || outputs::inspect(&root, &path))
            .await
            .map_err(closed)??;
        self.review(
            id,
            "archive",
            json!({
                "title": format!("将《{}》归入「{title}」的材料？", file.name),
                "text": format!("会话工作区 / {}\n{} 字节", file.path, file.size),
                "note": "保存一份副本，保留会话原文件，不覆盖已有材料。",
            }),
        )
        .await?;
        let host = self.clone();
        tauri::async_runtime::spawn_blocking(move || {
            host.verify()?;
            let mut receipt = outputs::save(
                &host.window,
                &host.case,
                &host.owner,
                &title,
                &host.cwd,
                &file,
            )?;
            // The material is already committed. A history write failure must
            // not cause the model to retry a successful archive.
            if super::append_entry(&host.history, &receipt).is_err() {
                receipt["historyWarning"] = json!(true);
                receipt["text"] = json!(format!(
                    "{}（未能写入会话记录）",
                    receipt["text"].as_str().unwrap_or_default()
                ));
            }
            host.verify()?;
            let result = json!({
                "archived": true,
                "material": receipt["material"],
                "name": receipt["archivedName"],
                "destination": "当前案件 / 材料",
                "display": if host.im_dir.is_some() {"可在案笺当前案件的材料中查看"} else {"已提供归档材料卡片，可直接打开"},
            });
            host.event(receipt);
            Ok(result)
        })
        .await
        .map_err(closed)?
    }
    pub(super) async fn tool(self: &Arc<Self>, id: &str, name: &str, args: Value) -> Result<Value> {
        self.verify()?;
        if self.im_dir.is_some()
            && name != "features"
            && (self.case == Uuid::nil().to_string()
                || !matches!(
                    name,
                    "workspace" | "case_context" | "case_material" | "archive_material"
                )
                || args["area"] == "cases"
                || args.get("case_id").is_some_and(|v| v != &self.case))
        {
            return Err(error("机器人仅能请求当前关联案件的资料"));
        }
        let case = &self.case;
        let value = match name {
            "im_send" => {
                super::im::deliver(
                    self,
                    id,
                    arg(&args, "text")?,
                    args["channel"].as_str().unwrap_or_default(),
                )
                .await?
            }
            "features" => json!({
                "case_attached": case != &Uuid::nil().to_string(),
                "navigation": harness::feature_map(),
            }),
            "workspace" => self.workspace_query(id, args).await?,
            "create_case" => self.file_case(id, true, args).await?,
            "archive_material" => {
                let path = arg(&args, "path")?;
                // Keep the single-output receipt linked to its conversation file.
                let candidate = self.cwd.join(path);
                if args.as_object().is_some_and(|o| o.len() == 1)
                    && candidate.starts_with(&self.cwd)
                    && !candidate.is_dir()
                    && self.case != Uuid::nil().to_string()
                {
                    self.archive_material(id, path).await?
                } else {
                    self.file_case(id, false, args).await?
                }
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
                let files =
                    harness::material_choices(&self.window.state::<crate::AppState>().0, case)?;
                if !files.iter().any(harness::MaterialChoice::available) {
                    return Err(error("当前案件没有可选文件"));
                }
                let rows = files
                    .iter()
                    .map(|f| json!({"key":f.key,"name":f.name,"available":f.available()}))
                    .collect::<Vec<_>>();
                let answer = if super::im::trusted_material(self, id).await {
                    json!({"key":harness::unique_material(&files,arg(&args,"name")?)?})
                } else {
                    self.review(id,"material",json!({"title":format!("选择「{title}」的材料"),
                    "note":format!("{}\n助手可用 {} 读取或编辑所选文件的副本。案卷原件保留。",arg(&args,"purpose")?,self.route.model),
                    "rows":rows})).await?
                };
                let key = arg(&answer, "key")?;
                let selected = files
                    .into_iter()
                    .find(|f| f.key == key && f.available())
                    .ok_or_else(|| error("agent_source_changed"))?;
                let host = self.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    host.verify()?;
                    let pin=selected.pin(&host.window.state::<crate::AppState>().0,&host.case)?;
                    let (folder,path)=outputs::stage_material(&host,&pin)?;
                    let _=folder.keep();
                    Ok::<_,super::DriverError>(json!({"path":dunce::simplified(&path),"name":pin.name,"working_copy":true}))
                }).await.map_err(closed)??
            }
            _ => return Err(error("research_arguments_invalid")),
        };
        self.verify()?;
        Ok(value)
    }
}
