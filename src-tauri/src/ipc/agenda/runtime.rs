//! Bind the notification and calendar services to this workspace once.
use super::*;
use hm_core::StorageLocation;
use hm_runtime::platform::{CalendarDriver, NotificationDriver};

pub fn setup(
    app: &tauri::App,
    notifications: Box<dyn NotificationDriver>,
    calendar: Box<dyn CalendarDriver>,
) {
    let path = app
        .state::<StorageLocation>()
        .data_directory
        .join("agenda-private");
    app.manage(AgendaState {
        notifications: Mutex::new(NotificationService::new(notifications)),
        calendar: Mutex::new(CalendarService::open(calendar, &path)),
        status: Mutex::new(AgendaStatus {
            notifications: NotificationStatus {
                installed: false,
                authorization: Authorization::Unavailable,
                enabled: false,
                scheduled: 0,
                deferred: 0,
                error_code: None,
            },
            calendar: CalendarStatus {
                installed: false,
                authorization: Authorization::Unavailable,
                linked: 0,
                failed: 0,
                error_code: None,
            },
        }),
        changes: AtomicU64::new(0),
        gate: ActivityGate::default(),
    });
    changed(app.handle());
}

pub(super) fn publish(app: &AppHandle) {
    if let Ok(status) = app.state::<AgendaState>().status.lock().map(|s| s.clone()) {
        let _ = app.emit("agenda-status", status);
    }
}
pub(crate) fn changed(app: &AppHandle) {
    let Some(state) = app.try_state::<AgendaState>() else {
        return;
    };
    state.changes.fetch_add(1, Ordering::AcqRel);
    schedule(app);
}
fn schedule(app: &AppHandle) {
    let Some(state) = app.try_state::<AgendaState>() else {
        return;
    };
    let Some(permit) = state.gate.try_enter() else {
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AgendaState>();
        let observed = loop {
            let observed = state.changes.load(Ordering::Acquire);
            if let Err(error) = reconcile(&app, &state) {
                if let Ok(mut status) = state.status.lock() {
                    status.notifications.error_code = Some(error.code);
                }
            }
            publish(&app);
            if observed == state.changes.load(Ordering::Acquire) {
                break observed;
            }
        };
        drop(permit);
        // Catch a commit racing with release of the coalescing permit.
        if observed != state.changes.load(Ordering::Acquire) {
            schedule(&app);
        }
    });
}
fn reconcile(app: &AppHandle, state: &AgendaState) -> DriverResult<()> {
    let now = chrono::Local::now().naive_local();
    let (events, due, enabled) = {
        let data = app.state::<AppState>();
        let store = data.0.lock()?;
        (
            store
                .device_calendar_events()
                .map_err(hm_application::errors::core_error)?,
            store
                .due_reminders(now)
                .map_err(hm_application::errors::core_error)?,
            store
                .setting("notifications")
                .map_err(hm_application::errors::core_error)?
                .as_deref()
                != Some("false"),
        )
    };
    let result = state
        .notifications
        .lock()
        .map_err(|_| unavailable())?
        .reconcile(NotificationSnapshot {
            events: events.clone(),
            due,
            now,
            enabled,
        });
    match result {
        Ok(run) => {
            state
                .status
                .lock()
                .map_err(|_| unavailable())?
                .notifications = run.status;
            if !run.delivered.is_empty() {
                let data = app.state::<AppState>();
                let store = data.0.lock()?;
                for receipt in run.delivered {
                    store
                        .acknowledge_reminder(&receipt.event_id, &receipt.schedule_key)
                        .map_err(hm_application::errors::core_error)?;
                }
            }
        }
        Err(error) => {
            state
                .status
                .lock()
                .map_err(|_| unavailable())?
                .notifications
                .error_code = Some(error.code)
        }
    }
    let mut calendar = state.calendar.lock().map_err(|_| unavailable())?;
    match calendar.as_mut() {
        Ok(service) => match service.reconcile(&events) {
            Ok(status) => state.status.lock().map_err(|_| unavailable())?.calendar = status,
            Err(error) => {
                let mut status = service.status()?;
                status.error_code = Some(error.code);
                state.status.lock().map_err(|_| unavailable())?.calendar = status;
            }
        },
        Err(error) => {
            state
                .status
                .lock()
                .map_err(|_| unavailable())?
                .calendar
                .error_code = Some(error.code.clone())
        }
    }
    Ok(())
}
