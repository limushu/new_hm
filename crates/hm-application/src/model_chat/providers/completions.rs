//! User-confirmed chat through an explicitly configured model service.
//! Only material IDs selected within the active case may become attachments.
use super::{
    error,
    profiles::{self as chat, ModelConfig, ModelProvider},
    ModelTransport,
};
use crate::model_chat::context::{
    ModelUsage, API_TEXT_BYTES as MAX_TEXT, ATTACHMENT_BYTES as MAX_WIRE, HISTORY_TURNS,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use hm_core::Store;
use hm_runtime::platform::{DriverResult, IdentityDriver};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use tokio::sync::watch;

const MAX_FILES: usize = 8;

pub use crate::model_chat::{FileRef, Past, Question};
#[derive(Serialize)]
pub struct FilePreview {
    #[serde(flatten)]
    pub file: FileRef,
    pub sample: Option<String>,
}
pub struct Request {
    config: ModelConfig,
    provider: ModelProvider,
    pub messages: Vec<Value>,
}
#[derive(Serialize)]
pub struct End {
    pub state: &'static str,
    pub answer: String,
    pub usage: Option<ModelUsage>,
}

fn file(
    store: &Store,
    case_id: &str,
    id: &str,
    originals: bool,
) -> DriverResult<(FileRef, Vec<u8>)> {
    let (name, mime, bytes) = store
        .read_case_attachment(case_id, id)
        .map_err(crate::errors::core_error)?;
    if mime != "text/plain" && !originals {
        return Err(error("research_attachment_format"));
    }
    let meta = FileRef {
        id: id.into(),
        name,
        mime: mime.into(),
        size: bytes.len(),
        digest: format!("{:x}", Sha256::digest(&bytes)),
    };
    Ok((meta, bytes))
}
pub fn preview(
    store: &Store,
    case_id: &str,
    ids: &[String],
    p: ModelProvider,
) -> DriverResult<Vec<FilePreview>> {
    inspect_files(store, case_id, ids, p == ModelProvider::Openai)
}
/// Preparing a local draft neither requires nor implies a connected service.
pub fn inspect_files(
    store: &Store,
    case_id: &str,
    ids: &[String],
    originals: bool,
) -> DriverResult<Vec<FilePreview>> {
    if ids.len() > MAX_FILES {
        return Err(error("research_attachment_large"));
    }
    let mut seen = HashSet::new();
    let mut size = 0;
    let mut text = 0;
    ids.iter()
        .map(|id| {
            if !seen.insert(id) {
                return Err(error("research_attachment_invalid"));
            }
            let (file, b) = file(store, case_id, id, originals)?;
            size += b.len();
            let sample = if file.mime == "text/plain" {
                text += b.len();
                Some(
                    String::from_utf8(b)
                        .map_err(|_| error("research_attachment_invalid"))?
                        .chars()
                        .take(280)
                        .collect(),
                )
            } else {
                None
            };
            if size > MAX_WIRE || text > MAX_TEXT {
                return Err(error("research_attachment_large"));
            }
            Ok(FilePreview { file, sample })
        })
        .collect()
}
pub fn build(
    store: &Store,
    driver: &dyn IdentityDriver,
    case_id: &str,
    p: ModelProvider,
    (connection, model): (&str, Option<&str>),
    input: &Question,
    past: &[Past],
) -> DriverResult<Request> {
    let config =
        chat::config_for(driver, p, model)?.ok_or_else(|| error("research_not_configured"))?;
    if chat::describe(p, &config)?.connection != connection {
        return Err(error("research_endpoint_expired"));
    }
    let mut messages = vec![json!({"role":"system","content":chat::BRIEF})];
    messages.extend(messages_for_case(
        store,
        case_id,
        input,
        past,
        p == ModelProvider::Openai,
    )?);
    Ok(Request {
        config,
        provider: p,
        messages,
    })
}

/// Validate case ownership, attachment digests and the context budget before serialization.
pub fn messages_for_case(
    store: &Store,
    case_id: &str,
    input: &Question,
    past: &[Past],
    originals: bool,
) -> DriverResult<Vec<Value>> {
    if case_id == uuid::Uuid::nil().to_string() {
        if !input.files.is_empty() || past.iter().any(|t| !t.input.files.is_empty()) {
            return Err(error("research_attachment_invalid"));
        }
    } else {
        store
            .case_header(case_id)
            .map_err(crate::errors::core_error)?;
    }
    if past.len() > HISTORY_TURNS || input.question.trim().is_empty() {
        return Err(error("research_arguments_invalid"));
    }
    let mut messages = Vec::new();
    let mut all_bytes = 0;
    let mut text_bytes = 0;
    for (turn, answer) in past
        .iter()
        .map(|v| (&v.input, Some(v.answer.as_str())))
        .chain(std::iter::once((input, None)))
    {
        text_bytes += turn.question.len() + answer.map_or(0, str::len);
        if turn.files.len() > MAX_FILES || text_bytes > MAX_TEXT {
            return Err(error("research_arguments_invalid"));
        }
        let mut plain = turn.question.clone();
        let mut binary = vec![];
        let mut seen = HashSet::new();
        for chosen in &turn.files {
            if !seen.insert(&chosen.id) {
                return Err(error("research_attachment_invalid"));
            }
            let (meta, b) = file(store, case_id, &chosen.id, originals)?;
            chosen.verify_current(&meta)?;
            all_bytes += b.len();
            if all_bytes > MAX_WIRE {
                return Err(error("research_attachment_large"));
            }
            if meta.mime == "text/plain" {
                text_bytes += b.len() + meta.name.len();
                if text_bytes > MAX_TEXT {
                    return Err(error("research_attachment_large"));
                }
                plain.push_str(&format!("\n\n律师选择的材料《{}》\n", meta.name));
                plain.push_str(
                    std::str::from_utf8(&b).map_err(|_| error("research_attachment_invalid"))?,
                );
            } else {
                let data = format!("data:{};base64,{}", meta.mime, STANDARD.encode(b));
                if meta.mime == "application/pdf" {
                    binary.push(
                        json!({"type":"file","file":{"filename":meta.name,"file_data":data}}),
                    );
                } else {
                    binary.push(json!({"type":"text","text":format!("图片材料《{}》",meta.name)}));
                    binary.push(json!({"type":"image_url","image_url":{"url":data}}));
                }
            }
        }
        let content = if binary.is_empty() {
            Value::String(plain)
        } else {
            let mut parts = vec![json!({"type":"text","text":plain})];
            parts.extend(binary);
            Value::Array(parts)
        };
        messages.push(json!({"role":"user","content":content}));
        if let Some(a) = answer {
            messages.push(json!({"role":"assistant","content":a}));
        }
    }
    Ok(messages)
}

#[derive(Default)]
struct Events {
    buffer: Vec<u8>,
    data: Vec<String>,
    answer: String,
    finished: bool,
    done: bool,
    length: bool,
    input_tokens: Option<u64>,
    output_tokens: Option<u64>,
    total_tokens: Option<u64>,
}
impl Events {
    fn dispatch(&mut self, emit: &mut impl FnMut(&str) -> DriverResult<()>) -> DriverResult<()> {
        if self.data.is_empty() {
            return Ok(());
        }
        let payload = std::mem::take(&mut self.data).join("\n");
        if payload.trim() == "[DONE]" {
            self.done = true;
            return Ok(());
        }
        let v: Value =
            serde_json::from_str(&payload).map_err(|_| error("research_protocol_invalid"))?;
        if v.get("error").is_some() {
            return Err(error("research_remote_error"));
        }
        if let Some(n) = v["usage"]["prompt_tokens"].as_u64() {
            self.input_tokens = Some(n);
            self.output_tokens = v["usage"]["completion_tokens"].as_u64();
            self.total_tokens = v["usage"]["total_tokens"]
                .as_u64()
                .filter(|t| *t >= n)
                .or_else(|| self.output_tokens.and_then(|out| n.checked_add(out)));
            self.output_tokens = self
                .output_tokens
                .or_else(|| self.total_tokens.map(|t| t - n));
        }
        let choice = &v["choices"][0];
        if let Some(s) = choice["delta"]["content"].as_str() {
            if !s.is_empty() {
                self.answer.push_str(s);
                emit(s)?;
            }
        }
        if let Some(r) = choice["finish_reason"].as_str() {
            self.finished = true;
            self.length = r == "length";
        }
        Ok(())
    }
    fn feed(
        &mut self,
        bytes: &[u8],
        emit: &mut impl FnMut(&str) -> DriverResult<()>,
    ) -> DriverResult<()> {
        self.buffer.extend_from_slice(bytes);
        let mut pos = 0;
        while let Some(len) = self.buffer[pos..].iter().position(|b| *b == b'\n') {
            let end = pos + len;
            let line = &self.buffer[pos..end];
            let line = line.strip_suffix(b"\r").unwrap_or(line);
            if line.is_empty() {
                self.dispatch(emit)?;
            } else if let Some(value) = line.strip_prefix(b"data:") {
                let value = value.strip_prefix(b" ").unwrap_or(value);
                self.data.push(
                    std::str::from_utf8(value)
                        .map_err(|_| error("research_protocol_invalid"))?
                        .into(),
                );
            }
            pos = end + 1;
            if self.done {
                break;
            }
        }
        self.buffer.drain(..pos);
        Ok(())
    }
}
pub async fn stream(
    transport: &impl ModelTransport,
    req: Request,
    mut cancel: watch::Receiver<bool>,
    mut emit: impl FnMut(&str) -> DriverResult<()> + Send,
) -> DriverResult<End> {
    if *cancel.borrow() {
        return Ok(End {
            state: "stopped",
            answer: String::new(),
            usage: None,
        });
    }
    let mut events = Events::default();
    let window_tokens = req.config.context_window(req.provider);
    let outcome = tokio::select! {biased;
        _=cancel.changed()=>Ok("stopped"),
        result=async{
            let profile=chat::describe(req.provider,&req.config)?;
            let base = url::Url::parse(&profile.endpoint).map_err(|_| error("research_model_endpoint_invalid"))?;
            let mut body = json!({"model":req.config.model,"messages":req.messages,"stream":true});
            if req.provider != ModelProvider::Compatible {
                body["stream_options"] = json!({"include_usage":true});
            }
            transport.stream(base, &req.config.token, body, |chunk| {
                events.feed(chunk, &mut emit)?;
                Ok(events.done)
            }).await?;
            if !events.done {events.feed(b"\n\n",&mut emit)?;}
            if !events.done && !events.finished{return Err(error("research_interrupted"));}
            if events.answer.trim().is_empty(){return Err(error("research_no_text"));}
            Ok(if events.length{"length"}else{"complete"})
        }=>result,
    }?;
    Ok(End {
        state: outcome,
        answer: events.answer,
        usage: events.input_tokens.map(|input_tokens| ModelUsage {
            input_tokens,
            output_tokens: events.output_tokens,
            total_tokens: events.total_tokens,
            window_tokens,
        }),
    })
}
#[cfg(test)]
mod tests {
    use super::super::http::ModelHttp;
    use super::*;
    use hm_core::{CreateCase, MaterialTarget};
    use hm_runtime::platform::DriverError;
    use std::time::Duration;
    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::TcpListener,
    };
    struct Credential(String);
    impl IdentityDriver for Credential {
        fn installed(&self) -> bool {
            true
        }
        fn load(&self, _: &str) -> DriverResult<Option<String>> {
            Ok(Some(self.0.clone()))
        }
        fn save(&self, _: &str, _: Option<&str>) -> DriverResult<()> {
            unreachable!()
        }
        fn authorize(&self, _: &str, _: &str) -> DriverResult<String> {
            Err(DriverError::unsupported("test"))
        }
    }
    fn case(s: &mut Store, title: &str) -> MaterialTarget {
        let c = s
            .create_case(CreateCase {
                id: uuid::Uuid::new_v4().to_string(),
                title: title.into(),
                case_type: "other".into(),
                status_id: "in_progress".into(),
                tags: None,
            })
            .unwrap();
        MaterialTarget {
            case_id: c.id,
            proceeding_id: None,
            stage_id: None,
            parent_id: None,
            record_id: None,
        }
    }
    #[test]
    fn confirmed_files_are_bound_to_case_provider_and_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let mut s = Store::open(&dir.path().join("data.sqlite3")).unwrap();
        let a = case(&mut s, "never-send-this-title");
        let b = case(&mut s, "foreign-case");
        let id = s
            .create_text_document(a.clone(), "note.md", "evidence text")
            .unwrap();
        let foreign = s
            .create_text_document(b.clone(), "private.md", "SECRET_OTHER_CASE")
            .unwrap();
        let pdf = s
            .import_reader(&a, "invoice.pdf", &mut &b"%PDF-1.7\nsample"[..])
            .unwrap();
        assert!(preview(&s, &a.case_id, &[foreign], ModelProvider::Openai).is_err());
        assert!(preview(
            &s,
            &a.case_id,
            std::slice::from_ref(&pdf),
            ModelProvider::Deepseek
        )
        .is_err());
        let p = ModelProvider::Openai;
        let cred = Credential(r#"{"model":"test","token":"sample"}"#.into());
        let conn = chat::profile(&cred, p).unwrap().unwrap().connection;
        let files = preview(&s, &a.case_id, &[id.clone(), pdf], p).unwrap();
        let mut q = Question {
            question: "review".into(),
            files: files.into_iter().map(|v| v.file).collect(),
        };
        let wire = serde_json::to_string(
            &build(&s, &cred, &a.case_id, p, (&conn, None), &q, &[])
                .unwrap()
                .messages,
        )
        .unwrap();
        assert!(
            wire.contains("evidence text")
                && wire.contains("data:application/pdf;base64,")
                && wire.contains("invoice.pdf")
        );
        assert!(
            !wire.contains(&id)
                && !wire.contains("SECRET_OTHER_CASE")
                && !wire.contains("never-send-this-title")
        );
        assert!(build(&s, &cred, &a.case_id, p, ("changed-account", None), &q, &[]).is_err());
        std::fs::write(s.material_path(&id).unwrap(), "changed since confirmation").unwrap();
        assert!(build(&s, &cred, &a.case_id, p, (&conn, None), &q, &[]).is_err());
        q.files.clear();
        assert!(build(&s, &cred, &a.case_id, p, (&conn, None), &q, &[]).is_ok());
    }
    #[test]
    fn fragments_split_inside_utf8_and_across_sse_records() {
        let mut e = Events::default();
        let mut seen = String::new();
        for b in ":ping\r\n\r\ndata: {\"choices\":[{\"delta\":{\"content\":\"答案\"}}]}\r\n\r\ndata: [DONE]\n\n".as_bytes(){
            e.feed(&[*b],&mut |s|{seen.push_str(s);Ok(())}).unwrap();
        }
        assert!(e.done);
        assert_eq!(seen, "答案");
        assert_eq!(e.answer, seen);
    }
    #[tokio::test]
    async fn replaceable_transport_keeps_selection_and_cancellation_local() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        struct Fixture(AtomicUsize);
        impl ModelTransport for Fixture {
            fn models(&self, base: &url::Url, token: &str) -> DriverResult<Value> {
                assert_eq!(base.host_str(), Some("127.0.0.1"));
                assert_eq!(token, "fixture-key");
                Ok(json!({"data":[{"id":"fixture"},{"id":""}]}))
            }
            async fn stream(
                &self,
                base: url::Url,
                token: &str,
                body: Value,
                mut consume: impl FnMut(&[u8]) -> DriverResult<bool> + Send,
            ) -> DriverResult<()> {
                assert_eq!(base.host_str(), Some("127.0.0.1"));
                assert_eq!(token, "fixture-key");
                assert_eq!(body, json!({"model":"fixture","stream":true,"messages":[]}));
                self.0.fetch_add(1, Ordering::Relaxed);
                assert!(!consume(
                    b"data: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\n"
                )?);
                assert!(consume(b"data: [DONE]\n\n")?);
                Ok(())
            }
        }
        let transport = Fixture(AtomicUsize::new(0));
        let endpoint = "http://127.0.0.1:8080/v1";
        let provider = ModelProvider::Compatible;
        let list = chat::models(
            &transport,
            &Credential(String::new()),
            provider,
            Some(endpoint),
            "Bearer fixture-key",
        )
        .unwrap();
        assert_eq!(list, ["fixture"]);
        for stopped in [true, false] {
            let (_tx, rx) = watch::channel(stopped);
            let req = Request {
                provider,
                messages: vec![],
                config: ModelConfig {
                    model: list[0].clone(),
                    token: "fixture-key".into(),
                    window_tokens: None,
                    endpoint: Some(endpoint.into()),
                },
            };
            let end = stream(&transport, req, rx, |_| Ok(())).await.unwrap();
            assert_eq!(end.answer, if stopped { "" } else { "ok" });
        }
        assert_eq!(transport.0.load(Ordering::Relaxed), 1);
    }

    #[tokio::test]
    async fn only_an_unestablished_connection_is_retryable() {
        for accepted in [true, false] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}/v1", listener.local_addr().unwrap());
            let server = if accepted {
                Some(std::thread::spawn(move || {
                    let (mut sock, _) = listener.accept().unwrap();
                    sock.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
                    let mut head = [0u8; 4];
                    sock.read_exact(&mut head).unwrap();
                    assert_eq!(&head, b"POST");
                }))
            } else {
                drop(listener);
                None
            };
            let req = Request {
                provider: ModelProvider::Compatible,
                config: ModelConfig {
                    token: String::new(),
                    endpoint: Some(url),
                    window_tokens: None,
                    model: "fixture".into(),
                },
                messages: vec![],
            };
            let (_tx, rx) = watch::channel(false);
            let outcome = stream(&ModelHttp, req, rx, |_| panic!("unexpected response")).await;
            if let Some(server) = server {
                server.join().unwrap();
            }
            assert_eq!(
                outcome.err().unwrap().code,
                if accepted {
                    "research_interrupted"
                } else {
                    "model_connect_failed"
                }
            );
        }
    }
    #[tokio::test]
    async fn stopping_or_losing_a_stream_keeps_partial_text_without_reposting() {
        for stop in [false, true] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}/v1", listener.local_addr().unwrap());
            let server = std::thread::spawn(move || {
                let (mut sock, _) = listener.accept().unwrap();
                sock.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
                let mut reader = BufReader::new(sock.try_clone().unwrap());
                let mut count = 0;
                loop {
                    let mut l = String::new();
                    reader.read_line(&mut l).unwrap();
                    if l == "\r\n" {
                        break;
                    }
                    if let Some(n) = l.to_ascii_lowercase().strip_prefix("content-length:") {
                        count = n.trim().parse().unwrap();
                    }
                }
                let mut body = vec![0; count];
                reader.read_exact(&mut body).unwrap();
                sock.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {\"choices\":[{\"delta\":{\"content\":\"received\"}}]}\n\n").unwrap();
                if stop {
                    let mut byte = [0];
                    let _ = sock.read(&mut byte);
                }
                listener.set_nonblocking(true).unwrap();
                assert!(listener.accept().is_err());
            });
            let req = Request {
                provider: ModelProvider::Compatible,
                config: ModelConfig {
                    token: "".into(),
                    endpoint: Some(url),
                    window_tokens: None,
                    model: "fixture".into(),
                },
                messages: vec![],
            };
            let (tx, rx) = watch::channel(false);
            let mut seen = String::new();
            let outcome = stream(&ModelHttp, req, rx, |delta| {
                seen.push_str(delta);
                if stop {
                    tx.send(true).unwrap();
                }
                Ok(())
            })
            .await;
            assert_eq!(seen, "received");
            if stop {
                let end = outcome.unwrap();
                assert_eq!(end.state, "stopped");
                assert_eq!(end.answer, "received");
            } else {
                assert_eq!(outcome.err().unwrap().code, "research_interrupted");
            }
            server.join().unwrap();
        }
    }
    #[tokio::test]
    async fn confirmed_request_streams_from_the_selected_service() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}/v1/", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut sock, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(sock.try_clone().unwrap());
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            assert!(line.starts_with("POST /v1/chat/completions "));
            let mut n = 0;
            loop {
                line.clear();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" {
                    break;
                }
                if let Some(l) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    n = l.trim().parse().unwrap();
                }
            }
            let mut raw = vec![0; n];
            reader.read_exact(&mut raw).unwrap();
            let v: Value = serde_json::from_slice(&raw).unwrap();
            assert_eq!(v["stream"], true);
            assert_eq!(v["messages"][0]["content"], "synthetic content");
            assert!(v.get("stream_options").is_none());
            sock.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {\"choices\":[{\"delta\":{\"content\":\"part1\"}}]}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"part2\"},\"finish_reason\":\"stop\"}]}\n\ndata: {\"choices\":[],\"usage\":{\"prompt_tokens\":64,\"total_tokens\":69}}\n\ndata: [DONE]\n\n").unwrap();
        });
        let req = Request {
            provider: ModelProvider::Compatible,
            config: ModelConfig {
                token: "".into(),
                endpoint: Some(endpoint),
                window_tokens: None,
                model: "fixture".into(),
            },
            messages: vec![json!({"role":"user","content":"synthetic content"})],
        };
        let (_tx, rx) = watch::channel(false);
        let mut chunks = vec![];
        let end = stream(&ModelHttp, req, rx, |s| {
            chunks.push(s.to_owned());
            Ok(())
        })
        .await
        .unwrap();
        assert_eq!(end.state, "complete");
        assert_eq!(end.answer, "part1part2");
        assert_eq!(
            end.usage,
            Some(ModelUsage {
                input_tokens: 64,
                output_tokens: Some(5),
                total_tokens: Some(69),
                window_tokens: None
            })
        );
        assert_eq!(chunks, ["part1", "part2"]);
        server.join().unwrap();
    }
}
