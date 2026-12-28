//! Composition root: select device integrations, open one workspace and own worker lifetimes.
use crate::ipc::background::health;
#[cfg(mobile)]
use crate::ipc::background::mobile;
#[cfg(windows)]
use crate::ipc::dsh;
use crate::{ipc, platforms, AppState, RuntimeState};
#[cfg(desktop)]
use crate::{
    ipc::{automations, background, updates},
    platforms::desktop::lifecycle,
};
use hm_application::workspace::WorkspaceCell;
use hm_core::StorageLocation;
#[cfg(desktop)]
use hm_runtime::WorkerScope;
use tauri::Manager;

fn configure(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    #[cfg(windows)]
    let builder = dsh::pages::configure(dsh::im::configure(builder));
    #[cfg(any(target_os = "ios", target_os = "android"))]
    let builder = builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_hm_host::init())
        .plugin(tauri_plugin_hm_documents::init());
    #[cfg(target_os = "ios")]
    let builder = builder
        .plugin(tauri_plugin_hm_agenda::init())
        .plugin(tauri_plugin_hm_recording::init())
        .plugin(tauri_plugin_hm_speech::init())
        .plugin(tauri_plugin_hm_identity::init())
        .plugin(tauri_plugin_hm_cloudkit::init());
    #[cfg(desktop)]
    let builder =
        updates::configure(lifecycle::configure(builder)).plugin(tauri_plugin_notification::init());
    builder
}

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    app.manage(health::RuntimeHealth::default());
    let mut manifest = crate::platforms::setup(app)?;
    let model_installed = app
        .state::<hm_application::model_chat::ModelChat>()
        .catalog()
        .iter()
        .any(|(_, c)| c.installed);
    manifest.subsystems.push(hm_runtime::SubsystemDescriptor {
        id: hm_runtime::SubsystemId::ModelChat,
        state: if model_installed {
            hm_runtime::Availability::Ready
        } else {
            hm_runtime::Availability::Unsupported
        },
        capabilities: if model_installed {
            vec![
                hm_runtime::Capability::ModelConversation,
                hm_runtime::Capability::LocalPanels,
            ]
        } else {
            vec![]
        },
    });
    #[cfg(desktop)]
    {
        lifecycle::setup(app, health::report)?;
        let workers = WorkerScope::default();
        updates::setup(app, &workers)?;
        automations::setup(app);
        background::setup(app, &workers)?;
        app.manage(RuntimeState { manifest, workers });
    }
    #[cfg(mobile)]
    {
        mobile::setup(app);
        app.manage(RuntimeState { manifest });
    }
    Ok(())
}

fn shutdown(app: &tauri::AppHandle) {
    #[cfg(desktop)]
    if let Some(runtime) = app.try_state::<RuntimeState>() {
        runtime.workers.stop();
    }
    #[cfg(mobile)]
    let _ = app;
}

pub fn run() {
    #[cfg(desktop)]
    let executable = std::env::current_exe().expect("无法确定程序所在位置");
    #[cfg(all(windows, debug_assertions))]
    let assistant_preview = std::env::args().any(|a| a == "--case-assistant-preview")
        || (executable.file_stem().and_then(|s| s.to_str()) == Some("案笺案件助手")
            && executable.with_file_name(".portable").is_file());
    let context = tauri::generate_context!();
    #[cfg(desktop)]
    let context = {
        let mut context = context;
        #[cfg(all(windows, debug_assertions))]
        if assistant_preview || std::env::args().any(|a| a == "--zhihe-login-test") {
            for w in &mut context.config_mut().app.windows {
                if w.label == "main" {
                    w.url = tauri::WebviewUrl::App("index.html?zhihe-test=1".into());
                }
            }
        }
        let portable =
            StorageLocation::portable_directory(&executable, cfg!(target_os = "windows")).is_some();
        if portable {
            // A portable workspace has its own data directory. Its single-instance lock
            // must not forward to an installed app (or another portable workspace).
            let root = executable.parent().unwrap_or(std::path::Path::new("."));
            let canonical = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
            let hash = canonical
                .to_string_lossy()
                .to_lowercase()
                .bytes()
                .fold(0xcbf29ce484222325u64, |hash, byte| {
                    (hash ^ u64::from(byte)).wrapping_mul(0x100000001b3)
                });
            context.config_mut().identifier = format!("com.limushu.hm.portable.p{hash:016x}");
            // Create the window in setup so its WebView profile can follow the portable data folder.
            for window in &mut context.config_mut().app.windows {
                window.create = false;
            }
        }
        context
    };
    let builder = configure(tauri::Builder::default()).setup(move |app| {
        #[cfg(desktop)]
        let location = StorageLocation::resolve(
            &executable,
            &app.path().app_local_data_dir()?,
            cfg!(target_os = "windows"),
        );
        #[cfg(mobile)]
        let location = StorageLocation::sandbox(&app.path().app_local_data_dir()?);
        let store = platforms::open_store(&location.data_directory.join("workspace.sqlite3"))?;
        #[cfg(desktop)]
        let local_backup = hm_application::backup::LocalBackupTarget::configurable(
            location.data_directory.clone(),
        );
        #[cfg(mobile)]
        let local_backup =
            hm_application::backup::LocalBackupTarget::managed(location.data_directory.clone());
        local_backup.directory(&store)?;
        app.manage(local_backup);
        let changes = app.handle().clone();
        app.manage(AppState(WorkspaceCell::new(store, move || {
            ipc::agenda::changed(&changes);
        })));
        app.manage(hm_application::case_system::CaseSystem::default());
        app.manage(location.clone());
        #[cfg(target_os = "windows")]
        if location.portable {
            let config = app.config().app.windows.first().ok_or("缺少主窗口配置")?;
            let title = "案笺 · 绿色版";
            #[cfg(debug_assertions)]
            let title = if assistant_preview {
                "案笺 · 案件助手体验版"
            } else {
                title
            };
            tauri::WebviewWindowBuilder::from_config(app, config)?
                .data_directory(location.data_directory.join("webview"))
                .title(title)
                .build()?;
        }
        setup(app)?;
        #[cfg(all(windows, debug_assertions))]
        if std::env::args().any(|a| a == "--zhihe-login-test") {
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let _ = handle
                    .state::<hm_application::model_chat::ModelChat>()
                    .connect("zhihe-main")
                    .await;
            });
        }
        Ok(())
    });
    let app = ipc::register(builder).build(context).expect("应用启动失败");
    #[cfg(windows)]
    platforms::desktop::lifecycle::prepare_webviews(app.handle());
    app.run(|app, event| match event {
        tauri::RunEvent::Exit => shutdown(app),
        #[cfg(mobile)]
        tauri::RunEvent::Ready | tauri::RunEvent::Resumed => mobile::resume(app),
        _ => {}
    });
}
