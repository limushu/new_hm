//! A trusted capability can prepare a local result. The common runner owns
//! cancellation, progress and failure reporting. No results enter model context.
use super::{
    extensions::{InspectionScope, LocalTask},
    permissions, Step, TurnRunner,
};
use crate::model_chat::{err, Event, Scope};
use hm_runtime::platform::DriverResult;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

impl TurnRunner<'_> {
    pub(super) async fn execute_local(
        &self,
        task: Box<dyn LocalTask>,
        owner: Option<&str>,
        scope: &Scope,
        step: &mut Step,
        mut cancel: tokio::sync::watch::Receiver<bool>,
    ) -> DriverResult<()> {
        let target = InspectionScope {
            owner: owner
                .filter(|s| !s.is_empty())
                .ok_or_else(|| err("sync_account_changed"))?
                .into(),
            case: scope.case_id.clone(),
            history: self.chat.history()?.clone(),
        };
        let stop = Arc::new(AtomicBool::new(false));
        let flag = stop.clone();
        let mut prepared = step.clone();
        let (updates, mut stream) = tokio::sync::mpsc::channel(8);
        let mut work = tokio::task::spawn_blocking(move || {
            task.execute(&target, flag, &mut prepared, &|message| {
                let _ = updates.try_send(message.to_owned());
            })?;
            Ok::<_, hm_runtime::platform::DriverError>(prepared)
        });
        loop {
            tokio::select! {
                biased;
                _=cancel.changed()=>{
                    stop.store(true,Ordering::Relaxed);
                    return Ok(());
                }
                Some(message)=stream.recv()=>{
                    let status=Step{label:step.label.clone(),detail:message,..Default::default()};
                    if let Err(e)=(self.events)(Event::Step(Box::new(status))){
                        stop.store(true,Ordering::Relaxed);
                        return Err(e);
                    }
                }
                result=&mut work=>{
                    match result.map_err(|_|err("research_interrupted"))? {
                        Ok(value)=>*step=value,
                        Err(e)=>step.detail=format!("{} {}",step.label,permissions::inspection_error(&e.code)),
                    }
                    return Ok(());
                }
            }
        }
    }
}
