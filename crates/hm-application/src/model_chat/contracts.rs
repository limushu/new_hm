use hm_runtime::platform::DriverResult;
use serde::{Deserialize, Serialize};
use std::{future::Future, pin::Pin};
use tokio::sync::watch;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct FileRef {
    pub id: String,
    pub name: String,
    pub mime: String,
    pub size: usize,
    pub digest: String,
}
#[derive(Clone, Deserialize, Serialize, Debug, Default)]
pub struct Question {
    pub question: String,
    #[serde(default)]
    pub files: Vec<FileRef>,
}
#[derive(Clone, Deserialize, Serialize, Debug)]
pub struct Past {
    #[serde(flatten)]
    pub input: Question,
    pub answer: String,
}
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum HistoryMode {
    Messages,
    ProviderSession,
}
#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub installed: bool,
    pub history: HistoryMode,
    pub text_files: bool,
    pub originals: bool,
    pub streaming: bool,
    pub collect_reply: bool,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Access {
    pub status: &'static str,
    pub connection: Option<String>,
    pub model: Option<String>,
}
impl Access {
    pub fn state(status: &'static str) -> Self {
        Self {
            status,
            connection: None,
            model: None,
        }
    }
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Input {
    pub provider: String,
    pub connection: String,
    pub case_id: String,
    pub request_id: String,
    /// Collect an earlier request without a second provider submission.
    pub collect_request_id: Option<String>,
    pub conversation_id: Option<String>,
    pub input: Question,
    #[serde(default)]
    pub display: Option<super::history::DisplayQuestion>,
    /// Approved local draft opened after restart. Only valid on a new messages-mode session.
    #[serde(default)]
    pub history: Vec<Past>,
}
pub struct Exchange<'a> {
    pub request_id: &'a str,
    pub case_id: &'a str,
    pub connection: &'a str,
    pub cursor: Option<&'a str>,
    pub input: &'a Question,
    pub past: &'a [Past],
}
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Finish {
    Complete,
    Length,
    Stopped,
}
pub struct Outcome {
    pub state: Finish,
    pub answer: String,
    pub cursor: Option<String>,
    pub documents: Vec<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reply {
    pub state: Finish,
    pub answer: String,
    pub documents: Vec<String>,
    pub conversation_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub history_saved: Option<bool>,
}
#[derive(Clone, Serialize)]
#[serde(tag = "type", content = "text", rename_all = "lowercase")]
pub enum Event {
    Ready,
    Delta(String),
}
pub type Sink<'a> = dyn Fn(Event) -> DriverResult<()> + Send + Sync + 'a;
pub type Async<'a, T> = Pin<Box<dyn Future<Output = DriverResult<T>> + Send + 'a>>;
pub trait ModelDriver: Send + Sync {
    fn id(&self) -> &'static str;
    fn capabilities(&self) -> Capabilities;
    fn access(&self) -> Async<'_, Access>;
    fn connect(&self) -> Async<'_, ()>;
    fn disconnect(&self) -> Async<'_, ()>;
    fn document<'a>(&'a self, _output: &'a super::documents::Source) -> Async<'a, Vec<u8>> {
        Box::pin(async { Err(super::err("model_document_unsupported")) })
    }
    fn reset(&self) -> Async<'_, ()> {
        Box::pin(async { Ok(()) })
    }
    fn collect<'a>(
        &'a self,
        _case_id: &'a str,
        _request_id: &'a str,
        _cancel: watch::Receiver<bool>,
    ) -> Async<'a, Outcome> {
        Box::pin(async {
            Err(hm_runtime::platform::DriverError::invalid_state(
                "model_reply_unavailable",
            ))
        })
    }
    fn run<'a>(
        &'a self,
        input: Exchange<'a>,
        cancel: watch::Receiver<bool>,
        events: &'a Sink<'a>,
    ) -> Async<'a, Outcome>;
}
