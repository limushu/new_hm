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
/// Some ChatGPT plan connections return valid Responses SSE without declaring
/// a media type. The stream consumer must still validate the events and completion.
pub fn validate_stream_type(response: &Response) -> DriverResult<()> {
    if let Some(header) = response.headers().get(reqwest::header::CONTENT_TYPE) {
        let mime = header
            .to_str()
            .unwrap_or("")
            .split(';')
            .next()
            .unwrap_or("")
            .trim();
        if !mime.eq_ignore_ascii_case("text/event-stream")
            && !mime.eq_ignore_ascii_case("application/octet-stream")
        {
            return Err(error("research_protocol_invalid"));
        }
    }
    Ok(())
}

#[derive(Default)]
struct Events {
    pending: Vec<u8>,
    data: Vec<String>,
    answer: String,
    finish: Option<Finish>,
    usage: Option<ModelUsage>,
    saw_response: bool,
}
impl Events {
    fn event(&mut self, emit: &Sink<'_>) -> DriverResult<()> {
        if self.data.is_empty() {
            return Ok(());
        }
        let data = std::mem::take(&mut self.data).join("\n");
        if data.trim() == "[DONE]" {
            return Ok(());
        }
        let v: Value =
            serde_json::from_str(&data).map_err(|_| error("research_protocol_invalid"))?;
        self.saw_response |= v["type"]
            .as_str()
            .is_some_and(|t| t.starts_with("response."));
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
                        window_tokens: response["context_window"]
                            .as_u64()
                            .or_else(|| usage["context_window"].as_u64())
                            .filter(|n| *n > 0),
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
        validate_stream_type(&response)?;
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
        Err(error(if self.saw_response {
            "research_interrupted"
        } else {
            "research_protocol_invalid"
        }))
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
                let res=client.post("https://api.openai.com/v1/responses").bearer_auth(token)
                    .header(reqwest::header::ACCEPT, "text/event-stream").json(&body)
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
    async fn http_reply(body: &str, mime: Option<&str>) -> Response {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let header = mime
            .map(|m| format!("Content-Type: {m}\r\n"))
            .unwrap_or_default();
        let wire = format!(
            "HTTP/1.1 200 OK\r\n{header}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        std::thread::spawn(move || {
            let (mut client, _) = listener.accept().unwrap();
            let _ = client.read(&mut [0; 1024]).unwrap();
            client.write_all(wire.as_bytes()).unwrap();
        });
        Client::builder()
            .no_proxy()
            .build()
            .unwrap()
            .get(format!("http://{addr}"))
            .send()
            .await
            .unwrap()
    }
    #[tokio::test]
    async fn handle_missing_media_type_but_require_a_completed_response() {
        let sink = |_: Event| Ok(());
        let answer = "data: {\"type\":\"response.output_text.delta\",\"delta\":\"连接成功\"}\n\n";
        let done = "data: {\"type\":\"response.completed\",\"response\":{}}\n\n";
        for mime in [
            None,
            Some("application/octet-stream"),
            Some("text/event-stream; charset=utf-8"),
        ] {
            let mut events = Events::default();
            assert_eq!(
                events
                    .read(http_reply(&format!("{answer}{done}"), mime).await, &sink)
                    .await
                    .unwrap(),
                Finish::Complete
            );
            assert_eq!(events.answer, "连接成功");
        }
        for (body, mime, expected) in [
            (answer, None, "research_interrupted"),
            ("data: [DONE]\n\n", None, "research_protocol_invalid"),
            ("<html>Sign in</html>", None, "research_protocol_invalid"),
            (done, Some("text/html"), "research_protocol_invalid"),
        ] {
            assert_eq!(
                Events::default()
                    .read(http_reply(body, mime).await, &sink)
                    .await
                    .unwrap_err()
                    .code,
                expected
            );
        }
    }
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
        events.feed(b"data: {\"type\":\"response.completed\",\"response\":{\"context_window\":8000,\"usage\":{\"input_tokens\":30,\"output_tokens\":2,\"total_tokens\":32}}}\n\n",&sink).unwrap();
        assert!(events.finish == Some(Finish::Complete));
        let receipt = events.usage.unwrap();
        assert_eq!(receipt.input_tokens, 30);
        assert_eq!(receipt.window_tokens, Some(8000));
        let mut failed = Events::default();
        failed.feed(bytes, &sink).unwrap();
        let e=failed.feed(b"data: {\"type\":\"response.failed\",\"response\":{\"error\":{\"code\":\"subscription_sharing_usage_limit_exceeded\"}}}\n\n",&sink).unwrap_err();
        assert_eq!(e.code, "chatgpt_limit");
    }
}
