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
    pub(in crate::model_chat) fn guidance(&self) -> String {
        self.0
            .values()
            .map(|x| format!("{}\n", x.guidance))
            .collect()
    }
}
pub(in crate::model_chat) enum Proposal {
    Read { target: String },
    Draft(Box<Step>),
}
pub(in crate::model_chat) trait Capability: Send + Sync {
    fn policy(&self) -> Policy;
    fn title(&self) -> &'static str;
    fn offer(&self, ctx: &Context<'_>) -> DriverResult<Option<Offer>>;
    fn propose(&self, input: &Value, offer: &Offer) -> DriverResult<Proposal>;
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
    ) -> DriverResult<Discovery> {
        let ctx = Context {
            history,
            owner,
            case,
            available: &[],
        };
        let mut result = Discovery::default();
        for (name, capability) in &self.0 {
            if let Some(mut offer) = capability.offer(&ctx)? {
                offer.version = capability.policy().version;
                result.0.insert(name.to_string(), offer);
            }
        }
        Ok(result)
    }
    pub(in crate::model_chat) fn catalog(&self, discovery: &Discovery) -> Vec<super::ToolInfo> {
        self.0
            .iter()
            .map(|(name, cap)| {
                super::ToolInfo::extension(cap.policy(), cap.title(), discovery.offered(name))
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
            (Effect::Propose, Proposal::Draft(_)) | (Effect::Read, Proposal::Read { .. })
        ) {
            return Err(err("permission_denied"));
        }
        Ok((policy, cap.title(), plan))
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
