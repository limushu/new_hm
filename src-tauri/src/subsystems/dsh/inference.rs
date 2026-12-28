//! Only the native transport can resolve credentials and destinations. Each SDK
//! POST revalidates the route, including model selection and the active account.
use super::{error, Host, Result};
use crate::subsystems::model_chat::ModelCredentials;
use base64::{engine::general_purpose::STANDARD, Engine};
use hm_application::model_chat::providers::profiles::{self, ModelProvider};
use hm_application::model_chat::{providers::plan::openai_image_input, Async};
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};
use tauri::Manager;

/// The plan driver binds each HTTP request to its configured account and endpoint.
/// Neither the SDK nor its settings UI receives the credential.
pub(crate) trait PlanTransport: Send + Sync {
    fn assistant_capabilities(&self, connection: &str, model: &str) -> Result<(Vec<String>, bool)>;
    fn assistant_history_keys(&self, connection: &str, model: &str) -> Result<Vec<String>>;
    fn authorize_request<'a>(
        &'a self,
        connection: &'a str,
        model: &'a str,
    ) -> Async<'a, reqwest::RequestBuilder>;
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Route {
    pub provider: String,
    pub model: String,
    pub connection: String,
    pub window_tokens: Option<u64>,
    pub reasoning_effort: Option<String>,
}
pub(super) fn model_capabilities(
    w: &tauri::WebviewWindow,
    r: &Route,
) -> Result<(Vec<String>, bool)> {
    let (levels, image_input) = if r.provider == "chatgpt" {
        w.state::<Arc<dyn PlanTransport>>()
            .assistant_capabilities(&r.connection, &r.model)?
    } else {
        (
            Vec::new(),
            r.provider == "openai" && openai_image_input(&r.model),
        )
    };
    if r.reasoning_effort
        .as_ref()
        .is_some_and(|level| !levels.contains(level))
    {
        return Err(error("research_model_invalid"));
    }
    Ok((levels, image_input))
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
            .state::<Arc<dyn PlanTransport>>()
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
        let request = if r.provider == "chatgpt" {
            let api = self.window.state::<Arc<dyn PlanTransport>>();
            let request = api.authorize_request(&r.connection, &r.model).await?;
            body["store"] = json!(false);
            if let Some(obj) = body.as_object_mut() {
                obj.remove("previous_response_id");
                obj.remove("conversation");
                obj.remove("background");
            }
            request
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
            let request = c.build().map_err(|_| error("research_offline"))?.post(url);
            if token.is_empty() {
                request
            } else {
                request.bearer_auth(token)
            }
        };
        self.verify()?;
        let mut request = request.header("Accept", "text/event-stream").json(&body);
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
            let msg = failure_text(&mut res).await;
            self.verify()?;
            self.send(json!({
                "type":"headers","id":id,"status":status,"contentType":"application/json",
                "retryAfterMs":retry_after_ms(res.headers()),
            }))?;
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

// The SDK owns retry policy. Pass only its wait signal, never arbitrary
// provider headers. Prefer milliseconds over Retry-After seconds or HTTP date.
fn retry_after_ms(headers: &reqwest::header::HeaderMap) -> Option<u64> {
    let header = |key: &str| {
        let raw = headers.get(key)?.to_str().ok()?;
        (raw.len() <= 64).then(|| raw.trim())
    };
    let millis = |raw: &str, scale: f64| {
        if !raw.bytes().all(|c| c.is_ascii_digit() || c == b'.') {
            return None;
        }
        let value = (raw.parse::<f64>().ok()? * scale).ceil();
        (1.0..=9_007_199_254_740_991.0)
            .contains(&value)
            .then_some(value as u64)
    };
    if let Some(delay) = header("retry-after-ms").and_then(|s| millis(s, 1.0)) {
        return Some(delay);
    }
    let raw = header("retry-after")?;
    if let Some(delay) = millis(raw, 1000.0) {
        return Some(delay);
    }
    let date = chrono::DateTime::parse_from_rfc2822(raw).ok()?;
    let delay = date.timestamp_millis() - chrono::Utc::now().timestamp_millis();
    (delay > 0).then_some(delay as u64)
}

// Never expose the raw provider error message, which can echo user input.
// A terminal quota error is distinct from an ordinary 429 to the SDK.
async fn exhausted(response: &mut reqwest::Response) -> bool {
    const LIMIT: usize = 32 * 1024;
    let mut body = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) if chunk.len() <= LIMIT - body.len() => body.extend_from_slice(&chunk),
            Ok(None) => break,
            _ => return false,
        }
    }
    let Ok(value) = serde_json::from_slice::<Value>(&body) else {
        return false;
    };
    ["code", "type"].iter().any(|&field| {
        matches!(
            value["error"][field].as_str(),
            Some(
                "insufficient_quota"
                    | "insufficient_balance"
                    | "insufficient_credits"
                    | "quota_exceeded"
                    | "quota_exhausted"
                    | "usage_limit_exceeded"
                    | "usage_limit_reached"
                    | "subscription_sharing_usage_limit_exceeded"
                    | "subscription_sharing_workplace_individual_usage_limit_exceeded"
            )
        )
    })
}

