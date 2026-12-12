use super::{Material, Observation, Source, Tool};
use crate::{errors::core_error, model_chat::case_tools, workspace::WorkspaceCell};
use hm_core::Store;
use hm_runtime::platform::DriverResult;

pub trait CaseReader: Send + Sync {
    fn review_target(&self, case: &str, id: &str) -> DriverResult<(super::super::FileRef, String)>;
    fn write_comments(
        &self,
        case: &str,
        target: &super::super::FileRef,
        notes: &[hm_core::word_comments::WordComment],
    ) -> DriverResult<()>;
    fn validate_changes(
        &self,
        _case: &str,
        _file: &super::super::FileRef,
        _changes: &[hm_core::word_comments::Replacement],
    ) -> DriverResult<String> {
        Err(super::super::err("word_edit_anchor"))
    }
    fn check_case(&self, case: &str) -> DriverResult<()>;
    fn observe(&self, case: &str, tool: &Tool, known: &[Material]) -> DriverResult<Observation>;
}
impl CaseReader for WorkspaceCell {
    fn review_target(&self, case: &str, id: &str) -> DriverResult<(super::super::FileRef, String)> {
        let store = self.lock()?;
        let (target, _) = super::super::originals::read(&store, case, id)?;
        if !target.name.to_ascii_lowercase().ends_with(".docx") {
            return Err(super::super::err("word_comment_target"));
        }
        let (_, _, body) = store.read_case_attachment(case, id).map_err(core_error)?;
        Ok((
            target,
            String::from_utf8(body).map_err(|_| super::super::err("word_comment_format"))?,
        ))
    }
    fn write_comments(
        &self,
        case: &str,
        target: &super::super::FileRef,
        notes: &[hm_core::word_comments::WordComment],
    ) -> DriverResult<()> {
        self.lock()?
            .annotate_case_word(case, &target.id, &target.digest, notes)
            .map_err(core_error)
    }
    fn validate_changes(
        &self,
        case: &str,
        file: &super::super::FileRef,
        changes: &[hm_core::word_comments::Replacement],
    ) -> DriverResult<String> {
        use sha2::{Digest, Sha256};
        let bytes = self
            .lock()?
            .case_word_bytes(case, &file.id)
            .map_err(core_error)?;
        if format!("{:x}", Sha256::digest(&bytes)) != file.digest {
            return Err(super::super::err("word_comment_changed"));
        }
        hm_core::word_comments::replace_text(&bytes, changes)
            .map(|result| format!("{:x}", Sha256::digest(result)))
            .map_err(core_error)
    }
    fn check_case(&self, case: &str) -> DriverResult<()> {
        self.lock()?
            .case_header(case)
            .map(|_| ())
            .map_err(core_error)
    }
    fn observe(&self, case: &str, tool: &Tool, known: &[Material]) -> DriverResult<Observation> {
        let store = self.lock()?;
        observe(&store, case, tool, known)
    }
}
fn observe(
    store: &Store,
    case: &str,
    tool: &Tool,
    known: &[Material],
) -> DriverResult<Observation> {
    let header = store.case_header(case).map_err(core_error)?;
    match tool {
        Tool::Overview => {
            let notes = store
                .case_details()
                .map_err(core_error)?
                .into_iter()
                .find(|d| d.case_id == case)
                .map(|d| d.notes)
                .unwrap_or_default();
            let mut result = Observation::notice("查阅案件概况", &header.item.title);
            result.text = format!(
                "案件：{}\n类型：{}\n案情笔记：{}",
                header.item.title,
                header.item.case_type,
                notes.chars().take(2400).collect::<String>()
            );
            Ok(result)
        }
        Tool::Timeline => {
            let timeline = case_tools::run(store, case, case_tools::CaseTool::Timeline)?;
            let mut result =
                Observation::notice("查阅案件时间线", &format!("共 {} 条节点", timeline.total));
            result.text = timeline.text;
            Ok(result)
        }
        Tool::Materials { query, offset } => {
            if query.chars().count() > 160 {
                return Ok(Observation::notice(
                    "文件名过长",
                    "请用较短的文件名关键词查找。",
                ));
            }
            let needle = query.trim().to_lowercase();
            let matches = store
                .case_files(case)
                .map_err(core_error)?
                .into_iter()
                .filter(|m| m.name.to_lowercase().contains(&needle))
                .collect::<Vec<_>>();
            let detail = format!("{} 份匹配材料", matches.len());
            let mut result = Observation::notice("查找本案文件", &detail);
            result.materials = matches
                .into_iter()
                .skip(*offset)
                .take(20)
                .map(|m| Material {
                    id: m.id,
                    name: m.name,
                })
                .collect();
            result.text = format!(
                "{detail}，本页列出 {} 份，从第 {} 份开始。编号用于 read，目录不包含正文。",
                result.materials.len(),
                offset.saturating_add(1)
            );
            Ok(result)
        }
        Tool::Read { material, offset } => {
            let file = material
                .strip_prefix('M')
                .and_then(|n| n.parse::<usize>().ok())
                .and_then(|n| n.checked_sub(1))
                .and_then(|i| known.get(i));
            let Some(file) = file else {
                return Ok(Observation::notice(
                    "材料编号无效",
                    "请先查找本案文件，再用本轮目录返回的编号阅读。",
                ));
            };
            // Recheck identity, case membership and deletion just before accessing bytes.
            let item = store.material(&file.id).map_err(core_error)?;
            if item.case_id != case || item.kind != "file" {
                return Err(super::err("model_thread_changed"));
            }
            let ext = std::path::Path::new(&item.name)
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_lowercase();
            if !matches!(ext.as_str(), "md" | "txt" | "docx") {
                return Ok(Observation::notice(
                    "正文暂无法读取",
                    &format!("{}：请用户通过 @ 引用原文件或提供文字摘录。", item.name),
                ));
            }
            let (_, _, body) = match store.read_case_attachment(case, &file.id) {
                Ok(v) => v,
                Err(_) => {
                    return Ok(Observation::notice(
                        "材料读取失败",
                        &format!("{}：文件可能缺失、过大或损坏。", item.name),
                    ))
                }
            };
            let body =
                String::from_utf8(body).map_err(|_| super::err("research_attachment_invalid"))?;
            let mut chars = body.chars().skip(*offset);
            let excerpt: String = chars.by_ref().take(2400).collect();
            let count = excerpt.chars().count();
            if excerpt.trim().is_empty() {
                return Ok(Observation::notice("当前位置没有正文", &item.name));
            }
            let end = offset.saturating_add(count);
            let mut result = Observation::notice(
                "阅读材料",
                &format!("{} · 第 {}–{} 字", item.name, offset + 1, end),
            );
            result.text = format!(
                "{}（{}）\n{}\n{}",
                item.name,
                result.step.detail,
                excerpt,
                if chars.next().is_some() {
                    format!("还有正文，下一段 offset={end}")
                } else {
                    "已到文末".into()
                }
            );
            result.step.source = Some(Source {
                id: file.id.clone(),
                name: item.name,
                offset: *offset,
                quote: excerpt.chars().take(100).collect(),
            });
            Ok(result)
        }
    }
}
