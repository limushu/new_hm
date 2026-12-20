//! Windows assembly of the ChatGPT-plan driver. Tokens stay inside the native credential vault.
use super::{error, ModelCredentials};
use hm_application::model_chat::{providers::responses, *};
use hm_runtime::platform::DriverResult as Result;
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};
use tokio::sync::{watch, Mutex};
mod network;
mod oauth;
const KEY: &str = "model.chatgpt.plan.v1";
#[derive(Default, Serialize, Deserialize)]
struct Profile {
    host_id: Option<String>,
    proxy: Option<String>,
    registration: Option<oauth::Registration>,
    grant: Option<oauth::Grant>,
    #[serde(default)]
    models: Vec<Model>,
    #[serde(default)]
    catalog_metadata_current: bool,
    selected: Option<String>,
}
#[derive(Clone, Deserialize, Serialize)]
pub(crate) struct Model {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reasoning_efforts: Option<Vec<String>>,
    #[serde(
        default,
        alias = "inputModalities",
        skip_serializing_if = "Option::is_none"
    )]
    input_modalities: Option<Vec<String>>,
    slug: String,
    display_name: String,
    #[serde(default, alias = "context_length")]
    context_window: Option<u64>,
}
#[derive(Deserialize)]
struct CatalogItem {
    #[serde(
        default,
        alias = "reasoning_efforts",
        alias = "supported_reasoning_efforts"
    )]
    supported_reasoning_levels: Option<serde_json::Value>,
    #[serde(default, alias = "inputModalities")]
    input_modalities: Option<Vec<String>>,
    slug: String,
    display_name: String,
    #[serde(default, alias = "context_length")]
    context_window: Option<u64>,
    visibility: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Settings {
    account: Option<String>,
    connected: bool,
    proxy: Option<String>,
    detected_proxy: Option<String>,
    catalog_metadata_current: bool,
    models: Vec<Model>,
    selected: Option<String>,
}
// The account catalog takes priority, including an explicitly empty list.
// Legacy catalogs only contain slugs. Keep their fallback exact and limited
// to documented Responses models. Never extrapolate from a family prefix.
const EFFORTS: [&str; 7] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
fn catalog_levels(raw: &serde_json::Value) -> Vec<String> {
    EFFORTS
        .into_iter()
        .filter(|level| {
            raw.as_array().is_some_and(|list| {
                list.iter().any(|entry| {
                    entry
                        .as_str()
                        .or_else(|| entry.get("effort")?.as_str())
                        .or_else(|| entry.get("reasoning_effort")?.as_str())
                        == Some(*level)
                })
            })
        })
        .map(String::from)
        .collect()
}
impl From<CatalogItem> for Model {
    fn from(m: CatalogItem) -> Self {
        Self {
            reasoning_efforts: m.supported_reasoning_levels.as_ref().map(catalog_levels),
            input_modalities: m.input_modalities,
            slug: m.slug,
            display_name: m.display_name,
            context_window: m.context_window,
        }
    }
}

