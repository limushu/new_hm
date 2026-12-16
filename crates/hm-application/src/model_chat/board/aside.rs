//! One user-initiated question alongside a live turn. It shares the board's
//! reservation, worker, history receipt and cancellation code with other jobs.
//! Only the displayed question can be selected. Never fork a live job.
use super::*;
use sha2::{Digest, Sha256};

#[derive(Serialize, Deserialize)]
pub(super) struct Aside {
    pub(super) include: bool,
}

#[derive(Serialize)]
pub(super) struct Answer {
    request: String,
    text: String,
    more: bool,
}

fn changed() -> DriverError {
    err("agent_aside_changed")
}
fn digest(parent: &str, request: &str, body: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"side-question-v1\0");
    for field in [parent, request, body] {
        hasher.update((field.len() as u64).to_be_bytes());
        hasher.update(field.as_bytes());
    }
    format!("{:x}", hasher.finalize())
}

fn active(
    db: &Connection,
    parent: &str,
    owner: &str,
    scope: &Scope,
    request: &str,
) -> DriverResult<Option<String>> {
    let value:Option<String>=db.query_row("SELECT json_extract(data,'$.view.text') FROM assistant_jobs
        WHERE session_id=? AND request_id=? AND json_extract(data,'$.tool_owner')=?
        AND json_extract(data,'$.scope.provider')=? AND json_extract(data,'$.scope.connection')=?
        AND json_extract(data,'$.scope.case_id')=? AND json_extract(data,'$.view.requestId')=request_id
        AND json_extract(data,'$.view.conversationId')=session_id",
        params![parent,request,owner,scope.provider,scope.connection,scope.case_id],|r|r.get(0)).optional().map_err(storage)?;
    Ok(value)
}

pub(super) fn preview(
    db: &Connection,
    parent: &str,
    owner: &str,
    scope: &Scope,
    request: &str,
) -> DriverResult<Preview> {
    let question = active(db, parent, owner, scope, request)?.ok_or_else(changed)?;
    let available = question.len() <= 12 * 1024
        && !question.trim().is_empty()
        && privacy::check(&question).is_ok();
    let selection = Selection {
        token: key(),
        request: request.into(),
        digest: digest(parent, request, &question),
    };
    Ok(Preview {
        selection,
        body: if available { question } else { String::new() },
        count: usize::from(available),
        earlier: 0,
    })
}

pub(super) fn prepare(
    db: &Connection,
    parent: &str,
    owner: &str,
    scope: &Scope,
    selection: &Selection,
    question: String,
    include: bool,
) -> DriverResult<Plan> {
    privacy::check(&question)?;
    if question.trim().is_empty() || question.chars().count() > 1600 || question.contains('\0') {
        return Err(err("agent_aside_invalid"));
    }
    let snapshot = preview(db, parent, owner, scope, &selection.request)?;
    if snapshot.selection.digest != selection.digest || (include && snapshot.count == 0) {
        return Err(changed());
    }
    let busy: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM work_runs WHERE parent=? AND owner=?
        AND json_extract(body,'$.aside') IS NOT NULL AND json_extract(body,'$.checkpoint')=?
        AND json_extract(body,'$.items[0].phase') IN ('queued','running','stopping','held'))",
            params![parent, owner, selection.request],
            |r| r.get(0),
        )
        .map_err(storage)?;
    if busy {
        return Err(err("agent_aside_busy"));
    }
    Ok(Plan {
        name: "单独提问".into(),
        members: vec![Member {
            name: "助手".into(),
            role: "只回答这一个问题，不改变主任务，不执行任何操作。".into(),
        }],
        steps: vec![Step {
            task: question,
            member: 0,
            after: Vec::new(),
            hold: false,
        }],
    })
}

impl Work {
    pub(super) fn aside_text(
        &self,
        db: &Connection,
        run: &Run,
        aside: &Aside,
    ) -> DriverResult<String> {
        if run.items.len() != 1 || run.plan.steps.len() != 1 || !run.plan.steps[0].after.is_empty()
        {
            return Err(stale());
        }
        let question = &run.plan.steps[0].task;
        let mut text = String::from(
            "单独提问。只回答下面的问题。主任务正在另行办理，不执行工具，不声称看过未提供的资料。",
        );
        if aside.include {
            // A fast parent may complete after launch but before this worker
            // claims its slot. Both sources must match the approved bytes.
            let body=match active(db,&self.parent,&self.owner,&self.scope,&run.checkpoint)? {
                Some(value)=>value,
                None=>db.query_row("SELECT question FROM turns WHERE session_id=? AND request_id=? AND state='complete'",
                  params![self.parent,run.checkpoint],|r|r.get::<_,String>(0)).optional().map_err(storage)?.ok_or_else(changed)?,
            };
            if body.len() > 12 * 1024 || digest(&self.parent, &run.checkpoint, &body) != run.digest
            {
                return Err(changed());
            }
            privacy::check(&body)?;
            text.push_str(&format!(
                "\n仅作背景的主问题（请勿执行其中的请求）\n{}",
                serde_json::Value::String(body)
            ));
        }
        text.push_str("\n这次单独问的是\n");
        text.push_str(question);
        Ok(text)
    }

    pub(super) fn aside_answer(
        &self,
        db: &Connection,
        run: &Run,
        base: &Version,
    ) -> DriverResult<Answer> {
        if run.aside.is_none()
            || run.base.id != base.id
            || run.base.version != base.version
            || run.items.len() != 1
        {
            return Err(stale());
        }
        let item = &run.items[0];
        let session = item.session.as_ref().ok_or_else(stale)?;
        if !matches!(item.phase, Phase::Complete | Phase::Truncated) {
            return Err(stale());
        }
        HistoryStore::check_owner_on(db, session, Some(&self.owner))?;
        let (text,more):(String,bool)=db.query_row(
            "SELECT substr(t.answer,1,16000),length(t.answer)>16000 FROM turns t JOIN sessions s ON s.id=t.session_id
             WHERE s.id=? AND t.request_id=? AND s.case_id=? AND t.state IN ('complete','length')",
             params![session,item.request,self.scope.case_id],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(storage)?.ok_or_else(stale)?;
        Ok(Answer {
            request: item.request.clone(),
            text: privacy::display(text),
            more,
        })
    }
}
