//! One post-commit coordination path for every business writer and platform.
use crate::AppState;
use hm_application::agenda::{
    CalendarLink, CalendarService, CalendarStatus, NotificationService, NotificationSnapshot,
    NotificationStatus,
};
mod runtime;
use hm_runtime::{
    platform::{Authorization, CalendarTarget, DriverError, DriverResult},
    ActivityGate,
};
use runtime::publish;
pub(crate) use runtime::{changed, setup};
use serde::Serialize;
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Mutex,
};
use tauri::{AppHandle, Emitter, Manager};
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgendaStatus {
    notifications: NotificationStatus,
    calendar: CalendarStatus,
}
pub struct AgendaState {
    notifications: Mutex<NotificationService>,
    calendar: Mutex<DriverResult<CalendarService>>,
    status: Mutex<AgendaStatus>,
    changes: AtomicU64,
    gate: ActivityGate,
}
fn unavailable() -> DriverError {
    DriverError::invalid_state("agenda_unavailable")
}
async fn run<T: Send + 'static>(
    app: AppHandle,
    action: impl FnOnce(&AppHandle, &AgendaState) -> DriverResult<T> + Send + 'static,
) -> DriverResult<T> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AgendaState>();
        action(&app, &state)
    })
    .await
    .map_err(|_| unavailable())?
}
#[tauri::command]
pub fn agenda_status(app: AppHandle) -> DriverResult<AgendaStatus> {
    app.state::<AgendaState>()
        .status
        .lock()
        .map(|s| s.clone())
        .map_err(|_| unavailable())
}
#[tauri::command]
pub fn agenda_refresh(app: AppHandle) -> DriverResult<AgendaStatus> {
    changed(&app);
    agenda_status(app)
}
#[tauri::command]
pub async fn agenda_request_notifications(app: AppHandle) -> DriverResult<Authorization> {
    run(app, |app, state| {
        let permission = state
            .notifications
            .lock()
            .map_err(|_| unavailable())?
            .request_authorization()?;
        state
            .status
            .lock()
            .map_err(|_| unavailable())?
            .notifications
            .authorization = permission;
        changed(app);
        publish(app);
        Ok(permission)
    })
    .await
}
#[tauri::command]
pub async fn agenda_notification_settings(app: AppHandle) -> DriverResult<()> {
    run(app, |_, s| {
        s.notifications
            .lock()
            .map_err(|_| unavailable())?
            .open_settings()
    })
    .await
}
#[tauri::command]
pub async fn agenda_calendar_targets(app: AppHandle) -> DriverResult<Vec<CalendarTarget>> {
    run(app, |app, state| {
        let mut calendar = state.calendar.lock().map_err(|_| unavailable())?;
        let service = calendar.as_mut().map_err(|e| e.clone())?;
        let result = service.request_targets();
        state.status.lock().map_err(|_| unavailable())?.calendar = service.status()?;
        publish(app);
        result
    })
    .await
}
#[tauri::command]
pub async fn agenda_calendar_link(
    app: AppHandle,
    event_id: String,
) -> DriverResult<Option<CalendarLink>> {
    run(app, move |_, state| {
        state
            .calendar
            .lock()
            .map_err(|_| unavailable())?
            .as_ref()
            .map(|service| service.link(&event_id))
            .map_err(|e| e.clone())
    })
    .await
}
#[tauri::command]
pub async fn agenda_calendar_attach(
    app: AppHandle,
    event_id: String,
    target_id: String,
) -> DriverResult<CalendarLink> {
    run(app, move |app, state| {
        let event = app
            .state::<AppState>()
            .0
            .lock()?
            .device_calendar_events()
            .map_err(hm_application::errors::core_error)?
            .into_iter()
            .find(|event| event.id == event_id)
            .ok_or_else(|| DriverError::invalid_state("resource_not_found"))?;
        let result = state
            .calendar
            .lock()
            .map_err(|_| unavailable())?
            .as_mut()
            .map_err(|e| e.clone())?
            .attach(&event, &target_id)?;
        changed(app);
        Ok(result)
    })
    .await
}
#[tauri::command]
pub async fn agenda_calendar_detach(app: AppHandle, event_id: String) -> DriverResult<()> {
    run(app, move |app, state| {
        state
            .calendar
            .lock()
            .map_err(|_| unavailable())?
            .as_mut()
            .map_err(|e| e.clone())?
            .detach(&event_id)?;
        changed(app);
        Ok(())
    })
    .await
}
