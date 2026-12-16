use crate::{access, AppState};
use serde::Serialize;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};
use tauri::{Emitter, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Default)]
pub struct UpdateState {
    checking: AtomicBool,
    available: Mutex<Option<UpdateInfo>>,
    pending: Mutex<Option<Update>>,
}

pub(super) fn configure(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    builder.plugin(tauri_plugin_updater::Builder::new().build())
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    version: String,
    notes: Option<String>,
}
#[tauri::command]
pub async fn check_update(app: tauri::AppHandle) -> Result<Option<UpdateInfo>, String> {
    fetch_update(&app).await
}
#[tauri::command]
pub fn get_update_status(state: State<'_, UpdateState>) -> Result<Option<UpdateInfo>, String> {
    Ok(state
        .available
        .lock()
        .map_err(|_| "更新状态不可用")?
        .clone())
}
struct CheckGuard<'a>(&'a AtomicBool);
impl Drop for CheckGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}
pub(super) async fn fetch_update(app: &tauri::AppHandle) -> Result<Option<UpdateInfo>, String> {
    let state = app.state::<UpdateState>();
    if state.checking.swap(true, Ordering::AcqRel) {
        return Err("正在检查更新，请稍候".into());
    }
    let _guard = CheckGuard(&state.checking);
    let custom = access(&app.state::<AppState>(), |s| s.setting("update_endpoint"))?;
    let mut endpoints = Vec::new();
    if let Some(custom) = custom.filter(|s| !s.is_empty()) {
        endpoints.push(tauri::Url::parse(&custom).map_err(|_| "更新源地址无效")?);
    }
    endpoints.push(
        tauri::Url::parse("https://github.com/limushu/new_hm/releases/latest/download/latest.json")
            .map_err(|e| e.to_string())?,
    );
    let updater = app
        .updater_builder()
        .endpoints(endpoints)
        .map_err(|e| e.to_string())?
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;
    // Only the read-only manifest request is retryable. Do not retry an
    // invalid response, installer download, signature check, or installation.
    let update = check_manifest(
        || updater.check(),
        std::time::Duration::from_millis(600),
        retryable,
    )
    .await
    .map_err(|_| "暂时无法连接更新服务，请检查网络或更新源后重试。".to_string())?;
    let info = update.as_ref().map(|u| UpdateInfo {
        version: u.version.clone(),
        notes: u.body.clone(),
    });
    *state.pending.lock().map_err(|_| "更新状态不可用")? = update;
    *state.available.lock().map_err(|_| "更新状态不可用")? = info.clone();
    let _ = app.emit("update-available", &info);
    Ok(info)
}
fn retryable(error: &tauri_plugin_updater::Error) -> bool {
    matches!(error, tauri_plugin_updater::Error::Reqwest(e) if e.is_timeout() || e.is_connect() || (e.is_request() && !e.is_redirect() && !e.is_decode()))
}
async fn check_manifest<T, E, F: std::future::Future<Output = Result<T, E>>>(
    mut get: impl FnMut() -> F,
    wait: std::time::Duration,
    retry: impl FnOnce(&E) -> bool,
) -> Result<T, E> {
    match get().await {
        Err(error) if retry(&error) => {
            tokio::time::sleep(wait).await;
            get().await
        }
        result => result,
    }
}

#[tauri::command]
pub async fn install_update(
    app: tauri::AppHandle,
    state: State<'_, UpdateState>,
    store: State<'_, AppState>,
    location: State<'_, hm_core::StorageLocation>,
    local_backup: State<'_, hm_application::backup::LocalBackupTarget>,
    confirmed: bool,
) -> Result<(), String> {
    if !confirmed {
        return Err("安装更新需要确认".into());
    }
    if location.portable {
        return Err("历史绿色模式请先备份，安装新版后恢复备份；安装版随后支持在线更新。".into());
    }
    // Make a recoverable checkpoint before the installer replaces application files.
    {
        let workspace = store.0.lock().map_err(|_| "数据库暂时不可用")?;
        local_backup
            .create(&workspace, true)
            .map_err(|error| error.detail.unwrap_or(error.code))?;
    }
    let update = state
        .pending
        .lock()
        .map_err(|_| "更新状态不可用")?
        .take()
        .ok_or("请先检查更新")?;
    let mut downloaded = 0usize;
    update
        .download_and_install(
            |chunk, total| {
                downloaded += chunk;
                let _ = app.emit(
                    "update-progress",
                    serde_json::json!({"downloaded":downloaded,"total":total}),
                );
            },
            || {},
        )
        .await
        .map_err(|e| format!("更新未安装，现有数据保留：{e}"))?;
    app.restart();
}
pub(super) fn setup(
    app: &mut tauri::App,
    workers: &hm_runtime::WorkerScope,
) -> Result<(), Box<dyn std::error::Error>> {
    app.manage(UpdateState::default());
    let handle = app.handle().clone();
    workers.spawn_periodic(
        std::time::Duration::from_secs(15),
        std::time::Duration::from_secs(6 * 60 * 60),
        move || {
            // Manual checks report errors; background checks remain quiet.
            let _ = tauri::async_runtime::block_on(fetch_update(&handle));
        },
    )?;
    Ok(())
}

#[cfg(all(test, windows))]
mod tests {
    use super::check_manifest;
    use tauri_plugin_updater::Error;
    #[test]
    fn only_a_failed_manifest_transport_is_retried_once() {
        tauri::async_runtime::block_on(async {
            let mut calls = 0;
            let result = check_manifest(
                || {
                    calls += 1;
                    std::future::ready(Err::<(), _>(Error::Network("invalid response".into())))
                },
                std::time::Duration::ZERO,
                super::retryable,
            )
            .await;
            assert!(result.is_err());
            assert_eq!(calls, 1);
            // An unused loopback port forces a connection failure.
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}/latest.json", listener.local_addr().unwrap());
            drop(listener);
            let client = reqwest::Client::builder().no_proxy().build().unwrap();
            for recover in [true, false] {
                let mut requests = 0;
                let result = check_manifest(
                    || {
                        requests += 1;
                        let second = requests == 2;
                        let request = client.get(&url);
                        async move {
                            if recover && second {
                                return Ok(42);
                            }
                            request.send().await?;
                            Ok(0)
                        }
                    },
                    std::time::Duration::ZERO,
                    |error: &reqwest::Error| error.is_connect(),
                )
                .await;
                assert_eq!(requests, 2);
                assert_eq!(result.ok(), recover.then_some(42));
            }
        });
    }
}
