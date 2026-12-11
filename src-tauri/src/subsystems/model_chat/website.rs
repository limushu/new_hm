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
    fn capabilities(&self) -> Capabilities {
        Capabilities {
            installed: cfg!(windows),
            history: HistoryMode::ProviderSession,
            text_files: true,
            originals: true,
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
            })
        })
    }
    fn connect(&self) -> Async<'_, ()> {
        Box::pin(async move { web::open_account(self.window()?).await })
    }
    fn disconnect(&self) -> Async<'_, ()> {
        Box::pin(async move { web::close_account(self.window()?).await })
    }
    fn document<'a>(&'a self, output: &'a documents::Source) -> Async<'a, Vec<u8>> {
        Box::pin(async move { web::document(self.window()?, output).await })
    }
    fn reset(&self) -> Async<'_, ()> {
        Box::pin(async move { web::new_topic(self.window()?).await })
    }
    fn run<'a>(
        &'a self,
        t: Exchange<'a>,
        mut cancel: watch::Receiver<bool>,
        _: &'a Sink<'a>,
    ) -> Async<'a, Outcome> {
        Box::pin(async move {
            let win = self.window()?;
            let refs = t.input.files.clone();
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
                        if total > 16 * 1024 * 1024 {
                            return Err(error("research_attachment_large"));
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
            let send = web::submit(
                win,
                t.case_id.into(),
                t.cursor.map(str::to_owned),
                t.input.question.clone(),
                t.request_id,
                originals,
            );
            resolve(send, &mut cancel).await
        })
    }
    fn collect<'a>(
        &'a self,
        case_id: &'a str,
        request_id: &'a str,
        mut cancel: watch::Receiver<bool>,
    ) -> Async<'a, Outcome> {
        Box::pin(async move {
            let read = web::collect(self.window()?, case_id, request_id);
            resolve(read, &mut cancel).await
        })
    }
}
async fn resolve(
    result: impl std::future::Future<
        Output = DriverResult<hm_application::model_chat::providers::website::Reply>,
    >,
    cancel: &mut watch::Receiver<bool>,
) -> DriverResult<Outcome> {
    tokio::select! {
        biased;
        _ = cancel.wait_for(|v| *v) => Ok(Outcome { state: Finish::Stopped, answer: String::new(), cursor: None, documents: vec![] }),
        reply = result => {
            let reply = reply?;
            Ok(Outcome { state: Finish::Complete, answer: reply.answer, cursor: Some(reply.conversation_id), documents: reply.documents })
        }
    }
}
