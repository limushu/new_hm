use super::*;

impl Work {
    pub(super) fn refresh(&self, db: &Connection, live: &Live, run: &mut Run) -> DriverResult<()> {
        let mut changed = false;
        for item in &mut run.items {
            if item.phase.pending()
                || live.contains_key(&item.request)
                || matches!(
                    item.phase,
                    Phase::Stopped | Phase::Failed | Phase::Interrupted
                )
            {
                continue;
            }
            let scope = RequestScope {
                id: &item.request,
                owner: &self.owner,
                case_id: &self.scope.case_id,
                provider: &run.provider,
                connection: &run.connection,
                session: item.session.as_deref(),
            };
            let receipt = Receipts::get_on(db, scope).map_err(storage)?;
            let phase = if let Some(proof) = receipt {
                HistoryStore::check_owner_on(db, &proof.session, Some(&self.owner))?;
                item.session = Some(proof.session);
                match proof.progress {
                    Progress::Complete => Phase::Complete,
                    Progress::Length => Phase::Truncated,
                    // Preserve the provider receipt, but never reattach a step that was stopped.
                    Progress::Waiting | Progress::Receiving if item.phase == Phase::Stopping => {
                        Phase::Stopped
                    }
                    Progress::Waiting => Phase::Waiting,
                    Progress::Receiving => Phase::Receiving,
                }
            } else if item.phase == Phase::Stopping {
                Phase::Stopped
            } else {
                Phase::Interrupted
            };
            if phase != item.phase {
                item.phase = phase;
                if !matches!(phase, Phase::Waiting | Phase::Receiving) {
                    item.ended = Some(now());
                }
                changed = true;
            }
        }
        if changed {
            // Receipts may arrive while a user edits a different, held step.
            // Only changes to instructions or scheduling invalidate that edit.
            self.save(db, run)?
        }
        Ok(())
    }
}
impl Run {
    pub(super) fn change(&mut self, change: Change) -> DriverResult<Vec<String>> {
        let item = |items: &mut [Item], index: usize| -> DriverResult<()> {
            if !items.get(index).is_some_and(|m| m.phase.pending()) {
                return Err(stale());
            }
            Ok(())
        };
        let mut stop = vec![];
        let mut cancel = |it: &mut Item| {
            if it.phase == Phase::Running {
                it.phase = Phase::Stopping;
                stop.push(it.request.clone());
            } else if it.phase.pending() || matches!(it.phase, Phase::Waiting | Phase::Receiving) {
                // Detach from the board. Do not erase a provider receipt.
                it.phase = Phase::Stopped;
                it.ended = Some(now());
            }
        };
        match change {
            Change::Pause => self.paused = true,
            Change::Resume => self.paused = false,
            Change::StopAll => {
                self.paused = true;
                for it in &mut self.items {
                    cancel(it)
                }
            }
            Change::Stop { index } => {
                let target = self.items.get_mut(index).ok_or_else(stale)?;
                if !(target.phase.pending()
                    || matches!(
                        target.phase,
                        Phase::Running | Phase::Waiting | Phase::Receiving
                    ))
                {
                    return Err(stale());
                }
                cancel(target)
            }
            Change::Release { index } => {
                item(&mut self.items, index)?;
                self.items[index].phase = Phase::Queued;
            }
            Change::Hold { index } => {
                item(&mut self.items, index)?;
                self.items[index].phase = Phase::Held;
            }
            Change::Assign { index, member } => {
                item(&mut self.items, index)?;
                if member >= self.plan.members.len() {
                    return Err(invalid());
                }
                self.plan.steps[index].member = member;
            }
            Change::Message { index, body } => {
                item(&mut self.items, index)?;
                validate(&body, 800)?;
                let notes = &mut self.items[index].notes;
                if notes.len() >= 8 {
                    return Err(err("agent_board_limit"));
                }
                notes.push(body);
            }
        }
        self.touch();
        Ok(stop)
    }
}
fn list(
    db: &Connection,
    owner: &str,
    parent: &str,
    before: Option<i64>,
) -> DriverResult<(Vec<Run>, bool)> {
    let mut stmt=db.prepare("SELECT body FROM work_runs WHERE owner=? AND parent=? AND (?3 IS NULL OR json_extract(body,'$.started')<?3)
        ORDER BY json_extract(body,'$.started') DESC,rowid DESC LIMIT 9").map_err(storage)?;
    let rows = stmt
        .query_map(params![owner, parent, before], |r| r.get::<_, String>(0))
        .map_err(storage)?;
    let mut runs = vec![];
    for row in rows {
        runs.push(serde_json::from_str(&row.map_err(storage)?).map_err(storage)?);
    }
    let more = runs.len() > 8;
    runs.truncate(8);
    Ok((runs, more))
}

impl ModelChat {
    pub(super) fn stop_requests(
        &self,
        live: std::sync::MutexGuard<'_, Live>,
        stop: Vec<String>,
    ) -> DriverResult<()> {
        for request in &stop {
            if let Some(flag) = live.get(request) {
                flag.store(true, std::sync::atomic::Ordering::SeqCst)
            }
        }
        drop(live);
        for request in stop {
            self.cancel(&request)?;
        }
        Ok(())
    }

    pub async fn board(
        &self,
        owner: &str,
        case: &str,
        provider: &str,
        connection: &str,
        parent: &str,
        action: Action,
    ) -> DriverResult<(Panel, Option<Work>)> {
        let scope = Scope {
            case_id: case.into(),
            provider: provider.into(),
            connection: connection.into(),
        };
        let history = self.history()?;
        history.check_session_owner(parent, Some(owner))?;
        let thread = history.checkpoint(parent, &scope)?.ok_or_else(stale)?;
        let driver = self.driver(provider)?;
        let cap = driver.capabilities();
        let supported = cap.installed
            && cap.background_tasks
            && cap.history == super::super::HistoryMode::Messages;
        let mut model = thread.model;
        if matches!(
            action,
            Action::Preview { .. }
                | Action::Start { .. }
                | Action::PreviewAside { .. }
                | Action::AskAside { .. }
        ) {
            if !supported {
                return Err(err("automation_model_unsupported"));
            }
            let access = driver.scheduled_access(model.as_deref()).await?;
            if access.status != "ready" || access.connection.as_deref() != Some(connection) {
                return Err(err("model_connection_required"));
            }
            model = access.model;
            if model.as_deref().is_none_or(str::is_empty) {
                return Err(err("research_model_invalid"));
            }
        }
        let mut conn = history.open()?;
        let live = self.board.lock().map_err(storage)?;
        let db = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        store::verify(&db, owner, &scope, parent)?;
        let work = |id: String| Work {
            owner: owner.into(),
            scope: scope.clone(),
            parent: parent.into(),
            id,
        };
        let mut launch = None;
        let mut before = None;
        let mut stop = vec![];
        let mut preview = None;
        let mut answer = None;
        let mut start = None;
        match action {
            Action::PreviewAside { request } => {
                preview = Some(aside::preview(&db, parent, owner, &scope, &request)?);
            }
            Action::ReadAside { base } => {
                let current = work(base.id.clone());
                let mut run = current.get(&db)?;
                current.refresh(&db, &live, &mut run)?;
                answer = Some(current.aside_answer(&db, &run, &base)?);
            }
            Action::AskAside {
                question,
                selection,
                model: approved,
                include,
            } => {
                let plan =
                    aside::prepare(&db, parent, owner, &scope, &selection, question, include)?;
                start = Some((
                    plan,
                    selection,
                    Some(approved),
                    Some(aside::Aside { include }),
                ));
            }
            Action::Status { before: value } => before = value,
            Action::Save { plan, base } => store::save(&db, owner, case, base, plan)?,
            Action::Remove { base } => store::remove(&db, owner, case, base)?,
            Action::Preview { request } => {
                preview = Some(store::preview(&db, parent, &scope, &request)?)
            }
            Action::Start {
                plan,
                selection,
                model,
            } => start = Some((plan, selection, model, None)),
            Action::Update { base, change } => {
                let current = work(base.id);
                let mut run = current.get(&db)?;
                current.refresh(&db, &live, &mut run)?;
                if run.base.version != base.version || !run.is_open() {
                    return Err(stale());
                }
                if run.aside.is_some()
                    && !matches!(
                        change,
                        Change::StopAll | Change::Stop { .. } | Change::Resume | Change::Pause
                    )
                {
                    return Err(stale());
                }
                let wake = matches!(change, Change::Resume | Change::Release { .. });
                stop = run.change(change)?;
                current.save(&db, &run)?;
                if wake && !run.paused {
                    launch = Some(current)
                }
            }
        }
        if let Some((plan, selection, approved, aside)) = start {
            plan.validate(true)?;
            if approved != model
                || (aside.is_none()
                    && store::preview(&db, parent, &scope, &selection.request)?
                        .selection
                        .digest
                        != selection.digest)
            {
                return Err(stale());
            }
            if Uuid::parse_str(&selection.token).is_err()
                || db
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM work_runs WHERE id=?)",
                        [&selection.token],
                        |r| r.get::<_, bool>(0),
                    )
                    .map_err(storage)?
            {
                return Err(stale());
            }
            let current = work(selection.token);
            let items = plan.steps.iter().map(Item::new).collect();
            let run = Run {
                    base: Version {
                        id: current.id.clone(),
                        version: key(),
                    },
                    source: parent.into(),
                    plan,
                    model: model.clone(),
                    provider: provider.into(),
                    connection: connection.into(),
                    checkpoint: selection.request,
                    digest: selection.digest,
                    aside,
                    started: db.query_row("SELECT max(?,coalesce(max(json_extract(body,'$.started')),0)+1) FROM work_runs WHERE parent=? AND owner=?",params![now(),parent,owner],|r|r.get(0)).map_err(storage)?,
                    items,
                    paused: false,
                };
            current.save(&db, &run)?;
            launch = Some(current);
        }
        let (mut runs, more) = list(&db, owner, parent, before)?;
        let mut summaries = HashMap::new();
        for run in &mut runs {
            let current = work(run.base.id.clone());
            current.refresh(&db, &live, run)?;
            for item in &run.items {
                if matches!(item.phase, Phase::Complete | Phase::Truncated) {
                    let sample:String=db.query_row("SELECT substr(answer,1,420) FROM turns WHERE session_id=? AND request_id=?",
                        params![item.session,item.request],|r|r.get(0)).map_err(storage)?;
                    summaries.insert(item.request.clone(), privacy::display(sample));
                }
            }
        }
        let origin=db.query_row("SELECT w.parent FROM work_runs w JOIN sessions s ON w.parent=s.id,
            json_each(w.body,'$.items') a WHERE w.owner=? AND s.case_id=? AND json_extract(a.value,'$.session')=? LIMIT 1",
            params![owner,case,parent],|r|r.get(0)).optional().map_err(storage)?;
        let saved = store::plans(&db, owner, case)?;
        db.commit().map_err(storage)?;
        self.stop_requests(live, stop)?;
        Ok((
            Panel {
                saved,
                runs,
                preview,
                answer,
                model,
                supported,
                more,
                origin,
                summaries,
            },
            launch,
        ))
    }
}
