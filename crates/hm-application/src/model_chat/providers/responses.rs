//! Stateless Responses API for a user-authorized ChatGPT plan. Case context comes from the coordinator.
use super::{completions, error, profiles::BRIEF, DriverResult, LIMIT};
use crate::model_chat::{context::ModelUsage, Event, Finish, Outcome, Past, Question, Sink};
use reqwest::{Client, Response};
use serde_json::{json, Value};
use tokio::sync::watch;

pub fn request(
    store: &hm_core::Store,
    case: &str,
    question: &Question,
    history: &[Past],
    model: &str,
) -> DriverResult<Value> {
    let mut input = completions::messages_for_case(store, case, question, history, false)?;
    for message in &mut input {
        message["type"] = json!("message");
    }
    Ok(json!({"model":model,"instructions":BRIEF,"input":input,"store":false,"stream":true}))
}
fn remote(status: u16, code: Option<&str>) -> hm_runtime::platform::DriverError {
    error(match code {
        Some(
            "subscription_sharing_usage_limit_exceeded"
            | "subscription_sharing_usage_unavailable"
            | "insufficient_quota"
            | "rate_limit_exceeded",
        ) => "chatgpt_limit",
        Some("subscription_sharing_unsupported_capability") => "research_model_invalid",
        Some("subscription_sharing_not_allowed" | "unsupported_country_region_territory") => {
            "chatgpt_access_denied"
        }
        _ => match status {
            401 => "chatgpt_reauthorize",
            403 => "chatgpt_access_denied",
            402 | 429 => "chatgpt_limit",
            400 | 404 => "research_model_invalid",
            _ => "research_remote_error",
        },
    })
}
pub async fn success(mut res: Response) -> DriverResult<Response> {
    let status = res.status();
    if status.is_success() {
        return Ok(res);
    }
    let mut body = Vec::new();
    while let Ok(Some(chunk)) = res.chunk().await {
        if body.len() + chunk.len() > 32 * 1024 {
            break;
        }
        body.extend_from_slice(&chunk);
    }
    let details = serde_json::from_slice::<Value>(&body).unwrap_or(Value::Null);
    Err(remote(status.as_u16(), details["error"]["code"].as_str()))
}
#[derive(Default)]
struct Events {
    pending: Vec<u8>,
    data: Vec<String>,
    answer: String,
    finish: Option<Finish>,
    usage: Option<ModelUsage>,
}
impl Events {
    fn event(&mut self, emit: &Sink<'_>) -> DriverResult<()> {
        if self.data.is_empty() {
            return Ok(());
        }
        let data = std::mem::take(&mut self.data).join("\n");
        let v: Value =
            serde_json::from_str(&data).map_err(|_| error("research_protocol_invalid"))?;
        match v["type"].as_str() {
            Some("response.output_text.delta" | "response.refusal.delta") => {
                let delta = v["delta"]
                    .as_str()
                    .ok_or_else(|| error("research_protocol_invalid"))?;
                self.answer.push_str(delta);
                emit(Event::Delta(delta.into()))?;
            }
            Some("response.completed" | "response.incomplete") => {
                let response = &v["response"];
                self.finish = Some(if v["type"] == "response.completed" {
                    Finish::Complete
                } else if response["incomplete_details"]["reason"] == "max_output_tokens" {
                    Finish::Length
                } else {
                    return Err(error("research_interrupted"));
                });
                if self.answer.is_empty() {
                    for part in response["output"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter(|o| o["type"] == "message")
                        .flat_map(|o| o["content"].as_array().into_iter().flatten())
                    {
                        let text = match part["type"].as_str() {
                            Some("output_text") => part["text"].as_str(),
                            Some("refusal") => part["refusal"].as_str(),
                            _ => None,
                        };
                        if let Some(t) = text {
                            self.answer.push_str(t);
                            emit(Event::Delta(t.into()))?;
                        }
                    }
                }
                let usage = &response["usage"];
                self.usage = usage["input_tokens"]
                    .as_u64()
                    .map(|input_tokens| ModelUsage {
                        input_tokens,
                        output_tokens: usage["output_tokens"].as_u64(),
                        total_tokens: usage["total_tokens"].as_u64(),
                        window_tokens: None,
                    });
                if self.answer.trim().is_empty() {
                    return Err(error("research_no_text"));
                }
            }
            Some("response.failed" | "error") => {
                return Err(remote(
                    502,
                    v["response"]["error"]["code"]
                        .as_str()
                        .or(v["error"]["code"].as_str())
                        .or(v["code"].as_str()),
                ))
            }
            _ => {}
        }
        Ok(())
    }
    fn feed(&mut self, chunk: &[u8], sink: &Sink<'_>) -> DriverResult<()> {
        self.pending.extend_from_slice(chunk);
        let mut consumed = 0;
        while let Some(n) = self.pending[consumed..].iter().position(|&c| c == b'\n') {
            let line = &self.pending[consumed..consumed + n];
            let line = line.strip_suffix(b"\r").unwrap_or(line);
            if line.is_empty() {
                self.event(sink)?;
            } else if let Some(bytes) = line.strip_prefix(b"data:") {
                self.data.push(
                    std::str::from_utf8(bytes.strip_prefix(b" ").unwrap_or(bytes))
                        .map_err(|_| error("research_protocol_invalid"))?
                        .to_owned(),
                );
            }
            consumed += n + 1;
            if self.finish.is_some() {
                break;
            }
        }
        self.pending.drain(..consumed);
        Ok(())
    }
    async fn read(&mut self, mut response: Response, sink: &Sink<'_>) -> DriverResult<Finish> {
        if !response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|t| t.to_str().ok())
            .is_some_and(|t| {
                t.split(';')
                    .next()
                    .unwrap_or("")
                    .trim()
                    .eq_ignore_ascii_case("text/event-stream")
            })
        {
            return Err(error("research_protocol_invalid"));
        }
        let mut size = 0;
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| error("research_interrupted"))?
        {
            size += chunk.len() as u64;
            if size > LIMIT {
                return Err(error("research_protocol_invalid"));
            }
            self.feed(&chunk, sink)?;
            if let Some(finish) = self.finish {
                return Ok(finish);
            }
        }
        Err(error("research_interrupted"))
    }
}
pub async fn send(
    client: Client,
    token: &str,
    body: Value,
    mut cancel: watch::Receiver<bool>,
    sink: &Sink<'_>,
) -> DriverResult<Outcome> {
    let mut events = Events::default();
    let state = if *cancel.borrow() {
        Finish::Stopped
    } else {
        tokio::select! { biased;
            _=cancel.changed()=>Finish::Stopped,
            response=async{
                let res=client.post("https://api.openai.com/v1/responses").bearer_auth(token).json(&body)
                    .send().await.map_err(|_|error("chatgpt_proxy_failed"))?;
                events.read(success(res).await?,sink).await
            }=>response?,
        }
    };
    Ok(Outcome {
        state,
        answer: events.answer,
        usage: events.usage,
        cursor: None,
        documents: vec![],
        interaction: None,
        suggestions: vec![],
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn chinese_deltas_need_terminal_receipt_and_capture_model_usage() {
        let sink = |_: Event| Ok(());
        let mut events = Events::default();
        let bytes =
            "data: {\"type\":\"response.output_text.delta\",\"delta\":\"你好\"}\r\n\r\n".as_bytes();
        for chunk in bytes.chunks(3) {
            events.feed(chunk, &sink).unwrap();
        }
        assert!(events.finish.is_none());
        assert_eq!(events.answer, "你好");
        events.feed(b"data: {\"type\":\"response.completed\",\"response\":{\"usage\":{\"input_tokens\":30,\"output_tokens\":2,\"total_tokens\":32}}}\n\n",&sink).unwrap();
        assert!(events.finish == Some(Finish::Complete));
        assert_eq!(events.usage.unwrap().input_tokens, 30);
        let mut failed = Events::default();
        failed.feed(bytes, &sink).unwrap();
        let e=failed.feed(b"data: {\"type\":\"response.failed\",\"response\":{\"error\":{\"code\":\"subscription_sharing_usage_limit_exceeded\"}}}\n\n",&sink).unwrap_err();
        assert_eq!(e.code, "chatgpt_limit");
    }
}
