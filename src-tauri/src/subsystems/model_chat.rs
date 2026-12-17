//! Composition and local IPC boundary. The application layer coordinates every model turn.
use hm_application::model_chat::*;
use hm_runtime::platform::{DriverError, DriverResult};
use std::sync::Arc;
use tauri::{AppHandle, Manager, WebviewWindow};
#[cfg(windows)]
pub(crate) mod chatgpt;
#[cfg(windows)]
mod companion;
mod completions;
pub(crate) mod configuration;
pub(crate) struct ModelCredentials(
    pub Box<dyn hm_runtime::platform::IdentityDriver>,
    pub std::sync::Mutex<()>,
);
pub(crate) mod official;
mod website;

fn error(code: &str) -> DriverError {
    DriverError::invalid_state(code)
}
fn local(w: &WebviewWindow) -> DriverResult<()> {
    if w.label() == "main" {
        Ok(())
    } else {
        Err(error("permission_denied"))
    }
}
pub(crate) fn setup(app: &AppHandle) {
    use hm_application::model_chat::providers::profiles::ModelProvider::*;
    #[cfg(windows)]
    app.manage(companion::Server::default());
    #[cfg(windows)]
    app.manage(super::dsh::Sessions::default());
    let mut drivers: Vec<Arc<dyn ModelDriver>> = vec![Arc::new(website::Website(app.clone()))];
    #[cfg(windows)]
    {
        let plan = Arc::new(chatgpt::ChatGpt::new(app.clone()));
        app.manage(plan.clone());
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
    let native = app.state::<crate::platforms::NativeDrivers>();
    let chat = ModelChat::new(drivers)
        .with_manifest(&native.manifest())
        .with_history(path)
        .with_evidence_ledger(LedgerFiles(app.clone()))
        .with_panels(panels::Wasm);
    #[cfg(windows)]
    let chat = chat
        .with_workspace(crate::platforms::WorkspacePicker(
            native.local_filesystem.clone(),
            app.state::<hm_core::StorageLocation>()
                .data_directory
                .clone(),
        ))
        .with_resources(crate::platforms::LocalSource(
            native.local_filesystem.clone(),
        ))
        .with_source(crate::platforms::LocalSource(
            native.local_filesystem.clone(),
        ))
        .with_source(sources::wikisource::Wikisource)
        .with_source(sources::crossref::Crossref)
        .with_web_reader(sources::web::Https)
        .with_connectors(connectors::StreamableHttp);
    app.manage(chat);
}
#[tauri::command(async)]
pub fn case_assistant_tool(
    window: WebviewWindow,
    case_id: String,
    tool: case_tools::CaseTool,
) -> DriverResult<case_tools::CaseToolResult> {
    local(&window)?;
    let app = window.state::<crate::AppState>();
    let store = app.0.lock()?;
    case_tools::run(&store, &case_id, tool)
}
#[tauri::command(async)]
pub fn model_workspace(
    window: WebviewWindow,
    case_id: String,
    session: String,
    revision: Option<String>,
    request: workspace::Request,
) -> DriverResult<workspace::Reply> {
    let owner = skill_owner(&window, &case_id)?;
    window.state::<ModelChat>().workspace(
        &owner,
        &case_id,
        &session,
        revision.as_deref(),
        request,
        || verify_owner(&window, &case_id, &owner),
    )
}
#[tauri::command(async)]
pub fn model_directory_photo(
    window: WebviewWindow,
    case_id: String,
    address: sources::photos::Address,
) -> DriverResult<tauri::ipc::Response> {
    let owner = skill_owner(&window, &case_id)?;
    let bytes = window
        .state::<ModelChat>()
        .directory_photo(&owner, &case_id, address)?;
    verify_owner(&window, &case_id, &owner)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command(async)]
pub fn model_result_page(
    window: WebviewWindow,
    case_id: String,
    address: agent::retained::Address,
) -> DriverResult<agent::retained::Page> {
    let owner = skill_owner(&window, &case_id)?;
    let page = window.state::<ModelChat>().history()?.result_page(
        &owner,
        &case_id,
        address,
        &window.state::<crate::AppState>().0,
    )?;
    verify_owner(&window, &case_id, &owner)?;
    Ok(page)
}
#[tauri::command(async)]
pub fn model_mask_credentials(window: WebviewWindow, text: String) -> DriverResult<Option<String>> {
    local(&window)?;
    if text.len() > 512 * 1024 {
        return Err(error("agent_secret_input"));
    }
    Ok(privacy::masked(&text))
}

#[tauri::command(async)]
pub fn model_context_budget(
    window: WebviewWindow,
    mut draft: context::ContextDraft,
    model: Option<String>,
) -> DriverResult<context::ContextBudget> {
    local(&window)?;
    draft.note_owner = Some(super::sync::workspace_owner(window.app_handle())?);
    window.state::<ModelChat>().context_budget_for(
        draft,
        Some(&window.state::<crate::AppState>().0),
        model.as_deref().unwrap_or_default(),
    )
}
#[tauri::command(async)]
pub fn model_pending_turn(
    window: WebviewWindow,
    case_id: String,
    provider: String,
    connection: String,
    conversation_id: Option<String>,
) -> DriverResult<Option<PendingTurn>> {
    local(&window)?;
    window.state::<ModelChat>().pending_for_owner(
        case_id,
        provider,
        connection,
        conversation_id.as_deref(),
        || super::sync::workspace_owner(window.app_handle()),
    )
}
#[tauri::command(async)]
pub fn model_locate_source(
    window: WebviewWindow,
    case_id: String,
    id: String,
    turn: usize,
    step: usize,
) -> DriverResult<attachments::Location> {
    local(&window)?;
    let model = window.state::<ModelChat>();
    let app = window.state::<crate::AppState>();
    let session = model.session(&super::sync::workspace_owner(window.app_handle())?, &id)?;
    session.locate_source(&app.0, &case_id, turn, step)
}

#[tauri::command]
pub async fn model_recover_next(
    window: WebviewWindow,
    case_id: String,
    provider: String,
    connection: String,
    conversation_id: String,
) -> DriverResult<Option<PendingTurn>> {
    local(&window)?;
    window
        .state::<ModelChat>()
        .recover_next(
            &case_id,
            &provider,
            &connection,
            &conversation_id,
            &super::sync::workspace_owner(window.app_handle())?,
        )
        .await
}
#[tauri::command(async)]
pub fn assistant_read_permissions(
    window: WebviewWindow,
    request: grants::Manage,
) -> DriverResult<Vec<grants::ReadLease>> {
    local(&window)?;
    let owner = super::sync::workspace_owner(window.app_handle())?;
    window
        .state::<ModelChat>()
        .history()?
        .read_leases(&owner, request)
}

#[tauri::command(async)]
pub fn assistant_skill_index(
    window: WebviewWindow,
    case_id: String,
) -> DriverResult<Vec<skills::Summary>> {
    let owner = skill_owner(&window, &case_id)?;
    let entries = window
        .state::<ModelChat>()
        .history()?
        .user_skill_index(&owner, &case_id)?;
    if skill_owner(&window, &case_id)? != owner {
        return Err(error("sync_account_changed"));
    }
    Ok(entries)
}

#[tauri::command(async)]
pub fn assistant_skills(
    window: WebviewWindow,
    case_id: String,
    request: skills::Action,
) -> DriverResult<Vec<skills::Entry>> {
    let owner = skill_owner(&window, &case_id)?;
    window
        .state::<ModelChat>()
        .history()?
        .skills(&owner, &case_id, request)
}

#[tauri::command(async)]
pub fn model_compact(
    window: WebviewWindow,
    case_id: String,
    session: String,
    command: compaction::Command,
) -> DriverResult<compaction::Preview> {
    let owner = skill_owner(&window, &case_id)?;
    let result = window
        .state::<ModelChat>()
        .compact(&owner, &case_id, &session, command)?;
    if skill_owner(&window, &case_id)? != owner {
        return Err(error("sync_account_changed"));
    }
    Ok(result)
}

#[tauri::command(async)]
pub fn model_control(
    window: WebviewWindow,
    case_id: String,
    session: String,
    command: controls::Command,
) -> DriverResult<controls::Panel> {
    let owner = skill_owner(&window, &case_id)?;
    let result = window
        .state::<ModelChat>()
        .history()?
        .control(&owner, &case_id, &session, command)?;
    if skill_owner(&window, &case_id)? != owner {
        return Err(error("sync_account_changed"));
    }
    Ok(result)
}

#[tauri::command(async)]
pub fn assistant_resources(
    window: WebviewWindow,
    case_id: String,
    request: resources::Request,
) -> DriverResult<resources::ResultView> {
    let owner = skill_owner(&window, &case_id)?;
    let chat = window.state::<ModelChat>();
    chat.resources(&owner, &case_id, request, || {
        if skill_owner(&window, &case_id)? != owner {
            return Err(error("sync_account_changed"));
        }
        Ok(())
    })
}
#[tauri::command(async)]
pub fn create_skill_material(
    window: WebviewWindow,
    case_id: String,
    selection: resources::Selection,
    request_id: String,
    name: String,
) -> DriverResult<String> {
    let owner = skill_owner(&window, &case_id)?;
    window.state::<ModelChat>().create_from_resource(
        &window.state::<crate::AppState>().0,
        &owner,
        &case_id,
        &selection,
        &request_id,
        &name,
    )
}

struct LedgerFiles(AppHandle);
impl attachments::CaseFiles for LedgerFiles {
    fn case_file(&self, case: &str, id: &str) -> DriverResult<(String, std::fs::File)> {
        attachments::CaseFiles::case_file(&self.0.state::<crate::AppState>().0, case, id)
    }
}

#[tauri::command(async)]
pub fn model_panels(
    window: WebviewWindow,
    case_id: String,
    action: panels::Action,
) -> DriverResult<panels::Panel> {
    let owner = skill_owner(&window, &case_id)?;
    let platform = window.state::<crate::platforms::NativeDrivers>();
    window.state::<ModelChat>().panels(
        &owner,
        &case_id,
        action,
        platform.documents.as_ref(),
        || verify_owner(&window, &case_id, &owner),
    )
}

#[tauri::command(async)]
pub fn model_evidence(
    window: WebviewWindow,
    case_id: String,
    action: agent::evidence::ledger::Action,
) -> DriverResult<agent::evidence::ledger::Panel> {
    let owner = skill_owner(&window, &case_id)?;
    window.state::<ModelChat>().evidence_ledger(
        &window.state::<crate::AppState>().0,
        &owner,
        &case_id,
        action,
        || verify_owner(&window, &case_id, &owner),
    )
}

pub(super) fn skill_owner(window: &WebviewWindow, case_id: &str) -> DriverResult<String> {
    local(window)?;
    let owner = super::sync::workspace_owner(window.app_handle())?;
    if case_id != "00000000-0000-0000-0000-000000000000" {
        agent::CaseReader::check_case(&window.state::<crate::AppState>().0, case_id)?;
    }
    Ok(owner)
}

pub(super) fn verify_owner(window: &WebviewWindow, case: &str, owner: &str) -> DriverResult<()> {
    if skill_owner(window, case)? != owner {
        return Err(error("sync_account_changed"));
    }
    Ok(())
}
#[tauri::command(async)]
pub fn preview_chat_import(
    window: WebviewWindow,
    case_id: String,
    provider: String,
    connection: String,
) -> DriverResult<Option<history::import::Preview>> {
    let owner = skill_owner(&window, &case_id)?;
    let platform = window.state::<crate::platforms::NativeDrivers>();
    window.state::<ModelChat>().preview_archive(
        &owner,
        &case_id,
        &provider,
        &connection,
        platform.documents.as_ref(),
        || verify_owner(&window, &case_id, &owner),
    )
}
#[tauri::command(async)]
pub fn confirm_chat_import(
    window: WebviewWindow,
    case_id: String,
    request: history::import::Confirm,
) -> DriverResult<history::import::Imported> {
    let owner = skill_owner(&window, &case_id)?;
    window
        .state::<ModelChat>()
        .import_archive(&owner, &case_id, request, || {
            verify_owner(&window, &case_id, &owner)
        })
}
#[tauri::command(async)]
pub fn cancel_chat_import(
    window: WebviewWindow,
    case_id: String,
    ticket: String,
) -> DriverResult<()> {
    let owner = skill_owner(&window, &case_id)?;
    window
        .state::<ModelChat>()
        .release_archive(&owner, &case_id, &ticket)
}

#[tauri::command(async)]
pub fn exchange_skill_bundle(
    window: WebviewWindow,
    case_id: String,
    action: resources::bundle::Action,
) -> DriverResult<resources::bundle::Reply> {
    let owner = skill_owner(&window, &case_id)?;
    let platform = window.state::<crate::platforms::NativeDrivers>();
    window.state::<ModelChat>().exchange_bundle(
        &owner,
        &case_id,
        action,
        platform.documents.as_ref(),
        || verify_owner(&window, &case_id, &owner),
    )
}
#[tauri::command(async)]
pub fn pick_skill_file(
    window: WebviewWindow,
    case_id: String,
) -> DriverResult<Option<skills::exchange::Preview>> {
    let owner = skill_owner(&window, &case_id)?;
    let platform = window.state::<crate::platforms::NativeDrivers>();
    let file = skills::exchange::pick(platform.documents.as_ref())?;
    if skill_owner(&window, &case_id)? != owner {
        return Err(error("sync_account_changed"));
    }
    Ok(file)
}

#[tauri::command(async)]
pub fn export_skill_file(
    window: WebviewWindow,
    case_id: String,
    base: skills::Base,
) -> DriverResult<bool> {
    let owner = skill_owner(&window, &case_id)?;
    let platform = window.state::<crate::platforms::NativeDrivers>();
    window.state::<ModelChat>().history()?.export_skill(
        &owner,
        &case_id,
        base,
        platform.documents.as_ref(),
    )
}
#[tauri::command(async)]
pub fn case_chat_notes(
    window: WebviewWindow,
    case_id: String,
    provider: String,
    connection: String,
    request: memory::Action,
) -> DriverResult<Vec<memory::Entry>> {
    local(&window)?;
    let owner = super::sync::workspace_owner(window.app_handle())?;
    let app = window.state::<crate::AppState>();
    agent::CaseReader::check_case(&app.0, &case_id)?;
    window.state::<ModelChat>().history()?.case_notes(
        &owner,
        &case_id,
        &provider,
        &connection,
        request,
    )
}
#[tauri::command(async)]
pub fn reject_chat_word_edit(
    window: WebviewWindow,
    case_id: String,
    id: String,
    turn: usize,
) -> DriverResult<()> {
    local(&window)?;
    let owner = super::sync::workspace_owner(window.app_handle())?;
    let chat = window.state::<ModelChat>();
    chat.session(&owner, &id)?.reject_word_edit(&case_id, turn)
}
#[tauri::command(async)]
pub fn model_activity(
    window: WebviewWindow,
    case_id: String,
    session: String,
    command: history::activity::Command,
) -> DriverResult<history::activity::Report> {
    let owner = skill_owner(&window, &case_id)?;
    let result = window
        .state::<ModelChat>()
        .history()?
        .activity(&owner, &case_id, &session, command)?;
    if skill_owner(&window, &case_id)? != owner {
        return Err(error("sync_account_changed"));
    }
    Ok(result)
}

#[tauri::command(async)]
pub fn export_model_activity(
    window: WebviewWindow,
    case_id: String,
    session: String,
    digest: String,
) -> DriverResult<bool> {
    use crate::platforms::NativeDrivers;
    use hm_runtime::Capability;
    let owner = skill_owner(&window, &case_id)?;
    let view = window.state::<ModelChat>().history()?.activity(
        &owner,
        &case_id,
        &session,
        history::activity::Command::Inspect,
    )?;
    let bytes = view.exported(&digest)?;
    if skill_owner(&window, &case_id)? != owner {
        return Err(error("sync_account_changed"));
    }
    let platform = window.state::<NativeDrivers>();
    platform.manifest().require(Capability::FileExport)?;
    platform
        .documents
        .export(
            "保存脱敏运行记录",
            "会话运行记录.json",
            &mut bytes.as_slice(),
        )
        .map(|v| v.is_some())
}
#[tauri::command]
pub async fn model_connectors(
    window: WebviewWindow,
    case_id: String,
    action: connectors::Action,
) -> DriverResult<connectors::Panel> {
    local(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let owner = skill_owner(&window, &case_id)?;
        window
            .state::<ModelChat>()
            .connectors(&owner, &case_id, action, &|| {
                verify_owner(&window, &case_id, &owner)
            })
    })
    .await
    .map_err(|_| error("agent_connector_unavailable"))?
}
#[derive(serde::Serialize)]
pub struct CompanionView {
    endpoint: Option<String>,
    panel: board::links::Panel,
}

