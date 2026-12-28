use super::*;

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
    draft.note_owner = Some(crate::workspace_owner(window.app_handle())?);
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
        || crate::workspace_owner(window.app_handle()),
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
    let session = model.session(&crate::workspace_owner(window.app_handle())?, &id)?;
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
            &crate::workspace_owner(window.app_handle())?,
        )
        .await
}
#[tauri::command(async)]
pub fn assistant_read_permissions(
    window: WebviewWindow,
    request: grants::Manage,
) -> DriverResult<Vec<grants::ReadLease>> {
    local(&window)?;
    let owner = crate::workspace_owner(window.app_handle())?;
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

#[tauri::command(async)]
pub fn model_panels(
    window: WebviewWindow,
    case_id: String,
    action: panels::Action,
) -> DriverResult<panels::Panel> {
    let owner = skill_owner(&window, &case_id)?;
    let documents = window.state::<DocumentService>();
    window
        .state::<ModelChat>()
        .panels(&owner, &case_id, action, documents.inner(), || {
            verify_owner(&window, &case_id, &owner)
        })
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
