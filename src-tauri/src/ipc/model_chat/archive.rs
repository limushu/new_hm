use super::*;

#[tauri::command(async)]
pub fn preview_chat_import(
    window: WebviewWindow,
    case_id: String,
    provider: String,
    connection: String,
) -> DriverResult<Option<history::import::Preview>> {
    let owner = skill_owner(&window, &case_id)?;
    let documents = window.state::<DocumentService>();
    window.state::<ModelChat>().preview_archive(
        &owner,
        &case_id,
        &provider,
        &connection,
        documents.inner(),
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
    let documents = window.state::<DocumentService>();
    window
        .state::<ModelChat>()
        .exchange_bundle(&owner, &case_id, action, documents.inner(), || {
            verify_owner(&window, &case_id, &owner)
        })
}
#[tauri::command(async)]
pub fn pick_skill_file(
    window: WebviewWindow,
    case_id: String,
) -> DriverResult<Option<skills::exchange::Preview>> {
    let owner = skill_owner(&window, &case_id)?;
    let documents = window.state::<DocumentService>();
    let file = skills::exchange::pick(documents.inner())?;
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
    let documents = window.state::<DocumentService>();
    window
        .state::<ModelChat>()
        .history()?
        .export_skill(&owner, &case_id, base, documents.inner())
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
    let owner = crate::workspace_owner(window.app_handle())?;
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
    let owner = crate::workspace_owner(window.app_handle())?;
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
    window
        .state::<DocumentService>()
        .export_bytes("保存脱敏运行记录", "会话运行记录.json", &bytes)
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
        .session(&crate::workspace_owner(window.app_handle())?, &id)?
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
    let owner = crate::workspace_owner(window.app_handle())?;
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
    let owner = crate::workspace_owner(window.app_handle())?;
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
    local(&window)?;
    let model = window.state::<ModelChat>();
    let owner = crate::workspace_owner(window.app_handle())?;
    let bytes = model
        .session(&owner, &id)?
        .document_bytes(&case_id, turn, &name)
        .await?;
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        if crate::workspace_owner(&app)? != owner {
            return Err(error("sync_account_changed"));
        }
        app.state::<DocumentService>()
            .export_bytes("保存对话文件", &name, &bytes)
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
    let session = model.session(&crate::workspace_owner(window.app_handle())?, &id)?;
    let store = app.0.lock()?;
    session.review_work(&store, &case_id, turn, review)
}