#[tauri::command]
pub async fn model_companion(
    window: WebviewWindow,
    address: board::links::Address,
    action: board::links::Host,
) -> DriverResult<Option<CompanionView>> {
    local(&window)?;
    #[cfg(windows)]
    {
        companion::host(window, address, action).await.map(Some)
    }
    #[cfg(not(windows))]
    {
        let _ = address;
        if matches!(action, board::links::Host::List) {
            Ok(None)
        } else {
            Err(error("agent_companion_unavailable"))
        }
    }
}

#[tauri::command]
pub async fn model_board(
    window: WebviewWindow,
    case_id: String,
    provider: String,
    connection: String,
    session: String,
    action: board::Action,
) -> DriverResult<board::Panel> {
    let owner = skill_owner(&window, &case_id)?;
    let chat = window.state::<ModelChat>();
    let (view, work) = chat
        .board(&owner, &case_id, &provider, &connection, &session, action)
        .await?;
    verify_owner(&window, &case_id, &owner)?;
    if let Some(work) = work {
        for _ in 0..2 {
            let (app, owner, case_id, work) =
                (window.clone(), owner.clone(), case_id.clone(), work.clone());
            tauri::async_runtime::spawn(async move {
                let workspace = app.state::<crate::AppState>();
                let state = app.state::<ModelChat>();
                let check = || verify_owner(&app, &case_id, &owner);
                if let Err(error) = state.drive_work(&work, &workspace.0, &check).await {
                    eprintln!("work queue paused ({})", error.code);
                }
            });
        }
    }
    Ok(view)
}
#[tauri::command(async)]
pub fn model_session_action(
    window: WebviewWindow,
    case_id: String,
    session: String,
    command: history::organize::Command,
) -> DriverResult<history::organize::View> {
    let owner = skill_owner(&window, &case_id)?;
    let result = window
        .state::<ModelChat>()
        .history()?
        .organize(&owner, &case_id, &session, command)?;
    if skill_owner(&window, &case_id)? != owner {
        return Err(error("sync_account_changed"));
    }
    Ok(result)
}
#[tauri::command(async)]
pub fn model_history_list(window: WebviewWindow) -> DriverResult<Vec<history::Session>> {
    local(&window)?;
    window
        .state::<ModelChat>()
        .history()?
        .list_for_owner(&super::sync::workspace_owner(window.app_handle())?)
}
#[tauri::command(async)]
pub fn model_history_open(
    window: WebviewWindow,
    id: String,
) -> DriverResult<Vec<history::SavedTurn>> {
    local(&window)?;
    window
        .state::<ModelChat>()
        .session(&super::sync::workspace_owner(window.app_handle())?, &id)?
        .turns()
}
#[tauri::command]
pub async fn archive_chat_document(
    window: WebviewWindow,
    case_id: String,
    id: String,
    turn: usize,
    name: String,
) -> DriverResult<String> {
    local(&window)?;
    let model = window.state::<ModelChat>();
    let app = window.state::<crate::AppState>();
    model
        .session(&super::sync::workspace_owner(window.app_handle())?, &id)?
        .archive_document(&app.0, &case_id, turn, &name)
        .await
}
#[tauri::command(async)]
pub fn apply_chat_word_edit(
    window: WebviewWindow,
    case_id: String,
    id: String,
    turn: usize,
    selected: Vec<usize>,
    author: Option<String>,
    confirmed_mixed: Option<Vec<usize>>,
) -> DriverResult<String> {
    local(&window)?;
    let owner = super::sync::workspace_owner(window.app_handle())?;
    let chat = window.state::<ModelChat>();
    let session = chat.session(&owner, &id)?;
    let app = window.state::<crate::AppState>();
    let store = app.0.lock()?;
    session.commit_word_selection(
        &store,
        &case_id,
        turn,
        documents::WordSelection {
            selected: &selected,
            author: author.as_deref(),
            confirmed_mixed: confirmed_mixed.as_deref().unwrap_or_default(),
        },
    )
}
#[tauri::command(async)]
pub fn archive_chat_transcript(
    window: WebviewWindow,
    case_id: String,
    id: String,
) -> DriverResult<String> {
    local(&window)?;
    let owner = super::sync::workspace_owner(window.app_handle())?;
    let chat = window.state::<ModelChat>();
    let session = chat.session(&owner, &id)?;
    let app = window.state::<crate::AppState>();
    let store = app.0.lock()?;
    session.archive_transcript(&store, &case_id)
}
#[tauri::command]
pub async fn export_chat_document(
    window: WebviewWindow,
    case_id: String,
    id: String,
    turn: usize,
    name: String,
) -> DriverResult<bool> {
    use crate::platforms::NativeDrivers;
    use hm_runtime::Capability;
    local(&window)?;
    let model = window.state::<ModelChat>();
    let owner = super::sync::workspace_owner(window.app_handle())?;
    let bytes = model
        .session(&owner, &id)?
        .document_bytes(&case_id, turn, &name)
        .await?;
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        if super::sync::workspace_owner(&app)? != owner {
            return Err(error("sync_account_changed"));
        }
        let platform = app.state::<NativeDrivers>();
        platform.manifest().require(Capability::FileExport)?;
        platform
            .documents
            .export("保存对话文件", &name, &mut bytes.as_slice())
            .map(|r| r.is_some())
    })
    .await
    .map_err(|_| error("storage_unavailable"))?
}
#[tauri::command(async)]
pub fn save_chat_work(
    window: WebviewWindow,
    case_id: String,
    id: String,
    turn: usize,
    review: case_work::Review,
) -> DriverResult<case_work::Receipt> {
    local(&window)?;
    let model = window.state::<ModelChat>();
    let app = window.state::<crate::AppState>();
    let session = model.session(&super::sync::workspace_owner(window.app_handle())?, &id)?;
    let store = app.0.lock()?;
    session.review_work(&store, &case_id, turn, review)
}
#[tauri::command]
pub fn model_tool_catalog(
    window: WebviewWindow,
    case_read: bool,
    register: bool,
    wechat: Option<WechatIntent>,
    case_id: Option<String>,
    draft: Option<CatalogDraft>,
) -> DriverResult<Vec<agent::ToolInfo>> {
    local(&window)?;
    let owner = super::sync::workspace_owner(window.app_handle())?;
    if let Some(case) = case_id
        .as_deref()
        .filter(|id| *id != "00000000-0000-0000-0000-000000000000")
    {
        agent::CaseReader::check_case(&window.state::<crate::AppState>().0, case)?;
    }
    if let (Some(case), Some(draft)) = (case_id.as_deref(), draft) {
        let result = window.state::<ModelChat>().draft_catalog(
            &owner,
            case,
            case_read,
            register,
            wechat.unwrap_or_default(),
            draft,
        )?;
        verify_owner(&window, case, &owner)?;
        return Ok(result);
    }
    window.state::<ModelChat>().interactive_catalog(
        &owner,
        case_id.as_deref(),
        case_read,
        register,
        wechat.unwrap_or_default(),
    )
}
#[tauri::command]
pub fn model_dsh_installed(window: WebviewWindow) -> DriverResult<bool> {
    local(&window)?;
    Ok(cfg!(windows) && option_env!("ANJIAN_SDK_SHA").is_some())
}
#[tauri::command]
pub fn model_catalog(window: WebviewWindow) -> DriverResult<Vec<(&'static str, Capabilities)>> {
    local(&window)?;
    Ok(window.state::<ModelChat>().catalog())
}
#[tauri::command]
pub async fn model_switch(window: WebviewWindow, edit: SwitchModel) -> DriverResult<()> {
    local(&window)?;
    let owner = super::sync::workspace_owner(window.app_handle())?;
    window.state::<ModelChat>().switch_model(edit, &owner).await
}
#[tauri::command]
pub async fn agent_settings(
    window: WebviewWindow,
    case_id: String,
    provider: String,
    connection: String,
    session: Option<String>,
    command: profile::Command,
) -> DriverResult<profile::Report> {
    let owner = skill_owner(&window, &case_id)?;
    let result = window
        .state::<ModelChat>()
        .settings(
            &owner,
            &case_id,
            (&provider, &connection),
            session.as_deref(),
            command,
            || verify_owner(&window, &case_id, &owner),
        )
        .await?;
    verify_owner(&window, &case_id, &owner)?;
    Ok(result)
}

