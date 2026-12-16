//! Local-only access to one waiting names list. The caller cannot supply a
//! path, locator, version, provider, arbitrary tool name or a read grant.
use super::{err, Disclosure, Job, Scope, Tool};
use crate::model_chat::{
    agent::extensions::Candidate, history::storage, sources::photos::Address, ModelChat,
};
use hm_runtime::platform::DriverResult;
use rusqlite::{params, OptionalExtension};

impl Job {
    fn waiting_photo(&self, owner: &str, addr: &Address) -> DriverResult<(String, Candidate)> {
        let changed = || err("model_choice_changed");
        let req = self.request().ok_or_else(changed)?;
        let Tool::Extension { name, .. } = &req.call else {
            return Err(changed());
        };
        let preview = req.inspection.as_ref().ok_or_else(changed)?;
        let limits = req.view.name_selection.as_ref().ok_or_else(changed)?;
        if self.tool_owner.as_deref() != Some(owner)
            || owner.is_empty()
            || req.id != addr.choice
            || req.id != self.checkpoint
            || self.view.conversation_id != addr.session
            || self.view.interaction != self.permission_prompt()?.interaction
            || req.view.capability != *name
            || preview.disclosure != Some(Disclosure::Names)
            || limits.scope != preview.local_scope
            || !limits.photos.contains(&addr.row)
            || limits.readable.contains(&addr.row)
        {
            return Err(changed());
        }
        req.check_target(&self.scope, req.view.model.as_deref().unwrap_or_default())?;
        let index = addr.row.checked_sub(1).ok_or_else(changed)?;
        let row = preview.rows.get(index).ok_or_else(changed)?;
        if req.view.preview.get(index) != Some(&row.text) || !row.locator["photo"].is_object() {
            return Err(changed());
        }
        Ok((name.clone(), row.clone()))
    }
}

impl ModelChat {
    pub fn directory_photo(&self, owner: &str, case: &str, addr: Address) -> DriverResult<Vec<u8>> {
        let history = self.history()?;
        let changed = || err("model_choice_changed");
        let scope = history
            .open()?
            .query_row(
                "SELECT provider,connection FROM sessions WHERE id=? AND case_id=?",
                params![addr.session, case],
                |r| {
                    Ok(Scope {
                        case_id: case.to_owned(),
                        provider: r.get(0)?,
                        connection: r.get(1)?,
                    })
                },
            )
            .optional()
            .map_err(storage)?
            .ok_or_else(changed)?;
        let staged = || {
            history.check_session_owner(&addr.session, Some(owner))?;
            let job = self.job(&scope, Some(&addr.session))?.ok_or_else(changed)?;
            if job.scope != scope {
                return Err(changed());
            }
            job.waiting_photo(owner, &addr)
        };
        let (name, row) = staged()?;
        let bytes = self.extensions.local_image(&name, &row)?;
        let (now, live) = staged()?;
        if now != name || row.text != live.text || row.locator != live.locator {
            return Err(changed());
        }
        Ok(bytes)
    }
}
