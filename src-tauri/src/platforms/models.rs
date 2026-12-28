//! Register model providers and their local resources at startup.
mod completions;
mod website;
#[cfg(windows)]
use crate::subsystems::model_chat::companion;
use crate::subsystems::model_chat::ModelCredentials;
#[cfg(windows)]
mod chatgpt;
use hm_application::model_chat::*;
use hm_runtime::platform::{DriverError, DriverResult};
use std::sync::Arc;
use tauri::{AppHandle, Manager};

fn error(code: &str) -> DriverError {
    DriverError::invalid_state(code)
}

pub(super) fn setup(
    app: &AppHandle,
    manifest: &hm_runtime::RuntimeManifest,
    #[cfg_attr(not(windows), allow(unused_variables))] filesystem: Arc<
        dyn hm_runtime::platform::LocalFilesystemDriver,
    >,
) {
    use hm_application::model_chat::providers::profiles::ModelProvider::*;
    #[cfg(windows)]
    app.manage(companion::Server::default());
    #[cfg(windows)]
    {
        app.manage(Box::new(super::windows::assistant::Assistant(app.clone()))
            as Box<dyn hm_runtime::platform::AssistantRuntimeDriver>);
        app.manage(crate::subsystems::dsh::Sessions::default());
    }
    let mut drivers: Vec<Arc<dyn ModelDriver>> = vec![website::register(app)];
    #[cfg(windows)]
    {
        let plan = Arc::new(chatgpt::ChatGpt::new(app.clone()));
        app.manage(plan.clone() as Arc<dyn providers::plan::PlanAccount>);
        app.manage(plan.clone() as Arc<dyn crate::subsystems::dsh::PlanTransport>);
        drivers.push(plan);
    }
    for (id, p) in [
        ("deepseek", Deepseek),
        ("openai", Openai),
        ("compatible", Compatible),
    ] {
        drivers.push(Arc::new(completions::Completions::new(app.clone(), id, p)));
    }
    let path = app
        .state::<hm_core::StorageLocation>()
        .data_directory
        .join("assistant-history.sqlite3");
    let chat = ModelChat::new(drivers)
        .with_manifest(manifest)
        .with_history(path)
        .with_evidence_ledger(LedgerFiles(app.clone()))
        .with_panels(panels::Wasm);
    #[cfg(windows)]
    let chat = chat
        .with_workspace(super::windows::sources::WorkspacePicker(
            filesystem.clone(),
            app.state::<hm_core::StorageLocation>()
                .data_directory
                .clone(),
        ))
        .with_resources(super::windows::sources::LocalSource(filesystem.clone()))
        .with_source(super::windows::sources::LocalSource(filesystem.clone()))
        .with_source(sources::wikisource::Wikisource)
        .with_source(sources::crossref::Crossref)
        .with_web_reader(sources::web::Https)
        .with_connectors(connectors::StreamableHttp);
    app.manage(chat);
}
struct LedgerFiles(AppHandle);
impl attachments::CaseFiles for LedgerFiles {
    fn case_file(&self, case: &str, id: &str) -> DriverResult<(String, std::fs::File)> {
        attachments::CaseFiles::case_file(&self.0.state::<crate::AppState>().0, case, id)
    }
}
