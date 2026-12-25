//! Native file handles and the one-shot confirmation for case filing.
//! Only a receipt crosses the MCP boundary. The host remains bound to its original case.
use super::{closed, error, outputs::Root, Host, Result};
use hm_application::model_chat::resources::harness::filing::{self, Batch, Destination};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    path::{Component, Path, PathBuf, Prefix},
    sync::Arc,
};
use tauri::Manager;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Create {
    title: String,
    case_type: Option<String>,
    path: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Archive {
    case_id: Option<String>,
    path: String,
}

struct Source {
    guard: Root,
    display: String,
    batch: Batch,
}
impl Source {
    fn inspect(cwd: &Path, input: &str) -> Result<Self> {
        let invalid = || error("请提供本地文件或目录的完整路径，或会话工作区内的相对路径");
        if input.trim().is_empty() || input.chars().any(char::is_control) {
            return Err(invalid());
        }
        let raw = PathBuf::from(input);
        if raw.components().any(|p| matches!(p, Component::ParentDir)) {
            return Err(invalid());
        }
        let path = if raw.is_absolute() {
            // Do not implicitly access network shares, device paths or other streams.
            if !matches!(raw.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(),Prefix::Disk(_)))
            {
                return Err(invalid());
            }
            raw
        } else {
            if raw.has_root()
                || !raw
                    .components()
                    .all(|p| matches!(p, Component::Normal(_) | Component::CurDir))
            {
                return Err(invalid());
            }
            cwd.join(raw)
        };
        if path.file_name().is_none()
            || path
                .components()
                .any(|c| matches!(c,Component::Normal(n) if n.to_string_lossy().contains(':')))
        {
            return Err(invalid());
        }
        let parent = path.parent().ok_or_else(invalid)?;
        let parent_guard = Root::pin(parent)?;
        let meta =
            std::fs::symlink_metadata(&path).map_err(|_| error("未找到可归档的本地文件或目录"))?;
        let (root, guard, single) = if meta.is_dir() {
            (path.as_path(), Root::pin(&path)?, None)
        } else if meta.is_file() {
            (
                parent,
                parent_guard,
                Some(
                    path.file_name()
                        .and_then(|n| n.to_str())
                        .ok_or_else(invalid)?
                        .to_owned(),
                ),
            )
        } else {
            return Err(invalid());
        };
        let batch = Batch::inspect(root, single, &|file| guard.check(file))?;
        Ok(Self {
            guard,
            display: dunce::simplified(&path).to_string_lossy().into_owned(),
            batch,
        })
    }
}

impl Host {
    pub(super) async fn file_case(
        self: &Arc<Self>,
        id: &str,
        create: bool,
        args: Value,
    ) -> Result<Value> {
        let invalid = |_| error("research_arguments_invalid");
        let workspace = &self.window.state::<crate::AppState>().0;
        let (dest, path) = if create {
            let req: Create = serde_json::from_value(args).map_err(invalid)?;
            (
                Destination::new_case(
                    workspace,
                    &req.title,
                    req.case_type.as_deref().unwrap_or("civil"),
                )?,
                req.path,
            )
        } else {
            let req: Archive = serde_json::from_value(args).map_err(invalid)?;
            (
                Destination::existing(workspace, req.case_id.as_deref().unwrap_or(&self.case))?,
                Some(req.path),
            )
        };
        let cwd = self.cwd.clone();
        let source = tauri::async_runtime::spawn_blocking(move || {
            path.map(|p| Source::inspect(&cwd, &p)).transpose()
        })
        .await
        .map_err(closed)??;
        let title = dest.title();
        let count = source.as_ref().map_or(0, |s| s.batch.files().len());
        let (heading, action) = match (create, count) {
            (true, 0) => (format!("新建案件「{title}」？"), "新建案件"),
            (true, _) => (
                format!("新建案件「{title}」并归档 {count} 份材料？"),
                "新建并归档",
            ),
            _ => (
                format!("将 {count} 份文件归入「{title}」的材料？"),
                "确认归档",
            ),
        };
        let mut text = if let Some(kind) = dest.case_type() {
            format!(
                "案件类型 · {}　状态 · 未开始",
                if kind == "civil" { "民事" } else { "其他" }
            )
        } else {
            format!("目标案件 · {title}（{}）", dest.id())
        };
        if let Some(src) = &source {
            text.push_str(&format!("\n来源 · {}\n", src.display));
            for file in src.batch.files() {
                text.push_str(&format!("\n{}　{} 字节", file.path, file.size));
            }
        }
        let in_workspace = !create
            && source.as_ref().is_some_and(|s| {
                std::path::Path::new(&s.display).starts_with(dunce::simplified(&self.cwd))
            });
        self.review(id,"filing",json!({
            "in_workspace": in_workspace,
            "title":heading,"action":action,"text":text,
            "note":if count==0 {"当前对话的关联案件保持不变。"}else{"仅复制清单中的文件，保留子目录和原件。当前对话的关联案件保持不变。"},
        })).await?;
        let host = self.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let (guard, batch) = match source {
                Some(s) => (Some(s.guard), Some(s.batch)),
                None => (None, None),
            };
            let receipt = filing::commit(
                &host.window.state::<crate::AppState>().0,
                dest,
                batch,
                |f| {
                    guard
                        .as_ref()
                        .ok_or_else(|| error("agent_workspace_path"))?
                        .check(f)
                },
                || host.verify(),
            )?;
            let total = receipt.materials.len();
            let failed = receipt.failures.len();
            let mut text = format!(
                "{}「{}」",
                if receipt.created {
                    "已新建案件"
                } else {
                    "目标案件"
                },
                receipt.title
            );
            if count > 0 {
                text.push_str(&format!(" · 材料已核对 {total}/{count} 份"));
            }
            if failed > 0 {
                text.push_str(&format!(" · {failed} 份未归档"));
            }
            let mut entry = json!({
                "type":"entry","kind":"receipt","caseId":receipt.case_id,"filing":true,"text":text,
                "time":chrono::Utc::now().timestamp_millis()
            });
            let mut result = json!({
                "case_id":receipt.case_id,"title":receipt.title,"created":receipt.created,
                "destination":format!("{} / 材料",receipt.title),
                "archived":count>0 && failed==0,"verified_count":total,"failed_count":failed,
                "originals":"保留","session_changed":false,
            });
            if total == 1 {
                result["material"] = json!(receipt.materials[0]);
            }
            if failed > 0 {
                result["failures"] = json!(receipt.failures.iter().take(10).collect::<Vec<_>>());
            }
            if super::append_entry(&host.history, &entry).is_err() {
                entry["historyWarning"] = json!(true);
            }
            host.event(entry);
            Ok(result)
        })
        .await
        .map_err(closed)?
    }
}
