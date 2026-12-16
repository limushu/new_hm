//! Only the driver knows if a request failed *before* transmission.
//! Never repeat a decision, a submitted checkpoint or a stream with output.
use super::{directions, TurnRunner};
use crate::model_chat::{err, jobs::Job, Event, Exchange, ModelDriver, Outcome, Sink};
use hm_runtime::platform::DriverResult;
use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
use tokio::sync::watch;

const DELAYS: [Duration; 2] = [Duration::from_millis(300), Duration::from_millis(900)];
const START_BUDGET: Duration = Duration::from_secs(15);

pub(super) struct Completed {
    pub out: Outcome,
    pub retries: u8,
    pub elapsed_ms: u64,
}

impl TurnRunner<'_> {
    pub(super) async fn execute_exchange(
        &self,
        driver: &dyn ModelDriver,
        job: &Job,
        request: Exchange<'_>,
        mut cancel: watch::Receiver<bool>,
        emit: &Sink<'_>,
    ) -> DriverResult<Completed> {
        let start = Instant::now();
        let mut retries = 0usize;
        let out = loop {
            if *cancel.borrow() {
                break directions::stopped();
            }
            job.check_round(self.chat)?;
            let contacted = AtomicBool::new(false);
            let checkpoint = |point: &str, action| {
                contacted.store(true, Ordering::SeqCst);
                (request.record)(point, action)
            };
            let stream = |event| {
                contacted.store(true, Ordering::SeqCst);
                emit(event)
            };
            let exchange = Exchange {
                record: &checkpoint,
                ..request
            };
            let started = Instant::now();
            let result = driver.run(exchange, cancel.clone(), &stream).await;
            let status = match &result {
                Ok(out) => out.state.into(),
                Err(_) if *cancel.borrow() => crate::model_chat::history::activity::Status::Stopped,
                Err(_) => crate::model_chat::history::activity::Status::Failed,
            };
            self.trace.model(
                driver.id(),
                started,
                status,
                retries as u8,
                result.as_ref().ok().and_then(|out| out.usage.clone()),
            );
            let failure = match result {
                Ok(done) => break done,
                Err(e) => e,
            };
            if *cancel.borrow() {
                break directions::stopped();
            }
            let Some(delay) = DELAYS.get(retries).copied() else {
                return Err(failure);
            };
            if job.active_settings().is_some_and(|p| !p.effective.retry)
                || contacted.load(Ordering::SeqCst)
                || request.checkpoint.is_some()
                || request.decision.is_some()
                || start.elapsed() + delay > START_BUDGET
                || !driver.retry_before_delivery(&failure)
            {
                return Err(failure);
            }
            (self.events)(Event::Retrying((retries + 1) as u8))?;
            tokio::select! {biased;
                _=cancel.changed()=>break directions::stopped(),
                _=tokio::time::sleep(delay)=>{}
            }
            if start.elapsed() > START_BUDGET {
                return Err(failure);
            }
            job.check_leases(self.chat, self.model)?;
            job.verify_settings(self.chat, self.model)?;
            if job.notes.manifest.bytes > 0 {
                let owner = job
                    .tool_owner
                    .as_deref()
                    .ok_or_else(|| err("sync_account_changed"))?;
                let fresh =
                    self.chat
                        .history()?
                        .notes_snapshot(owner, &job.scope, &job.view.text)?;
                if job.notes.manifest.versions != fresh.manifest.versions {
                    return Err(err("agent_lease_changed"));
                }
            }
            // The original exchange is immutable. Each attempt passes through
            // the driver again to verify endpoint, identity and attachments.
            retries += 1;
        };
        if retries > 0 {
            (self.events)(Event::Retrying(0))?;
        }
        Ok(Completed {
            out,
            retries: retries as u8,
            elapsed_ms: start.elapsed().as_millis().try_into().unwrap_or(u64::MAX),
        })
    }
}
