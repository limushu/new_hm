//! Only the native transport can resolve credentials and destinations. Each SDK
//! POST revalidates the route, including model selection and the active account.
use super::{error, Host, Result};
use crate::subsystems::model_chat::{chatgpt::ChatGpt, ModelCredentials};
use base64::{engine::general_purpose::STANDARD, Engine};
use hm_application::model_chat::providers::profiles::{self, ModelProvider};
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};
use tauri::Manager;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Route {
    pub provider: String,
    pub model: String,
    pub connection: String,
    pub window_tokens: Option<u64>,
    pub reasoning_effort: Option<String>,
}
pub(super) fn reasoning_choices(w: &tauri::WebviewWindow, r: &Route) -> Result<Vec<String>> {
    let levels = if r.provider == "chatgpt" {
        w.state::<Arc<ChatGpt>>()
            .assistant_efforts(&r.connection, &r.model)?
    } else {
        Vec::new()
    };
    if r.reasoning_effort
        .as_ref()
        .is_some_and(|level| !levels.contains(level))
    {
        return Err(error("research_model_invalid"));
    }
    Ok(levels)
}
fn provider(id: &str) -> Result<ModelProvider> {
    match id {
        "openai" => Ok(ModelProvider::Openai),
        "compatible" => Ok(ModelProvider::Compatible),
        "deepseek" => Ok(ModelProvider::Deepseek),
        _ => Err(error("research_not_configured")),
    }
}
pub(super) fn history_keys(w: &tauri::WebviewWindow, r: &Route) -> Result<Vec<String>> {
    use sha2::{Digest, Sha256};
    if r.provider == "chatgpt" {
        return w
            .state::<Arc<ChatGpt>>()
            .assistant_history_keys(&r.connection, &r.model);
    }
    let store = w.state::<ModelCredentials>();
    let _guard = store.1.lock().map_err(|_| error("research_unavailable"))?;
    let (profile, token, _) = profiles::for_inference(
        store.0.as_ref(),
        provider(&r.provider)?,
        &r.model,
        &r.connection,
    )?;
    let fingerprint = serde_json::to_vec(&(&r.provider, profile.endpoint, token))
        .map_err(|_| error("research_model_invalid"))?;
    Ok(vec![
        format!("api-account-{:x}", Sha256::digest(fingerprint)),
        r.connection.clone(),
    ])
}

impl Host {
    async fn inference(&self, mut body: Value, affinity: Value) -> Result<reqwest::Response> {
        self.verify()?;
        let r = &self.route;
        if body["model"] != r.model || body["stream"] != true {
            return Err(error("research_model_invalid"));
        }
        let (client, token, url) = if r.provider == "chatgpt" {
            let api = self.window.state::<Arc<ChatGpt>>();
            let (client, token, _, _) = api.inference(&r.connection, Some(&r.model)).await?;
            body["store"] = json!(false);
            if let Some(obj) = body.as_object_mut() {
                obj.remove("previous_response_id");
                obj.remove("conversation");
                obj.remove("background");
            }
            (
                client,
                token,
                Url::parse("https://api.openai.com/v1/responses").unwrap(),
            )
        } else {
            let provider = provider(&r.provider)?;
            let (p, token, direct) = {
                let store = self.window.state::<ModelCredentials>();
                let _guard = store.1.lock().map_err(|_| error("research_unavailable"))?;
                profiles::for_inference(store.0.as_ref(), provider, &r.model, &r.connection)?
            };
            let mut c = Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .retry(reqwest::retry::never())
                .connect_timeout(Duration::from_secs(15))
                .timeout(Duration::from_secs(300));
            if direct {
                c = c.no_proxy()
            }
            let url = Url::parse(&p.endpoint)
                .and_then(|u| u.join("chat/completions"))
                .map_err(|_| error("research_model_endpoint_invalid"))?;
            (
                c.build().map_err(|_| error("research_offline"))?,
                token,
                url,
            )
        };
        self.verify()?;
        let mut request = client
            .post(url)
            .header("Accept", "text/event-stream")
            .json(&body);
        // Preserve only the SDK's own Responses session identifiers.
        // The loopback Authorization, cookies and host never leave this machine.
        if r.provider == "chatgpt" {
            for key in ["session-id", "x-client-request-id"] {
                if let Some(raw) = affinity[key]
                    .as_str()
                    .filter(|v| !v.is_empty() && v.len() <= 512)
                {
                    if let Ok(value) = reqwest::header::HeaderValue::from_str(raw) {
                        request = request.header(key, value);
                    }
                }
            }
        }
        if !token.is_empty() {
            request = request.bearer_auth(token);
        }
        request
            .send()
            .await
            .map_err(|_| error("model_connect_failed"))
    }
    pub(super) async fn forward(&self, id: &str, body: Value, affinity: Value) -> Result<()> {
        let mut res = self.inference(body, affinity).await?;
        self.verify()?;
        let status = res.status().as_u16();
        if !res.status().is_success() {
            let msg = match status {
                401 | 403 => "模型连接失效，请在设置中重新登录或检查密钥",
                402 | 429 => "服务额度不足或请求过于频繁",
                400 | 404 | 422 => "请核对所选模型是否支持工具调用和流式响应",
                _ => "模型服务没有成功响应",
            };
            self.send(
                json!({"type":"headers","id":id,"status":status,"contentType":"application/json"}),
            )?;
            return self
                .send(json!({"type":"end","id":id,"error":format!("HTTP {status} · {msg}")}));
        }
        validate_stream(&self.route.provider, &res)?;
        self.send(
            json!({"type":"headers","id":id,"status":status,"contentType":"text/event-stream"}),
        )?;
        while let Some(chunk) = res
            .chunk()
            .await
            .map_err(|_| error("research_interrupted"))?
        {
            self.send(json!({"type":"chunk","id":id,"data":STANDARD.encode(chunk)}))?;
        }
        self.send(json!({"type":"end","id":id}))
    }
}

fn validate_stream(provider: &str, response: &reqwest::Response) -> Result<()> {
    if provider == "chatgpt" {
        return hm_application::model_chat::providers::responses::validate_stream_type(response);
    }
    let mime = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|s| s.split(';').next());
    if mime.is_some_and(|s| s.trim().eq_ignore_ascii_case("text/event-stream")) {
        Ok(())
    } else {
        Err(error("research_protocol_invalid"))
    }
}

#[cfg(test)]
mod tests {
    use super::validate_stream;

    fn reply(mime: Option<&str>) -> reqwest::Response {
        let mut response = tauri::http::Response::builder().status(200);
        if let Some(value) = mime {
            response = response.header("content-type", value);
        }
        response
            .body("data: {\"type\":\"response.completed\",\"response\":{}}\n\n")
            .unwrap()
            .into()
    }

    #[test]
    fn plan_stream_accepts_missing_media_type_only_on_the_responses_route() {
        for mime in [None, Some("application/octet-stream")] {
            let response = reply(mime);
            validate_stream("chatgpt", &response).unwrap();
            for provider in ["openai", "deepseek", "compatible"] {
                assert_eq!(
                    validate_stream(provider, &response).unwrap_err().code,
                    "research_protocol_invalid"
                );
            }
        }
        for provider in ["chatgpt", "openai", "deepseek", "compatible"] {
            validate_stream(provider, &reply(Some("text/event-stream; charset=utf-8"))).unwrap();
            for bad in ["text/html", "application/json"] {
                assert_eq!(
                    validate_stream(provider, &reply(Some(bad)))
                        .unwrap_err()
                        .code,
                    "research_protocol_invalid"
                );
            }
        }
    }
}
