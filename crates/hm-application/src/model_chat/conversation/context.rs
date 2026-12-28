//! The same selection is used for the composer preview and every model call.
use crate::model_chat::{agent, err, FileRef, HistoryMode, ModelChat, Past, Question, Scope};
use hm_runtime::platform::DriverResult;
use serde::{Deserialize, Serialize};

pub const HISTORY_TURNS: usize = 32;
pub const API_TEXT_BYTES: usize = 128 * 1024;
pub const WEB_TEXT_BYTES: usize = 32 * 1024;
pub const ATTACHMENT_BYTES: usize = 16 * 1024 * 1024;

pub(in crate::model_chat) fn text_limit(mode: HistoryMode) -> usize {
    match mode {
        HistoryMode::ProviderSession => WEB_TEXT_BYTES,
        HistoryMode::Messages => API_TEXT_BYTES,
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ModelUsage {
    pub input_tokens: u64,
    #[serde(default)]
    pub output_tokens: Option<u64>,
    #[serde(default)]
    pub total_tokens: Option<u64>,
    pub window_tokens: Option<u64>,
}

#[derive(Clone, Copy, Default)]
pub(in crate::model_chat) struct Size {
    text: usize,
    files: usize,
}
impl Size {
    pub(in crate::model_chat) fn with_prefix(self, bytes: usize) -> Self {
        Self {
            text: self.text.saturating_add(bytes),
            files: self.files,
        }
    }
    fn add(self, other: Self) -> Self {
        Self {
            text: self.text.saturating_add(other.text),
            files: self.files.saturating_add(other.files),
        }
    }
    pub(in crate::model_chat) fn input(text: usize, files: &[FileRef], mode: HistoryMode) -> Self {
        let mut size = Self { text, files: 0 };
        if mode == HistoryMode::Messages {
            for file in files {
                size.files = size.files.saturating_add(file.size);
                if file.mime == "text/plain" {
                    size.text = size
                        .text
                        .saturating_add(file.size)
                        .saturating_add(file.name.len());
                }
            }
        }
        size
    }
    pub(in crate::model_chat) fn question(input: &Question, mode: HistoryMode) -> Self {
        Self::input(input.question.len(), &input.files, mode)
    }
    /// Product guidance has lower priority than explicit references, local
    /// tool protocols and the user's question. Never truncate any of those.
    pub(in crate::model_chat) fn fit_directory(self, mode: HistoryMode, directory: &str) -> bool {
        self.text.saturating_add(directory.len()) <= text_limit(mode)
    }
    pub(in crate::model_chat) fn with_notes(
        &mut self,
        mode: HistoryMode,
        notes: &crate::model_chat::memory::Snapshot,
    ) -> crate::model_chat::memory::Manifest {
        let mut manifest = notes.manifest.clone();
        if self.fit_directory(mode, &notes.prefix) {
            self.text += notes.prefix.len();
        } else {
            manifest.omit_all(crate::model_chat::memory::Reason::Request);
        }
        manifest
    }
    fn turn(turn: &Past) -> Self {
        let mut size = Self::question(&turn.input, HistoryMode::Messages);
        size.text = size.text.saturating_add(turn.answer.len());
        size
    }
}

/// The capability snapshot stays independent from optional product help and
/// transferred conversations. Never split a schema, a note or a question.
#[derive(Default, Clone)]
pub(in crate::model_chat) struct Instructions {
    core: String,
    help: String,
    transfer: String,
    status: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GuideMode {
    Full,
    Tools,
    Omitted,
}

#[derive(Default, Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    pub mode: Option<GuideMode>,
    pub transfer_omitted: bool,
    pub transfer_bytes: usize,
    #[serde(default)]
    pub status_bytes: usize,
    #[serde(default)]
    pub status_omitted: bool,
}

#[derive(Default)]
pub(in crate::model_chat) struct Assembly {
    pub text: String,
    pub selection: Selection,
    pub include_notes: bool,
}

impl Instructions {
    pub(in crate::model_chat) fn new(core: String, help: String) -> Self {
        Self {
            core,
            help,
            transfer: String::new(),
            status: String::new(),
        }
    }

    pub(in crate::model_chat) fn with_status(mut self, status: String) -> Self {
        self.status = status;
        self
    }

    pub(in crate::model_chat) fn with_transfer(
        mut self,
        thread: Option<&crate::model_chat::Thread>,
        mode: HistoryMode,
    ) -> Self {
        if let Some(thread) = thread {
            self.transfer = thread.transfer(mode);
        }
        self
    }

    // The user input, explicit references and previous tool exchanges have
    // already been reserved. Next protect tools and reviewed corrections, then
    // include a route handoff and lastly optional navigation help.
    pub(in crate::model_chat) fn assemble(&self, mut remaining: usize, notes: usize) -> Assembly {
        let mut selection = Selection::default();
        let mut reserve = |bytes| {
            if bytes > remaining {
                return false;
            }
            remaining -= bytes;
            true
        };
        let core = reserve(self.core.len());
        let include_notes = reserve(notes);
        let status = reserve(self.status.len());
        selection.status_omitted = !status;
        let transfer = reserve(self.transfer.len());
        let help = core && !self.help.is_empty() && reserve(self.help.len());
        selection.transfer_omitted = !transfer;
        selection.mode = if self.core.is_empty() {
            None
        } else if help {
            Some(GuideMode::Full)
        } else if core {
            Some(GuideMode::Tools)
        } else {
            Some(GuideMode::Omitted)
        };
        let mut text = String::new();
        if transfer {
            text.push_str(&self.transfer);
            selection.transfer_bytes = text.len();
        }
        if status {
            text.push_str(&self.status);
            selection.status_bytes = self.status.len();
        }
        if help {
            text.push_str(&self.help);
        }
        if core {
            text.push_str(&self.core);
        }
        Assembly {
            text,
            selection,
            include_notes,
        }
    }
}

/// A receipt describes what the application passed to a driver. No prompts,
/// quotes, credentials or private provider checkpoints are copied here.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StepContext {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub elapsed_ms: Option<u64>,
    #[serde(default)]
    pub retries: u8,
    #[serde(default)]
    pub guide: Selection,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
    #[serde(default)]
    pub notes: crate::model_chat::memory::Manifest,
    pub delegated: bool,
    pub provider_session: bool,
    pub input_bytes: usize,
    pub history_bytes: usize,
    pub included_turns: usize,
    pub omitted_turns: usize,
    pub tool_turns: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reduction: Option<crate::model_chat::agent::pruning::Reduction>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<crate::model_chat::compaction::Coverage>,
    pub files: Vec<Reference>,
    pub usage: Option<ModelUsage>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Reference {
    pub name: String,
    pub version: String,
}

impl StepContext {
    pub(in crate::model_chat) fn add_reference(&mut self, name: &str, digest: &str) {
        let reference = Reference {
            name: name.into(),
            version: digest.chars().take(12).collect(),
        };
        if !self.files.contains(&reference) {
            self.files.push(reference);
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextBudget {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<crate::model_chat::compaction::Coverage>,
    pub guide: Selection,
    pub notes: crate::model_chat::memory::Manifest,
    pub mode: HistoryMode,
    pub limit_bytes: usize,
    pub input_bytes: usize,
    pub history_bytes: usize,
    pub included_turns: usize,
    pub omitted_turns: usize,
    pub last_model: Option<ModelUsage>,
    pub last_steps: Vec<StepContext>,
    pub specialized: bool,
    pub directory_bytes: usize,
    pub tool_bytes: usize,
    pub file_text_bytes: usize,
    #[serde(skip)]
    required_file_bytes: usize,
}
impl ContextBudget {
    pub(in crate::model_chat) fn receipt(
        &self,
        input: &Question,
        past: &[Past],
        earlier: usize,
        delegated: bool,
        usage: Option<ModelUsage>,
    ) -> StepContext {
        let web = self.mode == HistoryMode::ProviderSession;
        let mut receipt = StepContext {
            elapsed_ms: None,
            retries: 0,
            guide: self.guide,
            action: None,
            notes: self.notes.clone(),
            delegated,
            provider_session: web,
            input_bytes: self.input_bytes,
            history_bytes: self.history_bytes,
            included_turns: self.included_turns,
            omitted_turns: if web || delegated {
                0
            } else {
                self.omitted_turns.saturating_add(earlier)
            },
            tool_turns: past.len().saturating_sub(self.included_turns),
            reduction: None,
            summary: self.summary.clone(),
            files: Vec::new(),
            usage,
        };
        for file in std::iter::once(input)
            .chain(past.iter().rev().map(|t| &t.input))
            .flat_map(|q| &q.files)
        {
            receipt.add_reference(&file.name, &file.digest);
        }
        receipt
    }
    pub(in crate::model_chat) fn check(&self) -> DriverResult<()> {
        if self.input_bytes.saturating_add(self.history_bytes) > self.limit_bytes {
            return Err(err("model_context_too_long"));
        }
        if self.required_file_bytes > ATTACHMENT_BYTES {
            return Err(err("research_attachment_large"));
        }
        Ok(())
    }
}

/// Preserve the whole current task, including its tool exchanges. Add complete
/// turns from newest to oldest. Never skip an intervening turn to fit an older one.
pub(in crate::model_chat) fn plan(
    mode: HistoryMode,
    past: &[Past],
    tools: &[Past],
    draft: Size,
) -> ContextBudget {
    let web = mode == HistoryMode::ProviderSession;
    let limit = text_limit(mode);
    let required = if web {
        draft
    } else {
        tools.iter().fold(draft, |sum, t| sum.add(Size::turn(t)))
    };
    let mut used = required;
    let mut kept = 0;
    if !web {
        for turn in past
            .iter()
            .rev()
            .take(HISTORY_TURNS.saturating_sub(tools.len()))
        {
            let next = used.add(Size::turn(turn));
            if next.text > limit || next.files > ATTACHMENT_BYTES {
                break;
            }
            used = next;
            kept += 1;
        }
    }
    ContextBudget {
        summary: None,
        guide: Default::default(),
        notes: Default::default(),
        mode,
        limit_bytes: limit,
        input_bytes: required.text,
        history_bytes: used.text - required.text,
        included_turns: kept,
        omitted_turns: if web { 0 } else { past.len() - kept },
        last_model: None,
        last_steps: Vec::new(),
        specialized: false,
        directory_bytes: 0,
        tool_bytes: required.text.saturating_sub(draft.text),
        file_text_bytes: 0,
        required_file_bytes: required.files,
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextDraft {
    #[serde(default)]
    pub plan_only: bool,
    #[serde(skip)]
    pub note_owner: Option<String>,
    #[serde(default)]
    pub note_query: String,
    #[serde(default)]
    pub skill: Option<crate::model_chat::skills::Base>,
    #[serde(default)]
    pub local_files: Vec<FileRef>,
    #[serde(default)]
    pub specialized: bool,
    pub case_id: String,
    pub provider: String,
    pub connection: String,
    pub conversation_id: Option<String>,
    pub case_agent: bool,
    #[serde(default)]
    pub workspace_read: bool,
    #[serde(default)]
    pub wechat: crate::model_chat::WechatIntent,
    pub text_bytes: usize,
    pub files: Vec<FileRef>,
}
impl ModelChat {
    /// No provider call and no document reads. Only a matching session checkpoint
    /// can contribute history or a previous model measurement.
    pub fn context_budget(
        &self,
        draft: ContextDraft,
        reader: Option<&dyn agent::CaseReader>,
    ) -> DriverResult<ContextBudget> {
        self.context_budget_for(draft, reader, "")
    }

    // The UI reports its selected model for this estimate. Dispatch always
    // resolves the actual destination through the driver before reading rules.
    pub fn context_budget_for(
        &self,
        draft: ContextDraft,
        reader: Option<&dyn agent::CaseReader>,
        model: &str,
    ) -> DriverResult<ContextBudget> {
        let mode = self.driver(&draft.provider)?.capabilities().history;
        let scope = Scope {
            case_id: draft.case_id,
            provider: draft.provider,
            connection: draft.connection,
        };
        if draft.plan_only
            && (draft.case_agent
                || draft.workspace_read
                || draft.wechat != crate::model_chat::WechatIntent::None
                || draft.specialized
                || draft.skill.is_some()
                || !draft.local_files.is_empty()
                || !draft.files.is_empty())
        {
            return Err(err("agent_plan_conflict"));
        }
        let mut bytes = draft.text_bytes.saturating_add(if draft.plan_only {
            agent::progress::PREVIEW.len()
        } else if draft.case_agent {
            agent::PROMPT_PREFIX.len()
        } else if draft.workspace_read || draft.wechat != crate::model_chat::WechatIntent::None {
            agent::TOOL_QUESTION.len()
        } else {
            0
        });
        if !draft.specialized {
            bytes = bytes.saturating_add(
                crate::model_chat::attachments::guide(&draft.local_files, draft.case_agent)?.len(),
            );
        }
        if draft.workspace_read {
            let (_, context) = agent::register_context(
                reader.ok_or_else(|| err("agent_case_required"))?,
                &scope.case_id,
            )?;
            bytes = bytes
                .saturating_add(agent::REGISTER_GUIDE.len() + 1)
                .saturating_add(context.len());
        }
        if let Some(guide) = agent::wechat_guidance(draft.wechat) {
            bytes = bytes.saturating_add(guide.len() + 1);
        }
        let mut discovery = match draft
            .note_owner
            .as_deref()
            .filter(|_| !draft.specialized && !draft.plan_only)
        {
            Some(owner) => self.extensions.discover_for(
                self.history()?,
                owner,
                &scope.case_id,
                &draft.note_query,
                draft.conversation_id.as_deref(),
                draft.plan_only,
            )?,
            None => Default::default(),
        };
        if let Some(owner) = draft.note_owner.as_deref().filter(|_| !draft.specialized) {
            if let Some(active) = self.history()?.profile(&scope, owner, model)? {
                bytes = bytes.saturating_add(active.prefix.len());
                discovery.disable(&active.effective.disabled);
            }
        }
        if let (Some(skill), Some(owner)) = (&draft.skill, &draft.note_owner) {
            let (prefix, _) = self.history()?.selected_skill(
                owner,
                &scope.case_id,
                skill,
                &discovery,
                draft.wechat,
            )?;
            bytes = bytes.saturating_add(prefix.len());
        }
        let size = Size::input(bytes, &draft.files, mode);
        let file_text_bytes = size.text.saturating_sub(bytes);
        let mut notes = crate::model_chat::memory::Snapshot::default();
        if let Some(owner) = draft
            .note_owner
            .as_deref()
            .filter(|_| draft.case_agent && !draft.specialized)
        {
            reader
                .ok_or_else(|| err("agent_case_required"))?
                .check_case(&scope.case_id)?;
            notes = self
                .history()?
                .notes_snapshot(owner, &scope, &draft.note_query)?;
        }
        let status = match (
            draft.specialized || draft.plan_only,
            draft.note_owner.as_deref(),
            draft.conversation_id.as_deref(),
        ) {
            (false, Some(owner), Some(id)) => self.history()?.action_status(owner, &scope, id)?,
            _ => String::new(),
        };
        let instructions = (!draft.specialized).then(|| {
            if draft.plan_only {
                return Instructions::new(String::new(), String::new());
            }
            agent::capabilities::Scope::new(draft.case_agent, draft.workspace_read, draft.wechat)
                .directory(
                    &self.device_features,
                    &discovery,
                    draft
                        .note_owner
                        .as_ref()
                        .map(|_| scope.case_id != uuid::Uuid::nil().to_string()),
                )
                .with_status(status)
        });
        let preview = |thread: Option<&crate::model_chat::Thread>| {
            let mut size = size;
            let assembly = instructions
                .as_ref()
                .map(|ins| {
                    ins.clone().with_transfer(thread, mode).assemble(
                        text_limit(mode).saturating_sub(size.text),
                        notes.prefix.len(),
                    )
                })
                .unwrap_or_default();
            let directory_bytes = assembly.text.len();
            size.text = size.text.saturating_add(directory_bytes);
            let manifest = size.with_notes(mode, &notes);
            let projection = thread
                .map(|t| crate::model_chat::compaction::select(t, mode, &[], size))
                .unwrap_or_default();
            let mut budget = crate::model_chat::compaction::budget(
                mode,
                thread.map_or(&[], |t| t.past.as_slice()),
                &[],
                size.with_prefix(projection.text.len()),
                &projection,
            );
            budget.notes = manifest;
            budget.guide = assembly.selection;
            budget.specialized = draft.specialized;
            budget.directory_bytes = directory_bytes;
            budget.file_text_bytes = file_text_bytes;
            budget.tool_bytes = bytes.saturating_sub(draft.text_bytes);
            budget
        };
        let Some(id) = draft.conversation_id else {
            return Ok(preview(None));
        };
        if let Some(history) = &self.history {
            history.check_session_owner(&id, draft.note_owner.as_deref())?;
        }
        let measure = |t: &crate::model_chat::Thread| {
            let mut budget = preview(Some(t));
            budget.last_steps.clone_from(&t.last_steps);
            if mode == HistoryMode::Messages {
                budget.omitted_turns += t.earlier_turns.unwrap_or(0);
            }
            budget.last_model = t.last_usage.clone();
            budget
        };
        if let Some(t) = self.lock()?.threads.get(&id) {
            return if t.scope == scope {
                Ok(measure(t))
            } else {
                Err(err("model_thread_changed"))
            };
        }
        self.history()?
            .checkpoint(&id, &scope)?
            .as_ref()
            .map(measure)
            .ok_or_else(|| err("model_thread_changed"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turn(question: &str, answer: &str) -> Past {
        Past {
            input: Question {
                question: question.into(),
                files: vec![],
            },
            answer: answer.into(),
        }
    }

    #[test]
    fn protect_current_tool_work_and_keep_only_a_contiguous_recent_history() {
        let past = [
            turn("old", "x"),
            turn(&"卷".repeat(24000), "旧"),
            turn("new", "答"),
        ];
        let tools = [turn("查流水", "read")];
        let draft = Size::input(72000, &[], HistoryMode::Messages);
        let budget = plan(HistoryMode::Messages, &past, &tools, draft);
        assert_eq!((budget.included_turns, budget.omitted_turns), (1, 2));
        assert_eq!(budget.history_bytes, "new答".len());
        assert_eq!(budget.input_bytes, 72000 + "查流水read".len());
        assert!(budget.check().is_ok());
        let too_large = Size::input(API_TEXT_BYTES, &[], HistoryMode::Messages);
        assert_eq!(
            plan(HistoryMode::Messages, &[], &tools, too_large)
                .check()
                .unwrap_err()
                .code,
            "model_context_too_long"
        );
    }

    #[test]
    fn web_counts_only_this_submission_and_file_sizes_follow_the_api_transport() {
        let file = FileRef {
            id: "m".into(),
            name: "证据.txt".into(),
            mime: "text/plain".into(),
            size: 65,
            digest: "d".into(),
        };
        let files = [file];
        let web = HistoryMode::ProviderSession;
        let api = HistoryMode::Messages;
        let recent = [turn("不在网页提交量内", "好")];
        let web_budget = plan(web, &recent, &[], Size::input(WEB_TEXT_BYTES, &files, web));
        assert_eq!(
            (web_budget.input_bytes, web_budget.history_bytes),
            (WEB_TEXT_BYTES, 0)
        );
        assert!(web_budget.check().is_ok());
        assert!(
            plan(web, &[], &[], Size::input(WEB_TEXT_BYTES + 1, &[], web))
                .check()
                .is_err()
        );
        assert_eq!(Size::input(3, &files, api).text, 3 + 65 + "证据.txt".len());
        let mut image = files[0].clone();
        image.mime = "image/png".into();
        image.size = ATTACHMENT_BYTES;
        let prior = [Past {
            input: Question {
                question: "prior".into(),
                files: files.into(),
            },
            answer: "ok".into(),
        }];
        let budget = plan(api, &prior, &[], Size::input(3, &[image], api));
        assert_eq!((budget.input_bytes, budget.omitted_turns), (3, 1));
        assert!(budget.check().is_ok());
    }
}

#[cfg(test)]
mod instructions_tests {
    use super::*;
    #[test]
    fn priority_is_stable_across_notes_history_and_tool_guidance() {
        let plan = Instructions {
            core: "权限".into(),
            transfer: "历史".into(),
            help: "说明".into(),
            status: String::new(),
        };
        let compact = plan.assemble(12, 6);
        assert_eq!(compact.text, "权限");
        assert!(compact.include_notes);
        assert!(compact.selection.transfer_omitted);
        assert_eq!(compact.selection.mode, Some(GuideMode::Tools));
        let short = plan.assemble(11, 6);
        assert_eq!(short.text, "权限");
        assert!(!short.include_notes);
        let exact = plan.assemble(24, 6);
        assert_eq!(exact.text, "历史说明权限");
        assert_eq!(exact.selection.transfer_bytes, 6);
        assert!(!exact.selection.transfer_omitted);
        let no_room = plan.assemble(5, 0);
        assert!(no_room.text.is_empty());
        assert_eq!(no_room.selection.mode, Some(GuideMode::Omitted));
    }
}
