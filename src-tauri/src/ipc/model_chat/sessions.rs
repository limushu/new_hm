use super::*;

#[derive(serde::Serialize)]
pub struct CompanionView {
    pub(super) endpoint: Option<String>,
    pub(super) panel: board::links::Panel,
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
        .list_for_owner(&crate::workspace_owner(window.app_handle())?)
}
#[tauri::command(async)]
pub fn model_history_open(
    window: WebviewWindow,
    id: String,
) -> DriverResult<Vec<history::SavedTurn>> {
    local(&window)?;
    window
        .state::<ModelChat>()
        .session(&crate::workspace_owner(window.app_handle())?, &id)?
        .turns()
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
    let owner = crate::workspace_owner(window.app_handle())?;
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
    Ok(crate::assistant_installed(window.app_handle()))
}
#[tauri::command]
pub fn model_catalog(window: WebviewWindow) -> DriverResult<Vec<(&'static str, Capabilities)>> {
    local(&window)?;
    Ok(window.state::<ModelChat>().catalog())
}
#[tauri::command]
pub async fn model_switch(window: WebviewWindow, edit: SwitchModel) -> DriverResult<()> {
    local(&window)?;
    let owner = crate::workspace_owner(window.app_handle())?;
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
            tauri::async_runtime::spawn_blocking(move || crate::workspace_owner(&app))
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
                    if crate::workspace_owner(window.app_handle())? != expected {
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
