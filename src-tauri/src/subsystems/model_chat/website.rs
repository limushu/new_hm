use super::official as web;
use super::{error, AppHandle, Manager, WebviewWindow};
use hm_application::model_chat::*;
use hm_runtime::platform::DriverResult;
use tokio::sync::watch;
pub(super) struct Website(pub AppHandle);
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
            text_files: true,
            originals: true,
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
                window_tokens: None,
            })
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
                let mut total = 0;
                let mut names = std::collections::HashSet::new();
                refs.into_iter()
                    .map(|expected| {
                        let (file, bytes) = originals::read(&store, &case, &expected.id)?;
                        if file != expected {
                            return Err(error("research_attachment_changed"));
                        }
                        total += bytes.len();
                        if total > hm_application::model_chat::context::ATTACHMENT_BYTES {
                            return Err(error("model_upload_batch_large"));
                        }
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