// Only for OpenAI routes with no explicit input modalities. Never infer
// vision from a provider-compatible alias, a prefix or reasoning levels.
pub(crate) fn openai_image_input(model: &str) -> bool {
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
    fn image_input(&self) -> bool {
        self.input_modalities.as_ref().map_or_else(
            || openai_image_input(&self.slug),
            |inputs| inputs.iter().any(|input| input == "image"),
        )
    }

    fn levels(&self) -> Vec<String> {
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
impl Profile {
    fn selected_model(&self) -> Option<&Model> {
        self.models
            .iter()
            .find(|m| Some(&m.slug) == self.selected.as_ref())
    }

    fn efforts(&self) -> Vec<String> {
        self.selected_model()
            .map(Model::levels)
            .filter(|v| v.iter().any(|l| l != "none"))
            .unwrap_or_default()
    }

    fn route(&self) -> Result<Url> {
        match &self.proxy {
            Some(s) => network::proxy_url(s),
            None => network::detected().ok_or_else(|| error("chatgpt_proxy_required")),
        }
    }
    fn connection(&self) -> Option<String> {
        let r = self.registration.as_ref()?;
        let m = self.selected.as_deref()?;
        self.grant.as_ref()?;
        Some(format!(
            "chatgpt-{:x}",
            Sha256::digest(format!("{}\0{}\0{m}", r.client_id, r.subject))
        ))
    }
    fn select_for_request(&mut self, model: Option<&str>) -> Result<()> {
        if let Some(id) = model {
            if !self.models.iter().any(|m| m.slug == id) {
                return Err(error("research_model_invalid"));
            }
            self.selected = Some(id.to_owned());
        }
        Ok(())
    }
    fn window(&self) -> Option<u64> {
        let model = self
            .models
            .iter()
            .find(|m| Some(&m.slug) == self.selected.as_ref())?;
        model.context_window.filter(|n| *n > 0)
    }
    fn settings(&self) -> Settings {
        Settings {
            catalog_metadata_current: self.catalog_metadata_current,
            account: self.registration.as_ref().and_then(|r| r.email.clone()),
            connected: self.grant.is_some(),
            proxy: self.proxy.clone(),
            detected_proxy: network::detected().map(|u| u.origin().ascii_serialization()),
            models: self.models.clone(),
            selected: self.selected.clone(),
        }
    }
}
pub(crate) struct ChatGpt {
    app: AppHandle,
    gate: Mutex<()>,
}
impl ChatGpt {
    pub(crate) fn assistant_capabilities(
        &self,
        connection: &str,
        model: &str,
    ) -> Result<(Vec<String>, bool)> {
        let mut p = self.load()?;
        p.select_for_request(Some(model))?;
        if p.connection().as_deref() != Some(connection) {
            return Err(error("research_endpoint_expired"));
        }
        Ok((
            p.efforts(),
            p.selected_model().is_some_and(Model::image_input),
        ))
    }
    // Model-specific connections still authorize inference. History belongs
    // to the registered account, regardless of which model is selected.
    pub(crate) fn assistant_history_keys(
        &self,
        connection: &str,
        model: &str,
    ) -> Result<Vec<String>> {
        let mut p = self.load()?;
        p.select_for_request(Some(model))?;
        if p.connection().as_deref() != Some(connection) {
            return Err(error("research_endpoint_expired"));
        }
        let r = p
            .registration
            .as_ref()
            .ok_or_else(|| error("model_connection_required"))?;
        let mut keys = vec![format!(
            "chatgpt-account-{:x}",
            Sha256::digest(format!("{}\0{}", r.client_id, r.subject))
        )];
        for item in std::mem::take(&mut p.models) {
            p.selected = Some(item.slug);
            if let Some(old) = p.connection() {
                keys.push(old)
            }
        }
        Ok(keys)
    }
    pub(crate) async fn inference(
        &self,
        connection: &str,
        model: Option<&str>,
    ) -> Result<(Client, String, Option<u64>, String)> {
        let _guard = self.gate.lock().await;
        let mut p = self.load()?;
        let saved_model = p.selected.clone();
        p.select_for_request(model)?;
        if p.connection().as_deref() != Some(connection) {
            return Err(error("research_endpoint_expired"));
        }
        let window = p.window();
        let selected = std::mem::replace(&mut p.selected, saved_model)
            .ok_or_else(|| error("chatgpt_no_models"))?;
        let client = network::client(&p.route()?)?;
        let access = self.fresh(&mut p, &client).await?;
        Ok((client, access, window, selected))
    }
    pub(crate) fn new(app: AppHandle) -> Self {
        Self {
            app,
            gate: Mutex::new(()),
        }
    }
    fn load(&self) -> Result<Profile> {
        self.app
            .state::<ModelCredentials>()
            .0
            .load(KEY)?
            .map(|s| serde_json::from_str(&s).map_err(|_| error("identity_storage_failed")))
            .transpose()
            .map(Option::unwrap_or_default)
    }
    fn save(&self, p: &Profile) -> Result<()> {
        self.app.state::<ModelCredentials>().0.save(
            KEY,
            Some(&serde_json::to_string(p).map_err(|_| error("identity_storage_failed"))?),
        )
    }
    pub(crate) fn settings(&self) -> Result<Settings> {
        Ok(self.load()?.settings())
    }
    async fn authorize(&self, p: &mut Profile, different_account: bool) -> Result<()> {
        let route = p.route()?;
        let client = network::client(&route)?;
        let host = p
            .host_id
            .get_or_insert_with(|| format!("urn:uuid:{}", uuid::Uuid::new_v4()))
            .clone();
        self.save(p)?;
        let directory = self
            .app
            .path()
            .app_local_data_dir()
            .map_err(|_| error("identity_storage_failed"))?;
        let previous = if different_account {
            None
        } else {
            p.registration.as_ref()
        };
        let (registration, grant) =
            oauth::login(&client, &route, directory, &host, previous).await?;
        if different_account {
            p.models.clear();
            p.catalog_metadata_current = false;
            p.selected = None;
        }
        p.registration = Some(registration);
        p.grant = Some(grant);
        self.save(p)?;
        self.catalog(p, &client).await
    }
    pub(crate) async fn configure(
        &self,
        proxy: Option<String>,
        selected: Option<String>,
    ) -> Result<()> {
        let _guard = self.gate.lock().await;
        let mut p = self.load()?;
        p.proxy = proxy
            .as_deref()
            .map(network::proxy_url)
            .transpose()?
            .map(|u| u.origin().ascii_serialization());
        if let Some(slug) = selected {
            if !p.models.iter().any(|m| m.slug == slug) {
                return Err(error("research_model_invalid"));
            }
            p.selected = Some(slug);
        }
        self.save(&p)
    }
    async fn fresh(&self, p: &mut Profile, client: &Client) -> Result<String> {
        let reg = p
            .registration
            .as_ref()
            .ok_or_else(|| error("chatgpt_reauthorize"))?;
        let grant = p
            .grant
            .as_ref()
            .ok_or_else(|| error("chatgpt_reauthorize"))?;
        if grant.expires_at > chrono::Utc::now().timestamp() + 90 {
            return Ok(grant.access.clone());
        }
        let replacement = match oauth::refresh(client, &reg.client_id, grant).await {
            Ok(v) => v,
            Err(e) => {
                if matches!(e.code.as_str(), "chatgpt_reauthorize" | "chatgpt_consent") {
                    p.grant = None;
                    self.save(p)?;
                }
                return Err(e);
            }
        };
        let access = replacement.access.clone();
        p.grant = Some(replacement);
        self.save(p)?;
        Ok(access)
    }
    async fn catalog(&self, p: &mut Profile, client: &Client) -> Result<()> {
        #[derive(Deserialize)]
        struct Catalog {
            models: Vec<CatalogItem>,
        }
        let access = self.fresh(p, client).await?;
        let res = client
            .get("https://api.openai.com/v1/models")
            .bearer_auth(access)
            .send()
            .await
            .map_err(|_| error("chatgpt_proxy_failed"))?;
        let catalog: Catalog = oauth::read_json(responses::success(res).await?).await?;
        let models: Vec<_> = catalog
            .models
            .into_iter()
            .filter(|m| m.visibility == "list" && !m.slug.is_empty())
            .map(Model::from)
            .collect();
        p.selected = p
            .selected
            .take()
            .filter(|s| models.iter().any(|m| &m.slug == s))
            .or_else(|| models.first().map(|m| m.slug.clone()));
        p.models = models;
        p.catalog_metadata_current = true;
        self.save(p)?;
        if p.selected.is_none() {
            return Err(error("chatgpt_no_models"));
        }
        Ok(())
    }
    pub(crate) async fn reload_models(&self) -> Result<Settings> {
        let _guard = self.gate.lock().await;
        let mut p = self.load()?;
        let client = network::client(&p.route()?)?;
        self.catalog(&mut p, &client).await?;
        Ok(p.settings())
    }
}
impl ModelDriver for ChatGpt {
    fn id(&self) -> &'static str {
        "chatgpt"
    }
    fn capabilities(&self) -> Capabilities {
        Capabilities {
            installed: true,
            history: HistoryMode::Messages,
            background_tasks: true,
            text_files: true,
            streaming: true,
            originals: false,
            original_limit_bytes: 0,
            original_extensions: &[],
            collect_reply: false,
            research_expert: None,
        }
    }
    fn access(&self) -> Async<'_, Access> {
        self.access_for(None)
    }
    fn choices<'a>(&'a self, connection: &'a str) -> Async<'a, Vec<ModelChoice>> {
        Box::pin(async move {
            let mut p = self.load()?;
            if p.connection().as_deref() != Some(connection) {
                return Err(error("research_endpoint_expired"));
            }
            let models = std::mem::take(&mut p.models);
            models
                .into_iter()
                .map(|m| {
                    p.selected = Some(m.slug.clone());
                    Ok(ModelChoice {
                        connection: p
                            .connection()
                            .ok_or_else(|| error("model_connection_required"))?,
                        name: if m.display_name.is_empty() {
                            m.slug.clone()
                        } else {
                            m.display_name
                        },
                        id: m.slug,
                    })
                })
                .collect()
        })
    }
    fn access_for<'a>(&'a self, model: Option<&'a str>) -> Async<'a, Access> {
        Box::pin(async move {
            let mut p = self.load()?;
            p.select_for_request(model)?;
            Ok(match p.connection() {
                Some(c) => Access {
                    status: "ready",
                    connection: Some(c),
                    window_tokens: p.window(),
                    reasoning_efforts: p.efforts(),
                    model: p.selected,
                },
                None => Access::state("configure"),
            })
        })
    }
    fn connect(&self) -> Async<'_, ()> {
        Box::pin(async move {
            let _guard = self.gate.try_lock().map_err(|_| error("chatgpt_busy"))?;
            let mut p = self.load()?;
            self.authorize(&mut p, false).await
        })
    }
    fn disconnect(&self) -> Async<'_, ()> {
        Box::pin(async move {
            let _guard = self.gate.lock().await;
            let mut p = self.load()?;
            let revoked = if let (Some(reg), Some(grant)) = (&p.registration, &p.grant) {
                match p.route().and_then(|r| network::client(&r)) {
                    Ok(client) => oauth::revoke(&client, &reg.client_id, grant).await,
                    _ => Err(error("chatgpt_revoke_unconfirmed")),
                }
            } else {
                Ok(())
            };
            p.grant = None;
            p.models.clear();
            p.catalog_metadata_current = false;
            p.selected = None;
            self.save(&p)?;
            revoked
        })
    }
    fn run<'a>(
        &'a self,
        turn: Exchange<'a>,
        cancel: watch::Receiver<bool>,
        sink: &'a Sink<'a>,
    ) -> Async<'a, Outcome> {
        Box::pin(async move {
            let (client, access, window_tokens, model) =
                self.inference(turn.connection, turn.model).await?;
            let body = {
                let app = self.app.state::<crate::AppState>();
                let store = app.0.lock()?;
                responses::request(&store, turn.case_id, turn.input, turn.past, &model)?
            };
            let mut result = responses::send(client, &access, body, cancel, sink).await?;
            if let Some(ref mut usage) = result.usage {
                usage.window_tokens = usage.window_tokens.or(window_tokens);
            }
            Ok(result)
        })
    }
}