async fn failure_text(response: &mut reqwest::Response) -> &'static str {
    match response.status().as_u16() {
        401 | 403 => "模型连接失效，请在设置中重新登录或检查密钥",
        402 | 429 => {
            if tokio::time::timeout(Duration::from_secs(2), exhausted(response))
                .await
                .unwrap_or(false)
            {
                "模型服务额度已用完 (insufficient_quota)"
            } else {
                "服务额度不足或请求过于频繁"
            }
        }
        400 | 404 | 422 => "请核对所选模型是否支持工具调用和流式响应",
        _ => "模型服务没有成功响应",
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
    use super::{failure_text, retry_after_ms, validate_stream};

    #[test]
    fn forwards_only_valid_provider_retry_delays_as_milliseconds() {
        let mut headers = reqwest::header::HeaderMap::new();
        headers.insert("retry-after", "30".parse().unwrap());
        assert_eq!(retry_after_ms(&headers), Some(30000));
        headers.insert("retry-after-ms", "250".parse().unwrap());
        assert_eq!(retry_after_ms(&headers), Some(250));
        headers.insert("retry-after-ms", "250 invalid".parse().unwrap());
        assert_eq!(retry_after_ms(&headers), Some(30000));
        headers.insert(
            "retry-after",
            "Thu, 01 Jan 2099 00:00:00 GMT".parse().unwrap(),
        );
        assert!(retry_after_ms(&headers).is_some_and(|delay| delay > 10000));
        for invalid in ["0", "-5", "1e7", "23 xyz", "Thu, 01 Jan 1970 00:00:00 GMT"] {
            headers.insert("retry-after", invalid.parse().unwrap());
            assert_eq!(retry_after_ms(&headers), None);
        }
    }

    #[test]
    fn distinguishes_exhausted_quota_without_exposing_provider_error_bodies() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap();
        let classify = |body: String| {
            let mut res = tauri::http::Response::builder()
                .status(429)
                .body(body)
                .unwrap()
                .into();
            rt.block_on(failure_text(&mut res))
        };
        for body in [
            r#"{"error":{"code":"subscription_sharing_usage_limit_exceeded","message":"private"}}"#,
            r#"{"error":{"type":"insufficient_quota","message":"private"}}"#,
        ] {
            let msg = classify(body.into());
            assert!(msg.contains("insufficient_quota"));
            assert!(!msg.contains("private"));
        }
        for body in [
            r#"{"error":{"code":"rate_limit_exceeded","message":"private insufficient_quota"}}"#
                .into(),
            "private".into(),
            format!(
                r#"{{"error":{{"type":"insufficient_quota","message":"{}"}}}}"#,
                "x".repeat(32768)
            ),
        ] {
            assert_eq!(classify(body), "服务额度不足或请求过于频繁");
        }
    }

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
