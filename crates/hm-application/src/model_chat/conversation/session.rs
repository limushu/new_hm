//! Application boundary for actions on a saved conversation. A renderer may
//! supply a session id but never an owner. The host supplies identity again
//! for each action, including actions entered through document and message UI.
use crate::model_chat::{
    agent::MessageDraft, documents::WordSelection, history::SavedTurn, ModelChat,
};
use crate::workspace::WorkspaceCell;
use hm_core::Store;
use hm_runtime::platform::DriverResult;

pub struct SessionAccess<'a> {
    chat: &'a ModelChat,
    owner: String,
    id: &'a str,
}
impl ModelChat {
    pub fn session<'a>(&'a self, owner: &str, id: &'a str) -> DriverResult<SessionAccess<'a>> {
        if owner.is_empty() {
            return Err(crate::model_chat::err("sync_account_changed"));
        }
        self.history()?.check_session_owner(id, Some(owner))?;
        Ok(SessionAccess {
            chat: self,
            id,
            owner: owner.to_owned(),
        })
    }
}

impl SessionAccess<'_> {
    pub fn turns(&self) -> DriverResult<Vec<SavedTurn>> {
        self.chat.history()?.turns(self.id)
    }

    pub fn locate_source(
        &self,
        store: &impl crate::model_chat::attachments::CaseFiles,
        case: &str,
        turn: usize,
        step: usize,
    ) -> DriverResult<crate::model_chat::attachments::Location> {
        let source = self
            .chat
            .history()?
            .case_step(case, self.id, turn, step)?
            .source
            .ok_or_else(|| crate::model_chat::err("model_thread_changed"))?;
        if source.origin.as_deref() == Some("resource.read") {
            return crate::model_chat::resources::locate(
                self.chat.history()?,
                &self.owner,
                case,
                &source,
            );
        }
        crate::model_chat::attachments::locate(store, case, &source)
    }

    pub fn review_work(
        &self,
        store: &Store,
        case: &str,
        turn: usize,
        review: crate::model_chat::case_work::Review,
    ) -> DriverResult<crate::model_chat::case_work::Receipt> {
        self.chat
            .history()?
            .review_work(store, &self.owner, case, self.id, turn, review)
    }

    pub fn message_draft(&self, draft: &str) -> DriverResult<MessageDraft> {
        self.chat.history()?.message_draft(self.id, draft)
    }

    pub fn archive_transcript(&self, store: &Store, case: &str) -> DriverResult<String> {
        self.chat.archive_transcript(store, case, self.id)
    }

    pub fn reject_word_edit(&self, case: &str, turn: usize) -> DriverResult<()> {
        self.chat.history()?.reject_word_edit(case, self.id, turn)
    }

    pub fn commit_word_selection(
        &self,
        store: &Store,
        case: &str,
        turn: usize,
        approval: WordSelection<'_>,
    ) -> DriverResult<String> {
        self.chat
            .commit_word_selection(store, case, self.id, turn, approval)
    }

    pub async fn archive_document(
        &self,
        workspace: &WorkspaceCell,
        case: &str,
        turn: usize,
        name: &str,
    ) -> DriverResult<String> {
        self.chat
            .archive_document(workspace, case, self.id, turn, name)
            .await
    }

    pub(crate) async fn open_draft(
        &self,
        case: &str,
        turn: usize,
        name: &str,
    ) -> DriverResult<Vec<u8>> {
        let history = self.chat.history()?;
        if let Some(content) = history.word_draft(case, self.id, turn, name)? {
            return Ok(content);
        }
        let original = self.chat.document_bytes(case, self.id, turn, name).await?;
        history.save_word_draft(case, self.id, turn, name, None, &original)?;
        self.draft(case, turn, name)
    }

    pub(crate) fn draft(&self, case: &str, turn: usize, name: &str) -> DriverResult<Vec<u8>> {
        self.chat
            .history()?
            .word_draft(case, self.id, turn, name)?
            .ok_or_else(|| crate::model_chat::err("model_document_missing"))
    }

    pub(crate) fn save_draft(
        &self,
        case: &str,
        turn: usize,
        name: &str,
        expected: &str,
        bytes: &[u8],
    ) -> DriverResult<()> {
        self.chat
            .history()?
            .save_word_draft(case, self.id, turn, name, Some(expected), bytes)
    }

    pub async fn document_bytes(
        &self,
        case: &str,
        turn: usize,
        name: &str,
    ) -> DriverResult<Vec<u8>> {
        if let Some(saved) = self.chat.history()?.word_draft(case, self.id, turn, name)? {
            return Ok(saved);
        }
        self.chat.document_bytes(case, self.id, turn, name).await
    }
}
