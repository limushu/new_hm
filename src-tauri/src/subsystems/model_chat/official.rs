#[cfg(windows)]
use hm_application::model_chat::providers::website::{Conversation, Reply};
use hm_runtime::platform::{DriverError, DriverResult};
use tauri::{Manager, WebviewWindow};

#[cfg(windows)]
mod windows;
#[derive(Default)]
pub struct MainAccount {
    session: tokio::sync::Mutex<()>,
    #[cfg(windows)]
    last_request: std::sync::Mutex<Option<String>>,
    fold_after_login: std::sync::atomic::AtomicBool,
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
        let _session = account
            .session
            .try_lock()
            .map_err(|_| failure("research_unavailable"))?;
        let page =
            windows::existing(window.app_handle()).ok_or_else(|| failure("main_chat_login"))?;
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
#[cfg(all(windows, debug_assertions))]
pub(crate) use windows::open;

pub(crate) async fn open_account(window: WebviewWindow) -> DriverResult<()> {
    check(&window)?;
    #[cfg(windows)]
    {
        let account = window.state::<MainAccount>();
        let _session = account
            .session
            .try_lock()
            .map_err(|_| failure("research_unavailable"))?;
        let existing = windows::existing(window.app_handle()).is_some();
        let page = windows::open(window.app_handle())?;
        if existing && matches!(page.status().await, Ok("login")) {
            account
                .fold_after_login
                .store(true, std::sync::atomic::Ordering::SeqCst);
        }
        Ok(())
    }
    #[cfg(not(windows))]
    Err(DriverError::unsupported("main_chat"))
}
pub(crate) async fn status(window: WebviewWindow) -> DriverResult<&'static str> {
    check(&window)?;
    #[cfg(windows)]
    if let Some(page) = windows::existing(window.app_handle()) {
        let state = page.status().await?;
        if state == "ready"
            && window
                .state::<MainAccount>()
                .fold_after_login
                .swap(false, std::sync::atomic::Ordering::SeqCst)
        {
            // A focus or hide failure does not invalidate a working authenticated page.
            let _ = page.fold(&window);
        }
        Ok(state)
    } else {
        Ok("closed")
    }
    #[cfg(not(windows))]
    Ok("unsupported")
}
pub(crate) async fn close_account(window: WebviewWindow) -> DriverResult<()> {
    check(&window)?;
    let account = window.state::<MainAccount>();
    let _session = account
        .session
        .try_lock()
        .map_err(|_| failure("research_unavailable"))?;
    #[cfg(windows)]
    if let Some(page) = windows::existing(window.app_handle()) {
        page.close()?;
    }
    #[cfg(windows)]
    {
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
        let mut page =
            windows::existing(window.app_handle()).ok_or_else(|| failure("main_chat_login"))?;
        page.set_files(files);
        let account = window.state::<MainAccount>();
        let _session = account
            .session
            .try_lock()
            .map_err(|_| failure("research_unavailable"))?;
        if turn.checkpoint.is_none() {
            *account
                .last_request
                .lock()
                .map_err(|_| failure("research_unavailable"))? = Some(turn.request_id.into());
        }
        return Conversation::run(&page, turn).await;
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
        let page =
            windows::existing(window.app_handle()).ok_or_else(|| failure("main_chat_login"))?;
        Conversation::next(&page, case, cursor, request).await
    }
    #[cfg(not(windows))]
    {
        let _ = (case, cursor, request);
        Ok(None)
    }
}
