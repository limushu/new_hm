//! Capability contributions for interactive turns. Contracts are installed
//! once at composition, not by the model or by a downloaded skill.
use super::{Observation, Step};
use crate::model_chat::{
    actions::{Effect, Policy},
    err,
    history::HistoryStore,
};
use hm_runtime::platform::DriverResult;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::BTreeMap, sync::Arc};

pub(in crate::model_chat) struct Context<'a> {
    pub history: &'a HistoryStore,
    pub owner: &'a str,
    pub case: &'a str,
    pub available: &'a [&'a str],
    /// Bounded local routing signal for offers. Never copied into a model catalog.
    pub query: &'a str,
    pub session: Option<&'a str>,
}

/// Public instructions and the private version map are pinned separately.
/// A proposal can consult the latter, never open a resource or invoke a driver.
#[derive(Default, Clone, Serialize, Deserialize)]
pub(in crate::model_chat) struct Offer {
    pub guidance: String,
    pub private: Value,
    pub version: u16,
}
#[derive(Default, Clone, Serialize, Deserialize)]
pub(in crate::model_chat) struct Discovery(BTreeMap<String, Offer>);
impl Discovery {
    pub(in crate::model_chat) fn disable(&mut self, disabled: &[String]) {
        self.0.retain(|id, _| !disabled.contains(id));
    }
    pub(in crate::model_chat) fn available(
        &self,
        case: &str,
        wechat: crate::model_chat::WechatIntent,
    ) -> Vec<&str> {
        let builtins =
            super::catalog_for(false, false, wechat, case != uuid::Uuid::nil().to_string());
        let mut ids: Vec<&str> = self.0.keys().map(String::as_str).collect();
        for id in builtins.iter().filter_map(super::ToolInfo::discoverable_id) {
            ids.push(id);
        }
        ids
    }
    pub(in crate::model_chat) fn offered(&self, id: &str) -> bool {
        self.0.contains_key(id)
    }
    /// Only trusted local reads can issue handles. A provider cannot submit a
    /// raw object id. Private values stay within this run, including on resume.
    pub(in crate::model_chat) fn retain_handles(
        &mut self,
        handles: Vec<Handle>,
    ) -> DriverResult<()> {
        for handle in handles {
            let Some(offer) = self.0.get_mut(handle.capability) else {
                continue;
            };
            let saved = offer
                .private
                .as_object_mut()
                .ok_or_else(|| err("model_choice_changed"))?;
            if saved.contains_key(&handle.key) {
                return Err(err("model_choice_changed"));
            }
            saved.insert(handle.key, handle.value);
        }
        Ok(())
    }
    pub(super) fn requires_preparation(&self, name: &str) -> bool {
        self.0
            .values()
            .any(|v| v.private["location"].is_string() && v.private["prepares"] == name)
    }
    pub(super) fn scoped_preview(&self, name: &str) -> bool {
        self.selected_reads(name)
            && self
                .0
                .get(name)
                .is_some_and(|o| o.private["location"].is_string())
    }
    pub(super) fn can_prepare(&self, name: &str) -> bool {
        self.0.get(name).is_some_and(|o| {
            o.private["localPreparation"] == true && o.private["location"].is_string()
        })
    }
    pub(super) fn selected_reads(&self, name: &str) -> bool {
        self.0
            .get(name)
            .is_some_and(|o| o.private["selectedReads"] == true)
    }
    pub(super) fn retain_candidates(
        &mut self,
        name: &str,
        approved: &[&Candidate],
    ) -> DriverResult<()> {
        let entry = self
            .0
            .get_mut(name)
            .ok_or_else(|| err("model_choice_changed"))?;
        let saved = entry
            .private
            .as_object_mut()
            .ok_or_else(|| err("model_choice_changed"))?;
        for row in approved {
            if let Some(reference) = row.locator.get("reference").and_then(Value::as_str) {
                saved
                    .entry(reference)
                    .or_insert_with(|| row.locator.clone());
            }
        }
        Ok(())
    }
    pub(in crate::model_chat) fn guidance(&self) -> String {
        self.guidance_excluding(&[])
    }
    pub(super) fn guidance_excluding(&self, excluded: &[String]) -> String {
        self.0
            .iter()
            .filter(|(name, _)| !excluded.contains(name))
            .map(|(_, x)| format!("{}\n", x.guidance))
            .collect()
    }
}
pub struct Handle {
    pub(in crate::model_chat) capability: &'static str,
    pub(in crate::model_chat) key: String,
    pub(in crate::model_chat) value: Value,
}

/// Nothing returned by an inspection reaches a model until separately selected.
/// The host displays text verbatim. A locator exists only in the private job.
#[derive(Clone, Serialize, Deserialize)]
pub(in crate::model_chat) struct Candidate {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub history: Option<super::super::history_search::Excerpt>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evidence: Option<super::Source>,
    pub text: String,
    pub locator: Value,
}
#[derive(Clone, Serialize, Deserialize)]
pub(in crate::model_chat) struct Inspection {
    /// Picker location for local display. Never include in a provider observation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_scope: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disclosure: Option<super::super::Disclosure>,
    pub summary: String,
    pub rows: Vec<Candidate>,
}

