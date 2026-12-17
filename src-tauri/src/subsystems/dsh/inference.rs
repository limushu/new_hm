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
}
impl Host {
    async fn inference(&self, mut body: Value) -> Result<reqwest::Response> {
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
            let provider = match r.provider.as_str() {
                "openai" => ModelProvider::Openai,
                "deepseek" => ModelProvider::Deepseek,
                "compatible" => ModelProvider::Compatible,
                _ => return Err(error("research_not_configured")),
            };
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
        if !token.is_empty() {
            request = request.bearer_auth(token);
        }
        request
            .send()
            .await
            .map_err(|_| error("model_connect_failed"))
    }
    pub(super) async fn forward(&self, id: &str, body: Value) -> Result<()> {
        let mut res = self.inference(body).await?;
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
        if !res
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|t| t.starts_with("text/event-stream"))
        {
            return Err(error("research_protocol_invalid"));
        }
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