#[tauri::command]
pub async fn chatgpt_settings(window: tauri::WebviewWindow) -> Result<Settings> {
    super::local(&window)?;
    window.state::<std::sync::Arc<ChatGpt>>().settings()
}
#[tauri::command]
pub async fn chatgpt_configure(
    window: tauri::WebviewWindow,
    proxy: Option<String>,
    selected: Option<String>,
) -> Result<()> {
    super::local(&window)?;
    window
        .state::<std::sync::Arc<ChatGpt>>()
        .configure(proxy, selected)
        .await
}
#[tauri::command]
pub async fn chatgpt_select_model(
    window: tauri::WebviewWindow,
    connection: String,
    selected: String,
) -> Result<()> {
    super::local(&window)?;
    let driver = window.state::<std::sync::Arc<ChatGpt>>();
    let _guard = driver.gate.lock().await;
    let mut profile = driver.load()?;
    if profile.connection().as_deref() != Some(&connection) {
        return Err(error("research_endpoint_expired"));
    }
    if !profile.models.iter().any(|m| m.slug == selected) {
        return Err(error("research_model_invalid"));
    }
    profile.selected = Some(selected);
    driver.save(&profile)
}
#[tauri::command]
pub async fn chatgpt_models(window: tauri::WebviewWindow) -> Result<Settings> {
    super::local(&window)?;
    window
        .state::<std::sync::Arc<ChatGpt>>()
        .reload_models()
        .await
}
#[tauri::command]
pub async fn chatgpt_usage(window: tauri::WebviewWindow) -> Result<()> {
    super::local(&window)?;
    let plan = window.state::<std::sync::Arc<ChatGpt>>();
    let directory = window
        .path()
        .app_local_data_dir()
        .map_err(|_| error("identity_storage_failed"))?;
    network::browser(
        &Url::parse("https://chatgpt.com/settings/usage").unwrap(),
        &plan.load()?.route()?,
        directory,
    )
}
#[tauri::command]
pub async fn chatgpt_other_account(window: tauri::WebviewWindow) -> Result<()> {
    super::local(&window)?;
    let plan = window.state::<std::sync::Arc<ChatGpt>>();
    let _guard = plan.gate.try_lock().map_err(|_| error("chatgpt_busy"))?;
    let mut p = plan.load()?;
    if p.grant.is_some() {
        return Err(error("chatgpt_sign_out_first"));
    }
    plan.authorize(&mut p, true).await
}