pub(in crate::model_chat) enum Proposal {
    Inspect {
        target: String,
        purpose: String,
    },
    /// Produce a local intermediate without returning its private contents.
    Prepare {
        target: String,
        purpose: String,
        step: Box<Step>,
    },
    Read {
        target: String,
    },
    Draft(Box<Step>),
    Compare(super::evidence::Request),
    Page(super::retained::Request),
    Ask(super::clarification::QuestionSpec),
    Progress(super::progress::WorkPlan),
}
/// Bound by the job, never by the model. Only available after inspection approval.
#[derive(Clone)]
pub(in crate::model_chat) struct InspectionScope {
    pub history: HistoryStore,
    pub owner: String,
    pub case: String,
}
pub(in crate::model_chat) trait LocalTask: Send {
    fn execute(
        self: Box<Self>,
        scope: &InspectionScope,
        stop: Arc<std::sync::atomic::AtomicBool>,
        step: &mut Step,
        progress: &dyn Fn(&str),
    ) -> DriverResult<LocalReport>;
}

/// Only this bounded summary can return to the model. Candidate handles,
/// paths, source data and UI actions stay on the local step.
pub(in crate::model_chat) enum LocalReport {
    Ready {
        summary: String,
        follow_up: Option<&'static str>,
    },
    Blocked(&'static str),
}

pub(in crate::model_chat) trait Capability: Send + Sync {
    fn policy(&self) -> Policy;
    fn title(&self) -> &'static str;
    fn offer(&self, ctx: &Context<'_>) -> DriverResult<Option<Offer>>;
    /// Tools processing inline text may omit their arguments from the next
    /// assistant message. Keep the exact local request for replay checks.
    fn repeat_arguments(&self) -> bool {
        true
    }
    fn public_search(&self) -> bool {
        false
    }
    fn propose(&self, input: &Value, offer: &Offer) -> DriverResult<Proposal>;
    /// A private target from the human message or a host-owned picker.
    fn local_task(&self, _offer: &Offer) -> Option<Box<dyn LocalTask>> {
        None
    }
    fn inspect(
        &self,
        _scope: &InspectionScope,
        _input: &Value,
        _offer: &Offer,
    ) -> DriverResult<Inspection> {
        Err(err("permission_denied"))
    }
    /// A renderer may ask to view an existing local preview row. The model
    /// has no operation for this path and never receives the bytes.
    fn local_image(&self, _row: &Candidate) -> DriverResult<Vec<u8>> {
        Err(err("permission_denied"))
    }
    // The same pinned capability can validate a delayed disclosure and issue
    // private, turn-scoped references for subsequent tools.
    fn disclose(
        &self,
        _scope: &InspectionScope,
        _selected: &[&Candidate],
    ) -> DriverResult<Vec<Handle>> {
        Ok(vec![])
    }
    fn read(
        &self,
        _ctx: &Context<'_>,
        _input: &Value,
        _offer: &Offer,
    ) -> DriverResult<Observation> {
        Err(err("permission_denied"))
    }
}

#[derive(Default)]
pub(in crate::model_chat) struct Registry(BTreeMap<&'static str, Arc<dyn Capability>>);
impl Registry {
    pub(super) fn history_call(&self, tool: &super::Tool) -> DriverResult<String> {
        if let super::Tool::Extension { name, .. } = tool {
            if let Some(cap) = self.0.get(name.as_str()) {
                if !cap.repeat_arguments() {
                    return Ok(format!("{}，输入已省略。", cap.title()));
                }
            }
        }
        serde_json::to_string(tool).map_err(|_| err("research_protocol_invalid"))
    }
    pub(in crate::model_chat) fn adjustable(&self) -> Vec<&'static str> {
        self.0
            .iter()
            .filter(|(_, cap)| {
                !matches!(
                    cap.policy().effect,
                    super::super::actions::Effect::Ask | super::super::actions::Effect::Progress
                )
            })
            .map(|(&id, _)| id)
            .collect()
    }
    pub(in crate::model_chat) fn install(&mut self, capability: impl Capability + 'static) {
        let p = capability.policy();
        assert!(p.model_callable() && !p.name.is_empty() && !self.0.contains_key(p.name));
        self.0.insert(p.name, Arc::new(capability));
    }
    pub(in crate::model_chat) fn discover(
        &self,
        history: &HistoryStore,
        owner: &str,
        case: &str,
        question: &str,
    ) -> DriverResult<Discovery> {
        self.discover_for(history, owner, case, question, None, false)
    }
    pub(in crate::model_chat) fn discover_for(
        &self,
        history: &HistoryStore,
        owner: &str,
        case: &str,
        question: &str,
        session: Option<&str>,
        plan_only: bool,
    ) -> DriverResult<Discovery> {
        // Never infer a directory from an incomplete path.
        let query = if question.chars().count() <= 4096 {
            question.trim()
        } else {
            ""
        };
        let ctx = Context {
            history,
            owner,
            case,
            available: &[],
            query,
            session,
        };
        let mut result = Discovery::default();
        for (name, capability) in &self.0 {
            if plan_only && capability.policy().effect != Effect::Progress {
                continue;
            }
            if let Some(mut offer) = capability.offer(&ctx)? {
                offer.version = capability.policy().version;
                result.0.insert(name.to_string(), offer);
            }
        }
        Ok(result)
    }
    pub(super) fn local_task(
        &self,
        discovery: &Discovery,
        name: &str,
    ) -> Option<Box<dyn LocalTask>> {
        let (cap, offer) = self.resolve(discovery, name).ok()?;
        cap.local_task(offer)
    }
    pub(in crate::model_chat) fn catalog(&self, discovery: &Discovery) -> Vec<super::ToolInfo> {
        self.0
            .iter()
            .map(|(name, cap)| {
                super::ToolInfo::extension(
                    cap.policy(),
                    cap.title(),
                    discovery.offered(name),
                    cap.public_search(),
                )
            })
            .collect()
    }
    fn resolve<'a>(
        &'a self,
        discovery: &'a Discovery,
        name: &str,
    ) -> DriverResult<(&'a dyn Capability, &'a Offer)> {
        let invalid = || err("model_choice_changed");
        let cap = self.0.get(name).ok_or_else(invalid)?;
        let offer = discovery
            .0
            .get(name)
            .filter(|o| o.version == cap.policy().version)
            .ok_or_else(invalid)?;
        Ok((cap.as_ref(), offer))
    }
    pub(super) fn local_image(&self, name: &str, row: &Candidate) -> DriverResult<Vec<u8>> {
        let cap = self
            .0
            .get(name)
            .filter(|c| c.policy().effect == Effect::Read)
            .ok_or_else(|| err("permission_denied"))?;
        cap.local_image(row)
    }
    pub(super) fn propose(
        &self,
        discovery: &Discovery,
        name: &str,
        input: &Value,
    ) -> DriverResult<(Policy, &'static str, Proposal)> {
        let (cap, offer) = self.resolve(discovery, name)?;
        let plan = cap.propose(input, offer)?;
        let policy = cap.policy();
        if !matches!(
            (policy.effect, &plan),
            (Effect::Propose, Proposal::Draft(_) | Proposal::Compare(_))
                | (Effect::Read, Proposal::Prepare { .. } | Proposal::Page(_))
                | (Effect::Ask, Proposal::Ask(_))
                | (Effect::Progress, Proposal::Progress(_))
                | (
                    Effect::Read,
                    Proposal::Read { .. } | Proposal::Inspect { .. }
                )
        ) {
            return Err(err("permission_denied"));
        }
        Ok((policy, cap.title(), plan))
    }
    pub(super) fn disclose(
        &self,
        scope: &InspectionScope,
        discovery: &Discovery,
        name: &str,
        rows: &[&Candidate],
    ) -> DriverResult<Vec<Handle>> {
        let (cap, _) = self.resolve(discovery, name)?;
        if cap.policy().effect != Effect::Read {
            return Err(err("permission_denied"));
        }
        cap.disclose(scope, rows)
    }
    pub(super) async fn inspect(
        &self,
        scope: InspectionScope,
        discovery: &Discovery,
        name: &str,
        input: &Value,
    ) -> DriverResult<Inspection> {
        let (cap, offer) = self.resolve(discovery, name)?;
        if cap.policy().effect != Effect::Read {
            return Err(err("permission_denied"));
        }
        let cap = self
            .0
            .get(name)
            .cloned()
            .ok_or_else(|| err("model_choice_changed"))?;
        let offer = offer.clone();
        let input = input.clone();
        let result = tokio::task::spawn_blocking(move || cap.inspect(&scope, &input, &offer))
            .await
            .map_err(|_| err("research_interrupted"))??;
        let local_names = result.disclosure == Some(super::super::Disclosure::Names)
            && discovery.selected_reads(name);
        let (max_rows, max_bytes) = if local_names {
            (
                super::super::sources::LOCAL_ROWS,
                super::super::sources::LOCAL_BYTES,
            )
        } else {
            (40, 16_384)
        };
        if result.rows.len() > max_rows
            || result.summary.len() > 1024
            || result
                .rows
                .iter()
                .any(|row| row.text.trim().is_empty() || row.text.len() > 10_000)
            || result.rows.iter().map(|r| r.text.len()).sum::<usize>() > max_bytes
        {
            return Err(err("research_protocol_invalid"));
        }
        Ok(result)
    }
    pub(super) fn read(
        &self,
        discovery: &Discovery,
        name: &str,
        input: &Value,
        ctx: &Context<'_>,
    ) -> DriverResult<Observation> {
        let (cap, offer) = self.resolve(discovery, name)?;
        if cap.policy().effect != Effect::Read {
            return Err(err("permission_denied"));
        }
        cap.read(ctx, input, offer)
    }
}
