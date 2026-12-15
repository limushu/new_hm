//! A permission is a suspended *local* action, never a provider answer.
//! Only the trusted host can open this channel. The enclosing job owns its
//! account, case, session, request and destination. No grant bit is widened.
use super::{
    extensions::{Context, Discovery, Proposal, Registry},
    registry, CaseReader, Observation, Run, Step, Tool,
};
use crate::model_chat::{
    err, jobs::Job, Decision, Event, Finish, HistoryMode, Interaction, Outcome, PermissionView,
    Question, Scope, Sink,
};
use hm_runtime::platform::DriverResult;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use uuid::Uuid;

#[derive(Default, Clone, Serialize, Deserialize)]
pub(super) struct Access {
    #[serde(default)]
    discovery: Discovery,
    pending: Option<Request>,
    denied: Vec<String>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Request {
    id: String,
    call: Tool,
    view: PermissionView,
}

pub(super) enum Plan {
    Existing,
    Request,
    Draft(Box<Step>),
}

impl Run {
    pub(in crate::model_chat) fn enable_interactive(
        &mut self,
        original: &Question,
        discovery: Discovery,
    ) {
        self.interactive = Some(Access {
            discovery,
            ..Default::default()
        });
        if !self.allow_case_reads {
            self.input = original.clone();
        }
    }

    pub(super) fn propose(
        &mut self,
        tool: &Tool,
        scope: &Scope,
        mode: HistoryMode,
        cursor: Option<&str>,
        registry: &Registry,
    ) -> DriverResult<Plan> {
        let grants = self.grants();
        let Some(access) = &mut self.interactive else {
            return Ok(Plan::Existing);
        };
        let has_case = scope.case_id != Uuid::nil().to_string();

        if mode == HistoryMode::ProviderSession && cursor.is_none_or(str::is_empty) {
            return Err(err("research_protocol_invalid"));
        }
        if self.calls.contains(tool) {
            return Ok(Plan::Existing);
        }
        let (policy, title, target) = if let Tool::Extension { name, input } = tool {
            if access.denied.contains(name) {
                return Ok(Plan::Existing);
            }
            let Ok((policy, title, proposal)) = registry.propose(&access.discovery, name, input)
            else {
                return Ok(Plan::Existing);
            };
            match proposal {
                Proposal::Draft(step) => return Ok(Plan::Draft(step)),
                Proposal::Read { target } => (policy, title, target),
            }
        } else {
            let Some(def) = registry::requestable(grants, has_case, tool) else {
                return Ok(Plan::Existing);
            };
            if access.denied.iter().any(|k| k == def.grant.label()) {
                return Ok(Plan::Existing);
            }
            let target = match tool {
                Tool::Read { material, offset } => {
                    let Some(item) = material
                        .strip_prefix('M')
                        .and_then(|n| n.parse::<usize>().ok())
                        .and_then(|n| n.checked_sub(1))
                        .and_then(|i| self.materials.get(i))
                    else {
                        return Ok(Plan::Existing);
                    };
                    format!(
                        "本案《{}》从第 {} 个字符起，最多 2400 字",
                        item.name,
                        offset.saturating_add(1)
                    )
                }
                Tool::Materials { query, offset } if query.chars().count() <= 160 => {
                    let search = if query.is_empty() {
                        "全部文件名"
                    } else {
                        query.as_str()
                    };
                    format!("本案文件名 · {search} · 跳过 {offset} 条，最多 20 条")
                }
                Tool::Parties { offset } => format!("本案当事人姓名和立场 · 跳过 {offset} 条"),
                Tool::Tasks { offset } => format!("本案待办 · 跳过 {offset} 条"),
                Tool::Timeline => "本案时间线和办理记录".into(),
                Tool::Overview => "本案名称、类型和案情笔记".into(),
                Tool::CaseRegister { offset } => {
                    format!("整个工作区的在办案件、近期进展和待办 · 跳过 {offset} 条")
                }
                _ => return Ok(Plan::Existing),
            };
            (def.policy, def.title, target)
        };
        access.pending = Some(Request {
            id: Uuid::new_v4().to_string(),
            call: tool.clone(),
            view: PermissionView {
                capability: policy.name.into(),
                version: policy.version,
                operation: title.into(),
                target,
                provider: scope.provider.clone(),
            },
        });
        self.cursor = cursor.map(str::to_owned);
        Ok(Plan::Request)
    }
}

impl Job {
    fn request(&self) -> Option<&Request> {
        self.agent.as_ref()?.interactive.as_ref()?.pending.as_ref()
    }
    pub(super) fn awaiting_permission(&self) -> bool {
        self.request().is_some()
    }

