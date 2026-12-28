use super::ModelCredentials;
use super::{error, AppHandle, Manager};
use hm_application::model_chat::{
    providers::{
        completions as conversation,
        http::ModelHttp,
        profiles::{self as chat, ModelProvider},
    },
    *,
};
use tokio::sync::watch;
pub(super) struct Completions {
    app: AppHandle,
    id: &'static str,
    provider: ModelProvider,
}
impl Completions {
    pub(super) fn new(app: AppHandle, id: &'static str, provider: ModelProvider) -> Self {
        Self { app, id, provider }
    }
}
impl ModelDriver for Completions {
    fn retry_before_delivery(&self, failure: &hm_runtime::platform::DriverError) -> bool {
        failure.code == "model_connect_failed"
    }
    fn id(&self) -> &'static str {
        self.id
    }
    fn capabilities(&self) -> Capabilities {
        Capabilities {
            research_expert: None,
            installed: self.app.state::<ModelCredentials>().0.installed(),
            history: HistoryMode::Messages,
            background_tasks: true,
            text_files: true,
            originals: self.provider == ModelProvider::Openai,
            original_limit_bytes: if self.provider == ModelProvider::Openai {
                hm_core::INLINE_BINARY_BYTES as usize
            } else {
                0
            },
            original_extensions: if self.provider == ModelProvider::Openai {
                &["pdf", "png", "jpg", "jpeg"]
            } else {
                &[]
            },
            streaming: true,
            collect_reply: false,
        }
    }
    fn access(&self) -> Async<'_, Access> {
        self.access_for(None)
    }
    fn choices<'a>(&'a self, connection: &'a str) -> Async<'a, Vec<ModelChoice>> {
        Box::pin(async move {
            let (app, p, expected) = (self.app.clone(), self.provider, connection.to_owned());
            tauri::async_runtime::spawn_blocking(move || {
                chat::choices(
                    &ModelHttp,
                    app.state::<ModelCredentials>().0.as_ref(),
                    p,
                    &expected,
                )
            })
            .await
            .map_err(|_| error("research_unavailable"))?
        })
    }
    fn access_for<'a>(&'a self, model: Option<&'a str>) -> Async<'a, Access> {
        let model = model.map(str::to_owned);
        Box::pin(async move {
            let app = self.app.clone();
            let p = self.provider;
            tauri::async_runtime::spawn_blocking(move || {
                let service = app.state::<ModelCredentials>();
                if !service.0.installed() {
                    return Ok(Access::state("unsupported"));
                }
                Ok(
                    match chat::profile_for(service.0.as_ref(), p, model.as_deref())? {
                        Some(v) => Access {
                            status: "ready",
                            connection: Some(v.connection),
                            model: Some(v.model),
                            reasoning_efforts: Vec::new(),
                            window_tokens: v.window_tokens,
                        },
                        None => Access::state("configure"),
                    },
                )
            })
            .await
            .map_err(|_| error("research_unavailable"))?
        })
    }
    fn connect(&self) -> Async<'_, ()> {
        Box::pin(async move {
            if self.access().await?.status == "ready" {
                Ok(())
            } else {
                Err(error("research_not_configured"))
            }
        })
    }
    fn disconnect(&self) -> Async<'_, ()> {
        Box::pin(async move {
            let app = self.app.clone();
            let p = self.provider;
            tauri::async_runtime::spawn_blocking(move || {
                let credentials = app.state::<ModelCredentials>();
                let _guard = credentials
                    .1
                    .lock()
                    .map_err(|_| error("research_unavailable"))?;
                credentials.0.save(p.key(), None)
            })
            .await
            .map_err(|_| error("research_unavailable"))?
        })
    }
    fn run<'a>(
        &'a self,
        turn: Exchange<'a>,
        cancel: watch::Receiver<bool>,
        events: &'a Sink<'a>,
    ) -> Async<'a, Outcome> {
        Box::pin(async move {
            let app = self.app.clone();
            let provider = self.provider;
            let (case, connection, input, past) = (
                turn.case_id.to_owned(),
                turn.connection.to_owned(),
                turn.input.clone(),
                turn.past.to_vec(),
            );
            let model = turn.model.map(str::to_owned);
            let req = tauri::async_runtime::spawn_blocking(move || {
                let state = app.state::<crate::AppState>();
                let store = state.0.lock()?;
                let service = app.state::<ModelCredentials>();
                conversation::build(
                    &store,
                    service.0.as_ref(),
                    &case,
                    provider,
                    (&connection, model.as_deref()),
                    &input,
                    &past,
                )
            })
            .await
            .map_err(|_| error("research_unavailable"))??;
            let end =
                conversation::stream(&ModelHttp, req, cancel, |s| events(Event::Delta(s.into())))
                    .await?;
            let state = match end.state {
                "complete" => Finish::Complete,
                "length" => Finish::Length,
                "stopped" => Finish::Stopped,
                _ => return Err(error("research_protocol_invalid")),
            };
            Ok(Outcome {
                usage: end.usage,
                interaction: None,
                suggestions: vec![],
                documents: vec![],
                state,
                answer: end.answer,
                cursor: None,
            })
        })
    }
}
