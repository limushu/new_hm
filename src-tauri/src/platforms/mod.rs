//! Compile-time driver assembly; subsystem code does not choose operating systems.
#[cfg(desktop)]
pub(crate) mod desktop;
#[cfg(mobile)]
mod mobile;
#[cfg(windows)]
mod windows;
use hm_runtime::platform::{DocumentDriver, ExternalOpenDriver, HostDriver, LocalFilesystemDriver};
use hm_runtime::RuntimeManifest;
use std::sync::Arc;
#[cfg(windows)]
pub(crate) use windows::identity::receive_callback;
#[cfg(windows)]
pub(crate) use windows::sources::{LocalSource, WorkspacePicker};

pub struct NativeDrivers {
    #[cfg(desktop)]
    pub personal_inbox: Option<Arc<dyn hm_application::automations::personal::PersonalInboxDriver>>,
    pub host: Arc<dyn HostDriver>,
    pub external_open: Box<dyn ExternalOpenDriver>,
    pub material_print: Option<Box<dyn hm_runtime::platform::MaterialPrintDriver>>,
    pub print_session: hm_application::material_print::PrintSession,
    pub local_filesystem: Arc<dyn LocalFilesystemDriver>,
    pub documents: Arc<dyn DocumentDriver>,
    pub sync: Arc<dyn hm_runtime::platform::SyncDriver>,
    manifest: RuntimeManifest,
}
impl NativeDrivers {
    pub fn manifest(&self) -> RuntimeManifest {
        self.manifest.clone()
    }
}