    pub(super) fn permission_prompt(&self) -> DriverResult<Outcome> {
        let req = self.request().ok_or_else(|| err("model_choice_changed"))?;
        Ok(Outcome {
            state: Finish::Waiting,
            cursor: Some(req.id.clone()),
            usage: None,
            answer: String::new(),
            documents: vec![],
            suggestions: vec![],
            interaction: Some(Interaction {
                permission: Some(req.view.clone()),
                id: req.id.clone(),
                prompt: req.view.operation.clone(),
                options: vec!["仅允许这一次".into(), "拒绝".into()],
                multiple: false,
                groups: vec![],
            }),
        })
    }

    pub(super) fn resolve_permission(
        &mut self,
        choice: &Decision,
        reader: Option<&dyn CaseReader>,
        chat: &crate::model_chat::ModelChat,
    ) -> DriverResult<Step> {
        let invalid = || err("model_choice_changed");
        let req = self.request().ok_or_else(invalid)?.clone();
        if self.tool_owner.as_deref().is_none_or(str::is_empty)
            || req.id != choice.id
            || req.id != self.checkpoint
            || self.view.interaction != self.permission_prompt()?.interaction
            || req.view.provider != self.scope.provider
            || !matches!(choice.selected.as_slice(), [0] | [1])
        {
            return Err(invalid());
        }
        let run = self.agent.as_mut().ok_or_else(invalid)?;
        let grants = run.grants();
        let access = run.interactive.as_mut().ok_or_else(invalid)?;
        let (policy, group) = if let Tool::Extension { name, input } = &req.call {
            let (policy, title, proposal) =
                chat.extensions.propose(&access.discovery, name, input)?;
            if title != req.view.operation
                || !matches!(proposal,Proposal::Read{target} if target==req.view.target)
            {
                return Err(invalid());
            }
            (policy, name.as_str())
        } else {
            let definition = registry::requestable(
                grants,
                self.scope.case_id != Uuid::nil().to_string(),
                &req.call,
            )
            .ok_or_else(invalid)?;
            (definition.policy, definition.grant.label())
        };
        if policy.name != req.view.capability || policy.version != req.view.version {
            return Err(invalid());
        }
        let call = serde_json::to_string(&req.call).map_err(|_| invalid())?;

        access.pending.take();
        let accepted = choice.selected[0] == 0;
        let mut observation = if accepted {
            let result = if let Tool::Extension { name, input } = &req.call {
                let ctx = Context {
                    history: chat.history()?,
                    owner: self.tool_owner.as_deref().ok_or_else(invalid)?,
                    case: &self.scope.case_id,
                    available: &access.discovery.available(
                        &self.scope.case_id,
                        if run.wechat_draft {
                            crate::model_chat::WechatIntent::Draft
                        } else {
                            Default::default()
                        },
                    ),
                };
                chat.extensions.read(&access.discovery, name, input, &ctx)
            } else {
                let host = reader.ok_or_else(|| err("agent_case_required"))?;
                host.observe(&self.scope.case_id, &req.call, &run.materials)
            };
            result.unwrap_or_else(|_| {
                Observation::notice("读取未完成", "资料已变化或暂时无法读取。不要推测内容。")
            })
        } else {
            access.denied.push(group.into());
            Observation::notice(
                "已拒绝读取",
                "用户拒绝本次读取。请继续处理已有信息，不再请求同一范围。",
            )
        };
        if let Some(context) = self.contexts.last_mut() {
            context.action = Some(format!(
                "{}@{}:{}",
                policy.name,
                policy.version,
                if accepted { "once" } else { "denied" }
            ));
        }
        observation.step.detail = format!(
            "{} · {} · {}",
            if accepted {
                "仅允许一次"
            } else {
                "已拒绝"
            },
            req.view.operation,
            observation.step.detail
        );
        run.calls.push(req.call);
        self.checkpoint.clear();
        self.view.interaction = None;
        run.accept_observation(call, observation, run.cursor.clone(), &self.view.text)
    }
}

/// Pass through prose deltas; hold JSON/fenced responses until parsed so a
/// partial control packet can never become a chat bubble or a saved answer.
#[derive(Default)]
pub(super) struct Stream(Mutex<Option<bool>>);
impl Stream {
    pub(super) fn emit(&self, event: Event, sink: &Sink<'_>) -> DriverResult<()> {
        if let Event::Delta(chunk) = &event {
            let mut state = self.0.lock().map_err(|_| err("research_interrupted"))?;
            if state.is_none() && chunk.trim().is_empty() {
                return Ok(());
            }
            if !*state.get_or_insert_with(|| !chunk.trim_start().starts_with(['{', '\x60'])) {
                return Ok(());
            }
        }
        sink(event)
    }
}
