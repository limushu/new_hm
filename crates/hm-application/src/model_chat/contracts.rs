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
impl FileRef {
    /// The archived bytes, ownership lookup and selected representation must match the approved reference.
    pub fn verify_current(&self, current: &Self) -> DriverResult<()> {
        if self == current {
            Ok(())
        } else {
            Err(super::err("research_attachment_changed"))
        }
    }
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
    /// Name shown when this service is available as a delegated research tool.
    pub research_expert: Option<&'static str>,
    pub installed: bool,
    pub history: HistoryMode,
    /// Can execute a new unattended turn on this device without opening an interactive login.
    pub background_tasks: bool,
    pub text_files: bool,
    pub originals: bool,
    /// Maximum bytes per original on this transport, independent of the session mode.
    pub original_limit_bytes: usize,
    pub original_extensions: &'static [&'static str],
    pub streaming: bool,
    pub collect_reply: bool,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Access {
    pub status: &'static str,
    pub connection: Option<String>,
    pub model: Option<String>,
    pub window_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub reasoning_efforts: Vec<String>,
}
impl Access {
    pub fn state(status: &'static str) -> Self {
        Self {
            status,
            connection: None,
            model: None,
            reasoning_efforts: Vec::new(),
            window_tokens: None,
        }
    }
}
#[derive(Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum WechatIntent {
    #[default]
    None,
    Describe,
    Draft,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CatalogDraft {
    pub provider: String,
    pub connection: String,
    #[serde(default)]
    pub model: String,
    pub session: Option<String>,
    #[serde(default)]
    pub question: String,
    #[serde(default)]
    pub plan_only: bool,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Input {
    /// Set by the host after resolving the current workspace. Never accepted from IPC.
    #[serde(skip)]
    pub tool_owner: Option<String>,
    /// Host-issued. A background task and a provider cannot opt into user prompts.
    #[serde(skip)]
    pub interactive: bool,
    /// Restricts a new interactive turn. Recovery uses the pinned run.
    #[serde(default)]
    pub plan_only: bool,
    /// Only an interactive turn may opt in to local work on its explicit target.
    #[serde(default)]
    pub auto_local: bool,
    #[serde(default)]
    pub skill: Option<super::skills::Base>,
    #[serde(default)]
    pub local_files: Vec<FileRef>,
    #[serde(default)]
    pub workspace_read: bool,
    #[serde(default)]
    pub wechat: super::WechatIntent,
    #[serde(default)]
    pub research_provider: Option<String>,
    #[serde(default)]
    pub research_first: bool,
    #[serde(default)]
    pub annotate_material: Option<String>,
    #[serde(default)]
    pub edit_material: Option<String>,
    #[serde(default)]
    pub case_agent: bool,
    #[serde(skip)]
    pub use_case_notes: bool,
    pub provider: String,
    pub connection: String,
    pub case_id: String,
    pub request_id: String,
    #[serde(default)]
    pub queue_revision: Option<String>,
    #[serde(default)]
    pub goal: Option<String>,
    /// Collect an earlier request without a second provider submission.
    pub collect_request_id: Option<String>,
    #[serde(default)]
    pub decision: Option<Decision>,
    pub conversation_id: Option<String>,
    pub input: Question,
    #[serde(default)]
    pub display: Option<super::history::DisplayQuestion>,
    /// Approved local draft opened after restart. Only valid on a new messages-mode session.
    #[serde(default)]
    pub history: Vec<Past>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Interaction {
    /// Set only by a local suspended question. Never accepted from a driver.
    #[serde(default)]
    pub clarification: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission: Option<PermissionView>,
    pub id: String,
    pub prompt: String,
    pub options: Vec<String>,
    #[serde(default)]
    pub multiple: bool,
    #[serde(default)]
    pub groups: Vec<ChoiceGroup>,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Disclosure {
    Names,
    Catalog,
    Excerpts,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NameSelection {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<String>,
    pub max_items: usize,
    pub max_bytes: usize,
    /// One-based row indices. Name-only hits cannot confer read access.
    pub readable: Vec<usize>,
    /// A disjoint set. These rows can be inspected here but share only their names.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub photos: Vec<usize>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PermissionView {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name_selection: Option<NameSelection>,
    /// Present only on host-created, staged reads. Choices are the exact
    /// excerpts the user can share. No locator or driver credentials here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub purpose: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub preview: Vec<String>,
    /// Only an extra, explicit selection in the host form may include body access.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub selected_reads: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disclosure: Option<Disclosure>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remember_minutes: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub operation: String,
    pub target: String,
    pub provider: String,
    pub version: u16,
    pub capability: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct ChoiceGroup {
    pub prompt: String,
    pub start: usize,
    pub count: usize,
    pub multiple: bool,
}
impl Interaction {
    pub fn accepts(&self, selected: &[usize]) -> bool {
        !selected.is_empty()
            && selected.iter().all(|&n| n < self.options.len())
            && selected
                .iter()
                .collect::<std::collections::HashSet<_>>()
                .len()
                == selected.len()
            && if self.groups.is_empty() {
                self.multiple || selected.len() == 1
            } else {
                self.groups.iter().all(|g| {
                    let n = selected
                        .iter()
                        .filter(|&&i| i >= g.start && i - g.start < g.count)
                        .count();
                    n >= 1 && (g.multiple || n == 1)
                })
            }
    }
}
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Decision {
    /// Free text and skip are available only on a matching clarification.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answer: Option<UserAnswer>,
    pub id: String,
    pub selected: Vec<usize>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct UserAnswer {
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub skip: bool,
}
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum CheckpointAction {
    Progress,
    CommitChoice,
    ChoiceNotSent,
}
pub type CheckpointSink<'a> = dyn Fn(&str, CheckpointAction) -> DriverResult<()> + Send + Sync + 'a;
pub struct Exchange<'a> {
    pub model: Option<&'a str>,
    pub request_id: &'a str,
    pub case_id: &'a str,
    pub connection: &'a str,
    pub cursor: Option<&'a str>,
    pub input: &'a Question,
    pub past: &'a [Past],
    pub checkpoint: Option<&'a str>,
    pub record: &'a CheckpointSink<'a>,
    pub decision: Option<&'a Decision>,
}
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Finish {
    Complete,
    Length,
    Stopped,
    Waiting,
}
pub struct Outcome {
    pub usage: Option<super::context::ModelUsage>,
    pub state: Finish,
    pub answer: String,
    pub cursor: Option<String>,
    pub documents: Vec<String>,
    pub interaction: Option<Interaction>,
    pub suggestions: Vec<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reply {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub steps: Vec<super::agent::Step>,
    pub state: Finish,
    pub answer: String,
    pub documents: Vec<String>,
    pub conversation_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub history_saved: Option<bool>,
    pub interaction: Option<Interaction>,
    pub suggestions: Vec<String>,
}
#[derive(Clone, Serialize)]
#[serde(tag = "type", content = "text", rename_all = "lowercase")]
pub enum Event {
    Ready,
    Running(String),
    Retrying(u8),
    Submitted(String),
    Delta(String),
    Step(Box<super::agent::Step>),
}
pub type Sink<'a> = dyn Fn(Event) -> DriverResult<()> + Send + Sync + 'a;
pub type Async<'a, T> = Pin<Box<dyn Future<Output = DriverResult<T>> + Send + 'a>>;
#[derive(Serialize)]
pub struct ModelChoice {
    pub id: String,
    pub name: String,
    pub connection: String,
}
pub trait ModelDriver: Send + Sync {
    /// May only be true when no model request could have been transmitted.
    /// A disconnected stream, an HTTP response or an unknown outcome is not safe.
    fn retry_before_delivery(&self, _failure: &hm_runtime::platform::DriverError) -> bool {
        false
    }
    fn id(&self) -> &'static str;
    fn capabilities(&self) -> Capabilities;
    fn access(&self) -> Async<'_, Access>;
    /// Verify an unattended run without displaying login UI. A driver restoring
    /// a local session may wait for it and require a pinned route.
    fn scheduled_access<'a>(&'a self, model: Option<&'a str>) -> Async<'a, Access> {
        self.access_for(model)
    }
    fn access_for<'a>(&'a self, model: Option<&'a str>) -> Async<'a, Access> {
        Box::pin(async move {
            let access = self.access().await?;
            if model.is_some() && access.model.as_deref() != model {
                return Err(super::err("research_model_invalid"));
            }
            Ok(access)
        })
    }
    fn choices<'a>(&'a self, connection: &'a str) -> Async<'a, Vec<ModelChoice>> {
        Box::pin(async move {
            let access = self.access().await?;
            if access.connection.as_deref() != Some(connection) {
                return Err(super::err("research_endpoint_expired"));
            }
            Ok(access
                .model
                .into_iter()
                .map(|id| ModelChoice {
                    name: id.clone(),
                    id,
                    connection: connection.to_owned(),
                })
                .collect())
        })
    }
    fn connect(&self) -> Async<'_, ()>;
    fn disconnect(&self) -> Async<'_, ()>;
    /// Older jobs may have recorded dispatch only in the provider checkpoint.
    fn committed_choice(&self, _checkpoint: &str) -> Option<String> {
        None
    }
    fn document<'a>(&'a self, _output: &'a super::documents::Source) -> Async<'a, Vec<u8>> {
        Box::pin(async { Err(super::err("model_document_unsupported")) })
    }
    fn reset(&self) -> Async<'_, ()> {
        Box::pin(async { Ok(()) })
    }
    fn next<'a>(
        &'a self,
        _case: &'a str,
        _cursor: &'a str,
        _request: &'a str,
    ) -> Async<'a, Option<(Question, String)>> {
        Box::pin(async { Ok(None) })
    }
    fn run<'a>(
        &'a self,
        input: Exchange<'a>,
        cancel: watch::Receiver<bool>,
        events: &'a Sink<'a>,
    ) -> Async<'a, Outcome>;
}