#[cfg(test)]
mod context_catalog_tests {
    use super::*;
    #[test]
    fn chatgpt_image_input_respects_the_catalog_and_exact_legacy_names() {
        for (slug, modalities, expected) in [
            ("gpt-6.3-astra", None, true),
            ("gpt-6.3-astra", Some(vec!["text"]), false),
            ("gpt-6.3-astra", Some(vec![]), false),
            ("gpt-6.3-astra-other", None, false),
            ("future", Some(vec!["text", "image"]), true),
            ("future", None, false),
        ] {
            let mut raw = serde_json::json!({"slug":slug, "display_name":"A", "visibility":"list"});
            if let Some(inputs) = modalities {
                raw["input_modalities"] = serde_json::json!(inputs);
            }
            let model = Model::from(serde_json::from_value::<CatalogItem>(raw).unwrap());
            let saved = serde_json::to_value(&model).unwrap();
            let restored: Model = serde_json::from_value(saved).unwrap();
            assert_eq!(restored.image_input(), expected, "{slug}");
        }
    }

    #[test]
    fn chatgpt_efforts_follow_the_selected_catalog_and_legacy_metadata() {
        let mut p: Profile = serde_json::from_value(serde_json::json!({"models":[
            {"slug":"gpt-6.3-astra","display_name":"A"},
            {"slug":"gpt-6.2-sol","display_name":"B","reasoning_efforts":["low","high"]},
            {"slug":"gpt-6-sol","display_name":"C","reasoning_efforts":[]},
            {"slug":"gpt-6.3-astra-other","display_name":"D"}
        ]}))
        .unwrap();
        for (model, levels) in [
            ("gpt-6.3-astra", &EFFORTS[2..]),
            ("gpt-6.2-sol", &["low", "high"][..]),
            ("gpt-6-sol", &[][..]),
            ("gpt-6.3-astra-other", &[][..]),
        ] {
            p.select_for_request(Some(model)).unwrap();
            assert_eq!(p.efforts(), levels);
        }
        let metadata = serde_json::json!(["max",{"effort":"medium"},{"reasoning_effort":"low"},"max","fiction"]);
        assert_eq!(catalog_levels(&metadata), ["low", "medium", "max"]);
    }
    #[test]
    fn chatgpt_window_is_selected_by_exact_model_and_legacy_profiles_still_open() {
        let mut profile:Profile=serde_json::from_value(serde_json::json!({
            "models":[{"slug":"a","display_name":"A"},{"slug":"b","display_name":"B","context_window":128000}],
            "selected":"a"
        })).unwrap();
        assert_eq!(profile.window(), None);
        profile.selected = Some("b".into());
        assert_eq!(profile.window(), Some(128000));
        let saved = serde_json::to_string(&profile).unwrap();
        assert_eq!(
            serde_json::from_str::<Profile>(&saved).unwrap().window(),
            Some(128000)
        );
    }
}