pub fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    use tauri::Manager;
    #[cfg(windows)]
    let device = app.path().app_local_data_dir()?.join("windows-device");
    #[cfg(windows)]
    let vault = windows::identity::Vault(device.join("credentials"));
    #[cfg(desktop)]
    #[allow(unused_mut)]
    let mut drivers = NativeDrivers {
        #[cfg(windows)]
        personal_inbox: Some(Arc::new(windows::personal_wechat::Wechat::new(
            vault.clone(),
        ))),
        #[cfg(not(windows))]
        personal_inbox: None,
        host: Arc::new(desktop::DesktopPlatform(app.handle().clone())),
        external_open: Box::new(desktop::DesktopPlatform(app.handle().clone())),
        #[cfg(windows)]
        material_print: Some(Box::new(windows::printing::WindowsPrint)),
        #[cfg(not(windows))]
        material_print: None,
        print_session: Default::default(),
        local_filesystem: Arc::new(desktop::DesktopPlatform(app.handle().clone())),
        documents: Arc::new(desktop::documents::DesktopDocuments(app.handle().clone())),
        #[cfg(not(windows))]
        sync: Arc::new(hm_runtime::platform::UnavailableSync),
        #[cfg(windows)]
        sync: Arc::new(windows::cloud::Cloud::new(
            app.handle().clone(),
            vault.clone(),
        )),
        #[cfg(windows)]
        manifest: windows::manifest(),
        #[cfg(not(windows))]
        manifest: RuntimeManifest::desktop(),
    };
    #[cfg(mobile)]
    let manifest = {
        #[allow(unused_mut)]
        let mut manifest = RuntimeManifest::mobile();
        #[cfg(any(target_os = "ios", target_os = "android"))]
        if let Some(host) = manifest
            .subsystems
            .iter_mut()
            .find(|s| s.id == hm_runtime::SubsystemId::Host)
        {
            host.capabilities.push(hm_runtime::Capability::WindowTheme);
            #[cfg(target_os = "android")]
            host.capabilities.push(hm_runtime::Capability::SystemBack);
        }
        #[cfg(target_os = "ios")]
        if let Some(identity) = manifest
            .subsystems
            .iter_mut()
            .find(|s| s.id == hm_runtime::SubsystemId::Identity)
        {
            identity.state = hm_runtime::Availability::Ready;
            identity.capabilities = vec![hm_runtime::Capability::AccountLogin];
        }
        #[cfg(any(target_os = "ios", target_os = "android"))]
        if let Some(documents) = manifest
            .subsystems
            .iter_mut()
            .find(|s| s.id == hm_runtime::SubsystemId::Documents)
        {
            documents.state = hm_runtime::Availability::Ready;
            documents.capabilities = vec![
                hm_runtime::Capability::FilePicker,
                hm_runtime::Capability::FileExport,
            ];
        }
        #[cfg(target_os = "ios")]
        if let Some(recording) = manifest
            .subsystems
            .iter_mut()
            .find(|s| s.id == hm_runtime::SubsystemId::Recording)
        {
            recording.state = hm_runtime::Availability::Ready;
            recording.capabilities = vec![hm_runtime::Capability::RecordAudio];
        }
        #[cfg(target_os = "ios")]
        if let Some(speech) = manifest
            .subsystems
            .iter_mut()
            .find(|s| s.id == hm_runtime::SubsystemId::Speech)
        {
            speech.state = hm_runtime::Availability::Ready;
            speech.capabilities = vec![hm_runtime::Capability::TranscribeAudio];
        }
        #[cfg(any(target_os = "ios", target_os = "android"))]
        if let Some(backup) = manifest
            .subsystems
            .iter_mut()
            .find(|s| s.id == hm_runtime::SubsystemId::Backup)
        {
            backup
                .capabilities
                .push(hm_runtime::Capability::BackupFiles);
        }
        manifest
    };
    #[cfg(mobile)]
    #[allow(unused_mut)]
    let mut drivers = NativeDrivers {
        host: Arc::from(tauri_plugin_hm_host::driver(app.handle())),
        external_open: Box::new(mobile::SandboxPlatform),
        material_print: None,
        print_session: Default::default(),
        local_filesystem: Arc::new(mobile::SandboxPlatform),
        documents: Arc::from(tauri_plugin_hm_documents::driver(app.handle())),
        #[cfg(target_os = "ios")]
        sync: Arc::from(tauri_plugin_hm_cloudkit::driver(app.handle())),
        #[cfg(not(target_os = "ios"))]
        sync: Arc::new(hm_runtime::platform::UnavailableSync),
        manifest,
    };
    #[cfg(target_os = "ios")]
    if let Some(agenda) = drivers
        .manifest
        .subsystems
        .iter_mut()
        .find(|s| s.id == hm_runtime::SubsystemId::Agenda)
    {
        agenda.state = hm_runtime::Availability::Ready;
        agenda.capabilities = vec![
            hm_runtime::Capability::SystemNotifications,
            hm_runtime::Capability::SystemCalendar,
        ];
    }
    #[cfg(target_os = "ios")]
    let notifications = tauri_plugin_hm_agenda::notification_driver(app.handle());
    #[cfg(desktop)]
    let notifications: Box<dyn hm_runtime::platform::NotificationDriver> = Box::new(
        desktop::notifications::DesktopNotifications(app.handle().clone()),
    );
    #[cfg(not(any(desktop, target_os = "ios")))]
    let notifications: Box<dyn hm_runtime::platform::NotificationDriver> =
        Box::new(hm_runtime::platform::UnavailableNotifications);
    #[cfg(target_os = "ios")]
    let calendar = tauri_plugin_hm_agenda::calendar_driver(app.handle());
    #[cfg(windows)]
    let calendar = Box::new(windows::calendar::Outlook(device.join("outlook-consent")));
    #[cfg(not(any(windows, target_os = "ios")))]
    let calendar: Box<dyn hm_runtime::platform::CalendarDriver> =
        Box::new(hm_runtime::platform::UnavailableCalendar);
    crate::subsystems::agenda::setup(app, notifications, calendar);
    #[cfg(target_os = "ios")]
    let recording = tauri_plugin_hm_recording::driver(app.handle());
    #[cfg(windows)]
    let recording = Box::new(windows::recording::Microphone);
    #[cfg(not(any(windows, target_os = "ios")))]
    let recording = Box::new(hm_runtime::platform::UnavailableRecording);
    app.manage(crate::subsystems::recording::RecordingState(
        std::sync::Mutex::new(hm_application::recording::RecordingService::new(recording)),
    ));
    #[cfg(target_os = "ios")]
    let speech = tauri_plugin_hm_speech::driver(app.handle());
    #[cfg(windows)]
    let speech = Box::new(windows::speech::Speech);
    #[cfg(not(any(windows, target_os = "ios")))]
    let speech = Box::new(hm_runtime::platform::UnavailableSpeech);
    app.manage(crate::subsystems::speech::SpeechState(
        std::sync::Mutex::new(hm_application::speech::SpeechService::new(speech)),
    ));
    app.manage(crate::subsystems::dictation::DictationState::default());
    let backup: Box<dyn hm_runtime::platform::BackupDriver> = if drivers
        .manifest
        .require(hm_runtime::Capability::BackupFiles)
        .is_ok()
    {
        Box::new(hm_runtime::platform::FileBackupDriver(
            drivers.documents.clone(),
        ))
    } else {
        Box::new(hm_runtime::platform::UnavailableBackup)
    };
    app.manage(crate::subsystems::backup::BackupState(
        std::sync::Mutex::new(hm_application::backup::BackupService::new(backup)),
    ));
    app.manage(drivers);
    #[cfg(target_os = "ios")]
    let identity = || tauri_plugin_hm_identity::driver(app.handle());
    #[cfg(windows)]
    let identity = || {
        Box::new(windows::identity::Login(
            app.handle().clone(),
            vault.clone(),
        ))
    };
    #[cfg(not(any(windows, target_os = "ios")))]
    let identity = || Box::new(hm_runtime::platform::UnavailableIdentity);
    app.manage(crate::subsystems::model_chat::official::MainAccount::default());
    app.manage(crate::subsystems::model_chat::ModelCredentials(
        identity(),
        std::sync::Mutex::new(()),
    ));
    app.manage(crate::subsystems::research::Research {
        credentials: identity(),
        session: Default::default(),
    });
    crate::subsystems::model_chat::setup(app.handle());
    crate::subsystems::identity::setup(app, identity())?;
    Ok(())
}
