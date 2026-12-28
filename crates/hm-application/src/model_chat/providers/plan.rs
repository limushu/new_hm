//! Credential-free plan settings and model catalog. Providers keep authorization,
//! token refresh and browser integration private to the device.
use crate::model_chat::Async;
use hm_runtime::platform::DriverResult;
use serde::{Deserialize, Serialize};

#[derive(Clone, Deserialize, Serialize)]
pub struct Model {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_efforts: Option<Vec<String>>,
    #[serde(
        default,
        alias = "inputModalities",
        skip_serializing_if = "Option::is_none"
    )]
    pub input_modalities: Option<Vec<String>>,
    pub slug: String,
    pub display_name: String,
    #[serde(default, alias = "context_length")]
    pub context_window: Option<u64>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub account: Option<String>,
    pub connected: bool,
    pub proxy: Option<String>,
    pub detected_proxy: Option<String>,
    pub catalog_metadata_current: bool,
    pub models: Vec<Model>,
    pub selected: Option<String>,
}
// The account catalog takes priority, including an explicitly empty list.
// Legacy catalogs only contain slugs. Keep their fallback exact and limited
// to documented Responses models. Never extrapolate from a family prefix.
pub const EFFORTS: [&str; 7] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
// Only for OpenAI routes with no explicit input modalities. Never infer
// vision from a provider-compatible alias, a prefix or reasoning levels.
pub fn openai_image_input(model: &str) -> bool {
    matches!(
        model,
        "gpt-6.3-astra"
            | "gpt-6.2-sol"
            | "gpt-6.2-astra"
            | "gpt-6.1-sol"
            | "gpt-6-astra"
            | "gpt-6-sol"
            | "gpt-5.5"
            | "gpt-5.4"
            | "gpt-5.4-mini"
            | "gpt-5.3-codex"
    )
}

impl Model {
    pub fn image_input(&self) -> bool {
        self.input_modalities.as_ref().map_or_else(
            || openai_image_input(&self.slug),
            |inputs| inputs.iter().any(|input| input == "image"),
        )
    }

    pub fn levels(&self) -> Vec<String> {
        if let Some(levels) = &self.reasoning_efforts {
            return levels
                .iter()
                .filter(|level| EFFORTS.contains(&level.as_str()))
                .cloned()
                .collect();
        }
        let levels: &[&str] = match self.slug.as_str() {
            "gpt-6.3-astra" | "gpt-6.2-sol" | "gpt-6.2-astra" | "gpt-6.1-sol" | "gpt-6-astra" => {
                &EFFORTS[2..]
            }
            "gpt-6-sol" => &["none", "low", "medium", "high", "xhigh", "max"],
            "gpt-5.5" | "gpt-5.4" | "gpt-5.4-mini" => &["none", "low", "medium", "high", "xhigh"],
            "gpt-5.3-codex" => &EFFORTS[2..6],
            _ => &[],
        };
        levels.iter().copied().map(String::from).collect()
    }
}

pub trait PlanAccount: Send + Sync {
    fn settings(&self) -> DriverResult<Settings>;
    fn configure(&self, proxy: Option<String>, selected: Option<String>) -> Async<'_, ()>;
    fn select_model(&self, connection: String, selected: String) -> Async<'_, ()>;
    fn reload_models(&self) -> Async<'_, Settings>;
    fn show_usage(&self) -> DriverResult<()>;
    fn other_account(&self) -> Async<'_, ()>;
}
