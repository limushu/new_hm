//! Composition root for host services. Business commands continue to use hm-core.
pub mod agenda;
#[cfg(desktop)]
pub mod automations;
pub mod backup;
pub mod dictation;
pub mod documents;
#[cfg(windows)]
pub mod dsh;
mod health;
#[cfg(desktop)]
pub mod host;
pub mod identity;
pub mod maintenance;
#[cfg(mobile)]
pub mod mobile;
pub mod model_chat;
pub mod recording;
pub mod research;
pub mod speech;
pub mod sync;
#[cfg(desktop)]
pub mod updates;
use hm_runtime::RuntimeManifest;
#[cfg(desktop)]
use hm_runtime::WorkerScope;
use tauri::{Manager, State};

pub struct RuntimeState {
    manifest: RuntimeManifest,
    #[cfg(desktop)]
    workers: WorkerScope,
}

pub fn configure(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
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
    let builder = maintenance::configure(updates::configure(host::configure(builder)));
    builder
}

#[tauri::command]
pub fn subsystem_manifest(state: State<'_, RuntimeState>) -> RuntimeManifest {
    state.manifest.clone()
}

pub fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    app.manage(health::RuntimeHealth::default());
    crate::platforms::setup(app)?;
    let mut manifest = app.state::<crate::platforms::NativeDrivers>().manifest();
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
    sync::setup(app)?;
    #[cfg(desktop)]
    {
        host::setup(app)?;
        let workers = WorkerScope::default();
        updates::setup(app, &workers)?;
        automations::setup(app);
        maintenance::setup(app, &workers)?;
        app.manage(RuntimeState { manifest, workers });
    }
    #[cfg(mobile)]
    {
        mobile::setup(app);
        app.manage(RuntimeState { manifest });
    }
    Ok(())
}

pub fn shutdown(app: &tauri::AppHandle) {
    #[cfg(desktop)]
    if let Some(runtime) = app.try_state::<RuntimeState>() {
        runtime.workers.stop();
    }
    #[cfg(mobile)]
    let _ = app;
}
