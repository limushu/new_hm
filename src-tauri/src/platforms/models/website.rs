mod official;
use self::official as web;
use super::{error, AppHandle, Manager};
use hm_application::model_chat::*;
use hm_runtime::platform::DriverResult;
use tauri::WebviewWindow;
use tokio::sync::watch;
pub(super) fn register(app: &AppHandle) -> std::sync::Arc<dyn ModelDriver> {
    app.manage(web::MainAccount::default());
    std::sync::Arc::new(Website(app.clone()))
}
struct Website(AppHandle);
impl Website {
    fn window(&self) -> DriverResult<WebviewWindow> {
        self.0
            .get_webview_window("main")
            .ok_or_else(|| error("main_chat_window"))
    }
}
impl ModelDriver for Website {
    fn id(&self) -> &'static str {
        "zhihe-main"
    }
    fn committed_choice(&self, checkpoint: &str) -> Option<String> {
        providers::website::Conversation::committed_choice(checkpoint)
    }
    fn capabilities(&self) -> Capabilities {
        Capabilities {
            research_expert: Some("智合"),
            installed: cfg!(windows),
            history: HistoryMode::ProviderSession,
            background_tasks: cfg!(windows),
            text_files: true,
            originals: true,
            original_limit_bytes: context::ATTACHMENT_BYTES,
            original_extensions: &[
                "md", "markdown", "txt", "docx", "pdf", "xlsx", "csv", "png", "jpg", "jpeg",
            ],
            streaming: false,
            collect_reply: true,
        }
    }
    fn access(&self) -> Async<'_, Access> {
        Box::pin(async move {
            let status = web::status(self.window()?).await?;
            Ok(Access {
                status,
                connection: (status == "ready").then(|| "official-web".into()),
                model: None,
                reasoning_efforts: Vec::new(),
                window_tokens: None,
            })
        })
    }
    #[cfg(windows)]
    fn choices<'a>(&'a self, connection: &'a str) -> Async<'a, Vec<ModelChoice>> {
        Box::pin(async move {
            if self.access().await?.connection.as_deref() != Some(connection) {
                return Err(error("research_endpoint_expired"));
            }
            Ok(vec![ModelChoice {
                id: web::managed_route(&self.window()?).await?,
                name: "主站自动选择".into(),
                connection: connection.into(),
            }])
        })
    }
    #[cfg(windows)]
    fn access_for<'a>(&'a self, model: Option<&'a str>) -> Async<'a, Access> {
        Box::pin(async move {
            let access = self.access().await?;
            if let (Some(route), "ready") = (model, access.status) {
                if web::managed_route(&self.window()?).await? != route {
                    return Err(error("research_endpoint_expired"));
                }
            }
            Ok(access)
        })
    }
    #[cfg(windows)]
    fn scheduled_access<'a>(&'a self, model: Option<&'a str>) -> Async<'a, Access> {
        Box::pin(async move {
            let route = model.ok_or_else(|| error("research_model_invalid"))?;
            let restore = async {
                loop {
                    let access = self.access_for(Some(route)).await?;
                    if access.status != "loading" {
                        return Ok(access);
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(350)).await;
                }
            };
            tokio::time::timeout(std::time::Duration::from_secs(12), restore)
                .await
                .map_err(|_| error("model_connection_required"))?
        })
    }
    fn connect(&self) -> Async<'_, ()> {
        Box::pin(async move { web::open_account(self.window()?).await })
    }
    fn disconnect(&self) -> Async<'_, ()> {
        Box::pin(async move { web::close_account(self.window()?).await })
    }
    fn next<'a>(
        &'a self,
        case: &'a str,
        cursor: &'a str,
        request: &'a str,
    ) -> Async<'a, Option<(Question, String)>> {
        Box::pin(async move { web::next(self.window()?, case, cursor, request).await })
    }
    fn document<'a>(&'a self, output: &'a documents::Source) -> Async<'a, Vec<u8>> {
        Box::pin(async move { web::document(self.window()?, output).await })
    }
    #[cfg(not(windows))]
    fn run<'a>(
        &'a self,
        _: Exchange<'a>,
        _: watch::Receiver<bool>,
        _: &'a Sink<'a>,
    ) -> Async<'a, Outcome> {
        Box::pin(async { Err(error("model_driver_unavailable")) })
    }
    #[cfg(windows)]
    fn run<'a>(
        &'a self,
        t: Exchange<'a>,
        mut cancel: watch::Receiver<bool>,
        _: &'a Sink<'a>,
    ) -> Async<'a, Outcome> {
        Box::pin(async move {
            let win = self.window()?;
            let refs = if t.checkpoint.is_none() {
                t.input.files.clone()
            } else {
                vec![]
            };
            let case = t.case_id.to_owned();
            let app = self.0.clone();
            let originals = tauri::async_runtime::spawn_blocking(move || {
                use base64::{engine::general_purpose::STANDARD, Engine};
                let state = app.state::<crate::AppState>();
                let store = state.0.lock()?;
                let mut names = std::collections::HashSet::new();
                originals::read_selected(&store, &case, &refs)?
                    .into_iter()
                    .map(|(file, bytes)| {
                        if !names.insert(file.name.to_lowercase()) {
                            return Err(error("main_chat_file_names"));
                        }
                        Ok(web::OriginalFile {
                            name: file.name,
                            mime: file.mime,
                            data: STANDARD.encode(bytes),
                        })
                    })
                    .collect::<DriverResult<Vec<_>>>()
            })
            .await
            .map_err(|_| error("research_unavailable"))??;
            let send = web::submit(win, &t, originals);
            resolve(send, &mut cancel).await
        })
    }
}
#[cfg(windows)]
async fn resolve(
    result: impl std::future::Future<
        Output = DriverResult<hm_application::model_chat::providers::website::Reply>,
    >,
    cancel: &mut watch::Receiver<bool>,
) -> DriverResult<Outcome> {
    tokio::select! {
        biased;
        _ = cancel.wait_for(|v| *v) => Ok(Outcome { state: Finish::Stopped, answer: String::new(), cursor: None, documents: vec![],interaction:None,suggestions:vec![],usage:None }),
        reply = result => {
            let reply = reply?;
            Ok(Outcome { state: if reply.interaction.is_some(){Finish::Waiting}else{Finish::Complete}, answer: reply.answer, cursor: Some(reply.cursor), documents: reply.documents,interaction:reply.interaction,suggestions:reply.suggestions,usage:None })
        }
    }
}
