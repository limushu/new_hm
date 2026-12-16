//! A trusted capability can prepare a local result. The common runner owns
//! cancellation, progress and failure reporting. Only the bounded report reaches the model.
use super::{
    extensions::{InspectionScope, LocalReport, LocalTask},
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
    ) -> DriverResult<LocalReport> {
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
            let report = task.execute(&target, flag, &mut prepared, &|message| {
                let _ = updates.try_send(message.to_owned());
            })?;
            Ok::<_, hm_runtime::platform::DriverError>((prepared, report))
        });
        loop {
            tokio::select! {
                biased;
                _=cancel.changed()=>{
                    stop.store(true,Ordering::Relaxed);
                    return Ok(LocalReport::Blocked("用户已停止操作。"));
                }
                Some(message)=stream.recv()=>{
                    let status=Step{label:step.label.clone(),detail:message,..Default::default()};
                    if let Err(e)=(self.events)(Event::Step(Box::new(status))){
                        stop.store(true,Ordering::Relaxed);
                        return Err(e);
                    }
                }
                result=&mut work=>{
                    return Ok(match result.map_err(|_|err("research_interrupted"))? {
                        Ok((value, report))=>{*step=value;report},
                        Err(e)=>LocalReport::Blocked(permissions::inspection_error(&e.code)),
                    });
                }
            }
        }
    }
}
