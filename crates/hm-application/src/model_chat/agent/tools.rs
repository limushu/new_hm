use super::{Material, Observation, Source, Tool};
use crate::{errors::core_error, model_chat::case_tools, workspace::WorkspaceCell};
use hm_core::Store;
use hm_runtime::platform::DriverResult;

pub trait CaseReader: Send + Sync {
    fn review_target(&self, case: &str, id: &str) -> DriverResult<(super::super::FileRef, String)>;
    fn preview_word(
        &self,
        case: &str,
        target: &super::super::FileRef,
        operation: &super::WordOperation,
    ) -> DriverResult<super::WordPreview>;
    fn check_case(&self, case: &str) -> DriverResult<()>;
    fn observe(&self, case: &str, tool: &Tool, known: &[Material]) -> DriverResult<Observation>;
}
impl CaseReader for WorkspaceCell {
    fn review_target(&self, case: &str, id: &str) -> DriverResult<(super::super::FileRef, String)> {
        let store = self.lock()?;
        let (target, bytes) = super::super::originals::read(&store, case, id)?;
        if !target.name.to_ascii_lowercase().ends_with(".docx") {
            return Err(super::super::err("word_comment_target"));
        }
        let text = Store::word_review_text(&bytes).map_err(core_error)?;
        Ok((target, text))
    }
    fn preview_word(
        &self,
        case: &str,
        file: &super::super::FileRef,
        operation: &super::WordOperation,
    ) -> DriverResult<super::WordPreview> {
        use sha2::{Digest, Sha256};
        let bytes = self
            .lock()?
            .case_word_bytes(case, &file.id)
            .map_err(core_error)?;
        if format!("{:x}", Sha256::digest(&bytes)) != file.digest {
            return Err(super::super::err("word_comment_changed"));
        }
        operation
            .plan(&bytes, hm_core::word_comments::DEFAULT_COMMENT_AUTHOR)
            .map(|plan| super::WordPreview {
                digest: format!("{:x}", Sha256::digest(&plan.bytes)),
                mixed: plan.mixed,
            })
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
    if !matches!(tool, Tool::CaseRegister { .. }) {
        store.case_header(case).map_err(core_error)?;
    }
    match tool {
        Tool::CaseRegister { offset } => {
            let page = store.active_case_register(*offset).map_err(core_error)?;
            let date = chrono::Local::now().date_naive();
            let mut result = Observation::notice(
                "查阅在办案件台账",
                &format!(
                    "共 {} 个进行中案件，本页 {} 个",
                    page.total,
                    page.cases.len()
                ),
            );
            result.text = format!("本机日期 {date}。tasks 为最早五项未完成的待办及计划日期，events 为最近三个节点，last_record 为最近工作记录。缺失信息须标为待核实。\n{}", serde_json::to_string(&page).map_err(|_|super::err("research_protocol_invalid"))?);
            Ok(result)
        }
        Tool::Extension { .. } | Tool::DraftWechat { .. } => {
            Err(super::err("research_arguments_invalid"))
        }
        Tool::Overview => {
            let header = store.case_header(case).map_err(core_error)?;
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
        Tool::Parties { offset } => {
            // Return only party names and the relationship in this case, never the contact card.
            let mut rows = store
                .case_parties()
                .map_err(core_error)?
                .into_iter()
                .filter(|p| p.case_id == case)
                .skip(*offset)
                .take(11)
                .map(|p| {
                    serde_json::json!({"name":p.name,"relation":match p.side.as_str(){
                        "client"=>"我方","opponent"=>"对方",_=>"其他"
                    }})
                })
                .collect::<Vec<_>>();
            let next_offset = (rows.len() > 10).then(|| offset.saturating_add(10));
            rows.truncate(10);
            let mut result =
                Observation::notice("查阅本案当事人", &format!("本页 {} 人", rows.len()));
            result.text = serde_json::json!({"parties":rows,"next_offset":next_offset}).to_string();
            Ok(result)
        }
        Tool::Tasks { offset } => {
            let page = store
                .case_pending_tasks(case, *offset)
                .map_err(core_error)?;
            let date = chrono::Local::now().date_naive();
            let mut result = Observation::notice(
                "查阅本案待办",
                &format!(
                    "本页 {} 项未完成待办{}",
                    page.tasks.len(),
                    if page.next_offset.is_some() {
                        "，还有下一页"
                    } else {
                        ""
                    }
                ),
            );
            result.text=format!("本机日期 {date}。本案未完成待办按计划日期排列，空日期表示未安排。计划日期不能推定为法定期限。\n{}",serde_json::to_string(&page).map_err(|_|super::err("research_protocol_invalid"))?);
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
            use sha2::{Digest, Sha256};
            result.step.source = Some(Source {
                origin: None,
                version: format!("{:x}", Sha256::digest(body.as_bytes()))[..12].to_owned(),
                id: file.id.clone(),
                name: item.name,
                offset: *offset,
                quote: excerpt.chars().take(100).collect(),
            });
            Ok(result)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn receipt_evidence_keeps_its_case_offset_and_version_after_reopening() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("case.db");
        let mut store = Store::open(&path).unwrap();
        let case = uuid::Uuid::new_v4().to_string();
        let other = uuid::Uuid::new_v4().to_string();
        let mut ids = Vec::new();
        let prefix = "对账明细\n".repeat(500);
        let quote = "流水合计18万元，其中3万元属于另一笔交易。";
        for (owner, body) in [
            (&case, format!("{prefix}{quote}")),
            (&other, "外案付款99万元".into()),
        ] {
            store.seed_example(owner).unwrap();
            ids.push(
                store
                    .create_text_document(
                        hm_core::MaterialTarget {
                            case_id: owner.clone(),
                            proceeding_id: None,
                            stage_id: None,
                            parent_id: None,
                            record_id: None,
                        },
                        "付款核对.md",
                        &body,
                    )
                    .unwrap(),
            );
        }
        let known = observe(
            &store,
            &case,
            &Tool::Materials {
                query: "付款核对".into(),
                offset: 0,
            },
            &[],
        )
        .unwrap()
        .materials;
        assert_eq!(known.len(), 1);
        assert_eq!(known[0].id, ids[0]);
        let offset = prefix.chars().count();
        let read = Tool::Read {
            material: "M1".into(),
            offset,
        };
        let locate = |store: &Store| {
            let result = observe(store, &case, &read, &known).unwrap();
            assert!(result.text.contains("已到文末") && !result.text.contains("99万元"));
            result.step.source.unwrap()
        };
        let original = locate(&store);
        assert_eq!(original.quote, quote);
        assert_eq!(original.offset, offset);
        assert_eq!(original.id, ids[0]);
        assert!(!original.version.is_empty());
        drop(store);
        let mut store = Store::open(&path).unwrap();
        assert_eq!(locate(&store).version, original.version);
        assert!(observe(&store, &other, &read, &known).is_err());
        store.trash_item("material", &ids[0]).unwrap();
        assert!(observe(&store, &case, &read, &known).is_err());
        store.restore_item("material", &ids[0]).unwrap();
        assert_eq!(locate(&store).version, original.version);
        let source = store.material_path(&ids[0]).unwrap();
        let revised = format!("{prefix}流水合计18万元，归属尚待核实。");
        std::fs::write(&source, revised.as_bytes()).unwrap();
        let current = locate(&store);
        assert_ne!(current.version, original.version);
        assert_eq!(current.quote, "流水合计18万元，归属尚待核实。");
        assert_eq!(std::fs::read(&source).unwrap(), revised.as_bytes());
    }

    #[test]
    fn party_directory_excludes_contacts_and_other_cases() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = Store::open(&dir.path().join("case.db")).unwrap();
        let case = uuid::Uuid::new_v4().to_string();
        let other = uuid::Uuid::new_v4().to_string();
        for (id, name) in [(&case, "本案名称"), (&other, "外案名称")] {
            store.seed_example(id).unwrap();
            store
                .save_case_party(hm_core::SaveCaseParty {
                    party: hm_core::CaseParty {
                        id: uuid::Uuid::new_v4().to_string(),
                        case_id: id.clone(),
                        contact_id: None,
                        name: name.into(),
                        side: "client".into(),
                        service_type: String::new(),
                    },
                    proceeding_id: None,
                    role: String::new(),
                })
                .unwrap();
        }
        let result = observe(&store, &case, &Tool::Parties { offset: 0 }, &[])
            .unwrap()
            .text;
        assert!(result.contains("本案名称") && result.contains("我方"));
        assert!(
            !result.contains("外案名称") && !result.contains(&case) && !result.contains("contact")
        );
    }
    #[test]
    fn pending_tasks_are_scoped_before_paging_and_skip_completed() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = Store::open(&dir.path().join("case.db")).unwrap();
        let first = uuid::Uuid::new_v4().to_string();
        let other = uuid::Uuid::new_v4().to_string();
        store.seed_example(&first).unwrap();
        store.seed_example(&other).unwrap();
        for (task, _) in store.outstanding_tasks().unwrap() {
            store.toggle_task(&task.id, true).unwrap();
        }
        let add = |id: &str, title: &str, date: Option<String>| {
            store
                .add_task(hm_core::AddTask {
                    case_id: id.into(),
                    title: title.into(),
                    due_date: date,
                })
                .unwrap()
        };
        add(&other, "外案", None);
        let done = add(&first, "已完成", None);
        store.toggle_task(&done, true).unwrap();
        add(&first, "未安排时间", None);
        for day in (1..=10).rev() {
            add(
                &first,
                &format!("事项{day:02}"),
                Some(format!("2026-12-{day:02}")),
            );
        }
        let read = |offset| {
            observe(&store, &first, &Tool::Tasks { offset }, &[])
                .unwrap()
                .text
        };
        let page = read(0);
        assert!(page.find("事项01").unwrap() < page.find("事项10").unwrap());
        assert!(!page.contains("未安排时间"));
        assert!(page.contains(r#""next_offset":10"#));
        let last = read(10);
        assert!(last.contains("未安排时间"));
        assert!(!last.contains("已完成") && !last.contains("外案"));
        assert!(last.contains(r#""next_offset":null"#));
        assert!(read(usize::MAX).contains(r#""tasks":[]"#));
    }
}