#[tauri::command]
pub async fn model_status(
    window: WebviewWindow,
    provider: String,
    case_id: Option<String>,
    connection: Option<String>,
    session: Option<String>,
) -> DriverResult<Access> {
    local(&window)?;
    let state = window.state::<ModelChat>();
    match (case_id, connection, session) {
        (Some(case), Some(connection), Some(session)) => {
            state
                .session_access(&case, &provider, &connection, &session)
                .await
        }
        (None, None, None) => state.access(&provider).await,
        _ => Err(error("research_arguments_invalid")),
    }
}
#[tauri::command]
pub async fn model_choices(
    window: WebviewWindow,
    provider: String,
    connection: String,
) -> DriverResult<Vec<ModelChoice>> {
    local(&window)?;
    window
        .state::<ModelChat>()
        .model_choices(&provider, &connection)
        .await
}
#[tauri::command]
pub async fn model_connect(window: WebviewWindow, provider: String) -> DriverResult<()> {
    local(&window)?;
    window.state::<ModelChat>().connect(&provider).await
}
#[tauri::command]
pub async fn model_disconnect(window: WebviewWindow, provider: String) -> DriverResult<()> {
    local(&window)?;
    window.state::<ModelChat>().disconnect(&provider).await
}
#[tauri::command]
pub async fn model_reset(
    window: WebviewWindow,
    case_id: String,
    provider: String,
    connection: String,
) -> DriverResult<()> {
    local(&window)?;
    window
        .state::<ModelChat>()
        .reset(&case_id, &provider, &connection)
        .await
}
#[tauri::command]
pub fn model_stop(window: WebviewWindow, request_id: String) -> DriverResult<bool> {
    local(&window)?;
    window.state::<ModelChat>().cancel(&request_id)
}
#[tauri::command]
pub async fn model_send(
    window: WebviewWindow,
    mut request: Input,
    on_text: tauri::ipc::Channel<Event>,
) -> DriverResult<Reply> {
    local(&window)?;
    let state = window.state::<ModelChat>();
    if request.wechat == WechatIntent::Draft && !can_draft(window.app_handle()) {
        return Err(error("agent_wechat_unavailable"));
    }
    let owner = if state.prepare_interactive(&mut request)? {
        let app = window.app_handle().clone();
        Some(
            tauri::async_runtime::spawn_blocking(move || super::sync::workspace_owner(&app))
                .await
                .map_err(|_| error("identity_service_unavailable"))??,
        )
    } else {
        None
    };
    request.tool_owner = owner.clone();
    let workspace = window.state::<crate::AppState>();
    state
        .send_with_reader(
            request,
            &|event| {
                if let Some(expected) = owner
                    .as_deref()
                    .filter(|_| !matches!(event, Event::Delta(_)))
                {
                    if super::sync::workspace_owner(window.app_handle())? != expected {
                        return Err(error("sync_account_changed"));
                    }
                }
                if let (Event::Step(step), Some(owner)) = (&event, &owner) {
                    if let Some(draft) = &step.message {
                        register_message(window.app_handle(), owner, &draft.id)?;
                    }
                }
                on_text
                    .send(event)
                    .map_err(|_| error("research_interrupted"))
            },
            Some(&workspace.0),
        )
        .await
}

fn can_draft(app: &AppHandle) -> bool {
    app.state::<super::RuntimeState>()
        .manifest
        .subsystems
        .iter()
        .any(|s| {
            s.state == hm_runtime::Availability::Ready
                && s.capabilities
                    .contains(&hm_runtime::Capability::PersonalWechat)
        })
}

#[cfg(desktop)]
fn register_message(app: &AppHandle, owner: &str, draft: &str) -> DriverResult<()> {
    if !can_draft(app) {
        return Err(error("agent_wechat_unavailable"));
    }
    super::automations::personal::register_draft(app, owner, draft).map_err(DriverError::io)
}

#[cfg(mobile)]
fn register_message(_: &AppHandle, _: &str, _: &str) -> DriverResult<()> {
    Err(error("agent_wechat_unavailable"))
}
