use crate::model_chat::{err, ModelChat};
use crate::{errors::core_error, workspace::WorkspaceCell};
use hm_core::{MaterialTarget, Store};
use hm_runtime::platform::DriverResult;
use sha2::{Digest, Sha256};
use std::time::Instant;
use uuid::Uuid;

#[derive(Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferTimes {
    pub retrieve_ms: u64,
    pub validate_ms: Option<u64>,
    pub archive_ms: Option<u64>,
}
fn elapsed_ms(start: Instant) -> u64 {
    start.elapsed().as_millis() as u64
}

/// Provider-owned locator. Neither an arbitrary URL nor a filesystem path comes from the renderer.
pub struct Source {
    pub(crate) origin: Option<crate::model_chat::agent::ResearchConnection>,
    pub pinned: bool,
    pub case_id: String,
    pub cursor: String,
    pub ordinal: usize,
    pub question: String,
    pub name: String,
}
pub fn valid_name(name: &str) -> bool {
    name.len() > 5
        && name.chars().count() <= 180
        && name.trim() == name
        && name.to_ascii_lowercase().ends_with(".docx")
        && !name
            .chars()
            .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
}
pub(in crate::model_chat) fn names(values: Vec<String>) -> Vec<String> {
    let mut names = Vec::new();
    for name in values.into_iter().filter(|s| valid_name(s)) {
        if !names.contains(&name) && names.len() < 12 {
            names.push(name);
        }
    }
    names
}
/// Earlier releases retained the prose but omitted structured documents. Only offer a
/// recovery action for a named report. Its provider must still locate a real file card.
pub(in crate::model_chat) fn legacy_names(text: &str) -> Vec<String> {
    let mut candidates = Vec::new();
    for (open, close) in [('《', '》'), ('「', '」'), ('【', '】'), ('[', ']')] {
        for tail in text.split(open).skip(1) {
            if let Some((name, _)) = tail.split_once(close) {
                let name = name.trim();
                if valid_name(name) {
                    candidates.push(name.to_owned());
                }
            }
        }
    }
    names(candidates)
}
pub(in crate::model_chat) fn material_id(
    case: &str,
    session: &str,
    key: &str,
) -> DriverResult<String> {
    if case == Uuid::nil().to_string()
        || Uuid::parse_str(case).is_err()
        || Uuid::parse_str(session).is_err()
    {
        return Err(err("model_thread_changed"));
    }
    let digest = Sha256::digest(format!("anjian:case-chat:v1\0{case}\0{session}\0{key}"));
    let mut bytes = [0; 16];
    bytes.copy_from_slice(&digest[..16]);
    Ok(uuid::Builder::from_custom_bytes(bytes)
        .into_uuid()
        .to_string())
}
pub(in crate::model_chat) fn target(case: &str) -> MaterialTarget {
    MaterialTarget {
        case_id: case.into(),
        proceeding_id: None,
        parent_id: None,
        stage_id: None,
        record_id: None,
    }
}
fn existing(store: &Store, case: &str, id: &str) -> DriverResult<bool> {
    match store.material(id) {
        Ok(m) if m.case_id == case && m.kind == "file" => {
            store.material_path(id).map_err(core_error)?;
            Ok(true)
        }
        Ok(_) => Err(err("model_thread_changed")),
        Err(hm_core::Error::NotFound) => Ok(false),
        Err(e) => Err(core_error(e)),
    }
}
pub struct WordSelection<'a> {
    pub selected: &'a [usize],
    pub author: Option<&'a str>,
    /// Explicitly acknowledged indices from the same persisted preview.
    pub confirmed_mixed: &'a [usize],
}

impl ModelChat {
    #[cfg(test)]
    pub(in crate::model_chat) fn apply_word_edit(
        &self,
        store: &Store,
        case: &str,
        id: &str,
        turn: usize,
        selected: &[usize],
        requested_author: Option<&str>,
    ) -> DriverResult<String> {
        self.commit_word_selection(
            store,
            case,
            id,
            turn,
            WordSelection {
                selected,
                author: requested_author,
                confirmed_mixed: &[],
            },
        )
    }

