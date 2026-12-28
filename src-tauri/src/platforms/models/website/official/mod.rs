#[cfg(windows)]
use hm_application::model_chat::providers::website::{Conversation, Reply};
use hm_runtime::platform::{DriverError, DriverResult};
#[cfg(windows)]
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Manager, WebviewWindow};

#[cfg(windows)]
mod windows;
#[derive(Default)]
pub struct MainAccount {
    session: tokio::sync::Mutex<()>,
    #[cfg(windows)]
    last_request: std::sync::Mutex<Option<String>>,
    #[cfg(windows)]
    fold_after_login: AtomicBool,
    #[cfg(windows)]
    window_lifecycle: tokio::sync::Mutex<()>,
    #[cfg(windows)]
    active_chat_window: std::sync::Mutex<Option<&'static str>>,
    #[cfg(windows)]
    document_session: tokio::sync::Mutex<()>,
    #[cfg(windows)]
    downloads: windows::Downloads,
}
pub(super) async fn document(
    window: WebviewWindow,
    output: &hm_application::model_chat::documents::Source,
) -> DriverResult<Vec<u8>> {
    check(&window)?;
    #[cfg(windows)]
    {
        let account = window.state::<MainAccount>();
        let _document = account.document_session.lock().await;
        let page = {
            let _lifecycle = account.window_lifecycle.lock().await;
            windows::document_view(window.app_handle(), output)?
        };
        return page.document(output).await;
    }
    #[cfg(not(windows))]
    {
        let _ = output;
        Err(DriverError::unsupported("main_chat"))
    }
}
fn failure(code: &str) -> DriverError {
    DriverError::invalid_state(code)
}
#[cfg(windows)]
#[derive(serde::Serialize)]
pub(super) struct OriginalFile {
    pub name: String,
    pub mime: String,
    pub data: String,
}
fn check(window: &WebviewWindow) -> DriverResult<()> {
    if window.label() != "main" {
        return Err(failure("permission_denied"));
    }
    Ok(())
}
pub(crate) async fn open_account(window: WebviewWindow) -> DriverResult<()> {
    check(&window)?;
    #[cfg(windows)]
    {
        let account = window.state::<MainAccount>();
        let _session = account
            .session
            .try_lock()
            .map_err(|_| failure("research_unavailable"))?;
        let _lifecycle = account.window_lifecycle.lock().await;
        windows::open(window.app_handle())?;
        Ok(())
    }
    #[cfg(not(windows))]
    Err(DriverError::unsupported("main_chat"))
}
pub(crate) async fn status(window: WebviewWindow) -> DriverResult<&'static str> {
    check(&window)?;
    #[cfg(windows)]
    {
        let account = window.state::<MainAccount>();
        let _lifecycle = account.window_lifecycle.lock().await;
        let Some(page) = windows::remembered_view(window.app_handle())? else {
            return Ok("closed");
        };
        let state = page.status().await?;
        if state == "ready" && account.fold_after_login.swap(false, Ordering::SeqCst) {
            // A focus or hide failure does not invalidate a working authenticated page.
            let _ = page.fold(&window);
        }
        Ok(state)
    }
    #[cfg(not(windows))]
    Ok("unsupported")
}
#[cfg(windows)]
pub(super) async fn managed_route(window: &WebviewWindow) -> DriverResult<String> {
    check(window)?;
    let account = window.state::<MainAccount>();
    let _lifecycle = account.window_lifecycle.lock().await;
    windows::current_route(window.app_handle())
}

pub(crate) async fn close_account(window: WebviewWindow) -> DriverResult<()> {
    check(&window)?;
    let account = window.state::<MainAccount>();
    let _session = account
        .session
        .try_lock()
        .map_err(|_| failure("research_unavailable"))?;
    #[cfg(windows)]
    {
        let _document = account.document_session.lock().await;
        let _lifecycle = account.window_lifecycle.lock().await;
        windows::close_document_view(window.app_handle())?;
        windows::close_alternate_chat_views(window.app_handle())?;
        if let Some(page) = windows::remembered_view(window.app_handle())? {
            page.forget().await?;
        }
        account.fold_after_login.store(false, Ordering::SeqCst);
        *account
            .last_request
            .lock()
            .map_err(|_| failure("research_unavailable"))? = None;
    }
    Ok(())
}
#[cfg(windows)]
pub(super) async fn submit(
    window: WebviewWindow,
    turn: &hm_application::model_chat::Exchange<'_>,
    files: Vec<OriginalFile>,
) -> DriverResult<Reply> {
    check(&window)?;
    #[cfg(windows)]
    {
        let account = window.state::<MainAccount>();
        let _session = account
            .session
            .try_lock()
            .map_err(|_| failure("research_unavailable"))?;
        // A disconnect/reconnect between validation and dispatch invalidates
        // the unattended route. Check again under the same lock as logout.
        if let Some(route) = turn.model {
            if managed_route(&window).await? != route {
                return Err(failure("research_endpoint_expired"));
            }
        }
        let mut page = windows::chat_view(window.app_handle())?;
        page.set_files(files);
        if turn.checkpoint.is_none() {
            *account
                .last_request
                .lock()
                .map_err(|_| failure("research_unavailable"))? = Some(turn.request_id.into());
        }
        return Conversation::run(&mut page, turn).await;
    }
    #[cfg(not(windows))]
    {
        let _ = (turn, files);
        Err(DriverError::unsupported("main_chat"))
    }
}
pub(super) async fn next(
    window: WebviewWindow,
    case: &str,
    cursor: &str,
    request: &str,
) -> DriverResult<Option<(hm_application::model_chat::Question, String)>> {
    check(&window)?;
    #[cfg(windows)]
    {
        let account = window.state::<MainAccount>();
        let _session = account
            .session
            .try_lock()
            .map_err(|_| failure("research_unavailable"))?;
        let page = windows::chat_view(window.app_handle())?;
        Conversation::next(&page, case, cursor, request).await
    }
    #[cfg(not(windows))]
    {
        let _ = (case, cursor, request);
        Ok(None)
    }
}