    pub(in crate::model_chat) fn commit_word_selection(
        &self,
        store: &Store,
        case: &str,
        id: &str,
        turn: usize,
        approval: WordSelection<'_>,
    ) -> DriverResult<String> {
        let WordSelection {
            selected,
            author: requested_author,
            confirmed_mixed,
        } = approval;
        use hm_core::word_comments::{comment_author, DEFAULT_COMMENT_AUTHOR};
        use sha2::{Digest, Sha256};
        let h = self.history()?;
        h.case_session(case, id)?;
        let turns = h.turns(id)?;
        let step = turns
            .get(turn)
            .and_then(|t| t.steps.iter().find_map(|s| s.edit.as_ref()))
            .ok_or_else(|| err("word_edit_anchor"))?;
        let operation = step.operation.selected(selected)?;
        let selection =
            serde_json::to_string(selected).map_err(|_| err("word_review_selection"))?;
        let receipts = &turns[turn].receipts;
        if receipts.contains_key("word_rejected") {
            return Err(err("agent_action_changed"));
        }
        if receipts
            .get("word_selection")
            .is_some_and(|s| s != &selection)
        {
            return Err(err("word_review_selection"));
        }
        let current = store
            .case_word_bytes(case, &step.material)
            .map_err(core_error)?;
        let digest = format!("{:x}", Sha256::digest(&current));
        let legacy_write = !receipts.contains_key("word_selection")
            && (receipts.contains_key("word_edit") || digest == step.result_digest);
        if legacy_write && selected.len() != step.operation.len() {
            return Err(err("word_review_selection"));
        }
        let is_comment = matches!(
            operation,
            crate::model_chat::agent::WordOperation::Comment { .. }
        );
        let stored_author = receipts.get("word_author").map(String::as_str);
        let previous_author = stored_author.or_else(|| {
            (is_comment && (legacy_write || receipts.contains_key("word_selection")))
                .then_some(DEFAULT_COMMENT_AUTHOR)
        });
        let author = if is_comment {
            comment_author(
                requested_author
                    .or(previous_author)
                    .unwrap_or(DEFAULT_COMMENT_AUTHOR),
            )
            .map_err(core_error)?
        } else {
            ""
        };
        if previous_author.is_some_and(|previous| previous != author) {
            return Err(err("word_review_selection"));
        }
        if receipts.contains_key("word_edit") {
            return Ok(step.material.clone());
        }
        if receipts.get("word_expected") == Some(&digest)
            || (receipts.get("word_expected").is_none() && digest == step.result_digest)
        {
            h.record_word_edit(id, turn, &digest)?;
            return Ok(step.material.clone());
        }
        if digest != step.digest {
            return Err(err("word_comment_changed"));
        }
        let plan = operation.plan(&current, author).map_err(core_error)?;
        let requires: Vec<_> = plan.mixed.iter().map(|&offset| selected[offset]).collect();
        let reviewed: Vec<_> = selected
            .iter()
            .copied()
            .filter(|i| step.mixed.contains(i))
            .collect();
        // A previous version of the editor may have prepared different bytes.
        // Never upgrade a pending approval into consent for that new result.
        if requires != reviewed || confirmed_mixed != requires {
            return Err(err("word_edit_confirm_style"));
        }
        let bytes = plan.bytes;
        let expected = format!("{:x}", Sha256::digest(&bytes));
        if !is_comment && selected.len() == step.operation.len() && expected != step.result_digest {
            return Err(err("word_edit_refresh"));
        }
        h.word_decision(case, id, turn, step, Some((&selection, author, &expected)))?;
        let result = store
            .update_case_word(case, &step.material, &step.digest, |_| Ok(bytes))
            .map_err(core_error)?;
        h.record_word_edit(id, turn, &result)?;
        Ok(step.material.clone())
    }
    pub(in crate::model_chat) async fn archive_document(
        &self,
        workspace: &WorkspaceCell,
        case: &str,
        session: &str,
        turn: usize,
        name: &str,
    ) -> DriverResult<String> {
        if !valid_name(name) {
            return Err(err("model_document_missing"));
        }
        let id = material_id(case, session, &format!("output/{turn}/{name}"))?;
        let history = self.history()?;
        let (thread, source) = history.source(case, session, turn, name)?;
        {
            let store = workspace.lock()?;
            if existing(&store, case, &id)? {
                return self.history()?.record_output(session, turn, name, &id);
            }
        }
        let start = Instant::now();
        let retrieved = self.fetch_document(&thread.scope.provider, &source).await;
        let mut times = TransferTimes {
            retrieve_ms: elapsed_ms(start),
            ..Default::default()
        };
        let result = (|| {
            let bytes = retrieved?;
            let validate = Instant::now();
            let valid =
                Store::validate_word_original(&bytes).map_err(|_| err("model_document_invalid"));
            times.validate_ms = Some(elapsed_ms(validate));
            valid?;
            let archive = Instant::now();
            let store = workspace.lock()?;
            let filed = (|| {
                if !existing(&store, case, &id)? {
                    store
                        .import_reader_with_id(&target(case), name, &mut bytes.as_slice(), &id)
                        .map_err(core_error)?;
                }
                history.record_output(session, turn, name, &id)
            })();
            times.archive_ms = Some(elapsed_ms(archive));
            filed
        })();
        history.record_transfer_times(session, turn, name, &times)?;
        if let Err(error) = &result {
            let _ = self
                .history()?
                .record_output_error(session, turn, name, &error.code);
        }
        result
    }
    pub(in crate::model_chat) async fn document_bytes(
        &self,
        case: &str,
        session: &str,
        turn: usize,
        name: &str,
    ) -> DriverResult<Vec<u8>> {
        if !valid_name(name) {
            return Err(err("model_document_missing"));
        }
        let (thread, source) = self.history()?.source(case, session, turn, name)?;
        let bytes = self.fetch_document(&thread.scope.provider, &source).await?;
        Store::validate_word_original(&bytes).map_err(|_| err("model_document_invalid"))?;
        Ok(bytes)
    }
    async fn fetch_document(&self, provider: &str, source: &Source) -> DriverResult<Vec<u8>> {
        let provider = source
            .origin
            .as_ref()
            .map_or(provider, |r| r.provider.as_str());
        if self.lock()?.changing.contains(provider) {
            return Err(err("research_unavailable"));
        }
        if let Some(origin) = &source.origin {
            return self.connected_expert(origin).await?.document(source).await;
        }
        self.driver(provider)?.document(source).await
    }
    /// An immutable snapshot belongs to the case and travels with its materials.
    /// The same session revision always resolves to the same material, including after a retry.
    pub(in crate::model_chat) fn archive_transcript(
        &self,
        store: &Store,
        case: &str,
        session: &str,
    ) -> DriverResult<String> {
        let history = self.history()?;
        let title = history.case_session(case, session)?;
        let turns = history.turns(session)?;
        if turns.is_empty() {
            return Err(err("model_history_unavailable"));
        }
        let id = material_id(case, session, &format!("transcript/{}", turns.len()))?;
        if existing(store, case, &id)? {
            return Ok(id);
        }
        let mut body = format!("# {title}\n");
        for (i, t) in turns.iter().enumerate() {
            body.push_str(&format!(
                "\n## 第 {} 轮\n\n### 提问\n\n{}\n",
                i + 1,
                t.question
            ));
            if let Some(source) = &t.imported {
                body.push_str(&format!(
                    "\n来源为本机导入的历史问答，导出包摘要 {}。\n",
                    source.digest
                ));
            }
            if !t.refs.is_empty() {
                body.push_str(&format!("\n引用材料：{}\n", t.refs.join("、")));
            }
            body.push_str(&format!("\n### 回复\n\n{}\n", t.answer));
            if !t.steps.is_empty() {
                body.push_str("\n### 案卷查阅记录\n");
                for step in &t.steps {
                    body.push_str(&format!("\n- {} · {}", step.label, step.detail));
                    if let Some(comparison) = &step.comparison {
                        body.push_str(&format!("\n  {}\n", comparison.note.replace('\n', "\n  ")));
                    }
                    if let Some(source) = &step.source {
                        body.push_str(&format!("\n  > {}", source.quote.replace('\n', "\n  > ")));
                    }
                }
                body.push('\n');
            }
            for name in &t.documents {
                body.push_str(&format!("\n交付文件：{name}\n"));
            }
            if body.len() > 2 * 1024 * 1024 {
                return Err(err("research_attachment_large"));
            }
        }
        let stem: String = title
            .chars()
            .filter(|c| !c.is_control() && !"<>:\"/\\|?*".contains(*c))
            .take(40)
            .collect();
        let name = format!("助手对话-{stem}-{}轮.md", turns.len());
        store
            .import_reader_with_id(&target(case), &name, &mut body.as_bytes(), &id)
            .map_err(core_error)
    }
}
