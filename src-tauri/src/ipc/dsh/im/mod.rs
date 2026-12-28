//! Capability-scoped frame for the installed IM client. This is a WebView
//! resource handler, never a listening port or a general SDK/IPC proxy.
use super::{closed, error, Host, Result, Sessions};
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};
use tauri::{
    http::{Request, Response},
    Manager,
};
use tokio::sync::oneshot;
use uuid::Uuid;

const PANEL: &[u8] = include_bytes!("../../../../../desktop/dsh/im-panel.html");
const SHELL: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/im-panel.js"));
const ORIGIN: &str = "https://anjian-im.localhost";

pub fn configure(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    builder.register_asynchronous_uri_scheme_protocol("anjian-im", |ctx, request, responder| {
        let id = request.uri().path().split('/').nth(1).unwrap_or("");
        let host = if ctx.webview_label() == "main" && Uuid::parse_str(id).is_ok() {
            ctx.app_handle()
                .state::<Sessions>()
                .0
                .lock()
                .ok()
                .and_then(|s| s.get(id).cloned())
        } else {
            None
        };
        tauri::async_runtime::spawn(async move {
            let response = match host {
                Some(host) if host.im_dir.is_some() && host.verify().is_ok() => {
                    serve(host, request).await
                }
                _ => None,
            };
            responder.respond(
                response
                    .unwrap_or_else(|| Response::builder().status(403).body(Vec::new()).unwrap()),
            );
        });
    })
}

fn parse_call(route: &str, req: &Request<Vec<u8>>) -> Option<Value> {
    let channel = route.strip_prefix("dsh-im/")?;
    if channel.is_empty()
        || !channel
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
        || req.method() != "POST"
        || req.body().len() > 2 * 1024 * 1024
        || req.headers().get("origin")? != ORIGIN
        || req.headers().get("x-im-panel")? != "1"
        || req.headers().get("content-type")? != "application/json"
    {
        return None;
    }
    let body: Value = serde_json::from_slice(req.body()).ok()?;
    (body["type"] == "client-request" && body["method"] == route && body["rpcId"].is_string())
        .then_some(body)
}

async fn serve(host: Arc<Host>, req: Request<Vec<u8>>) -> Option<Response<Vec<u8>>> {
    let route = req.uri().path().strip_prefix(&format!("/{}/", host.id))?;
    let response=Response::builder()
        .header("Cache-Control","no-store")
        .header("Referrer-Policy","no-referrer")
        .header("X-Content-Type-Options","nosniff")
        .header("Content-Security-Policy","default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; img-src data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors https://tauri.localhost http://localhost:1420 http://127.0.0.1:1420");
    if req.method() == "GET" {
        let bytes = match route {
            "" => PANEL.to_vec(),
            "shell.js" if !SHELL.is_empty() => SHELL.to_vec(),
            "client.js" => std::fs::read(host.im_dir.as_ref()?.join("lib/client.js")).ok()?,
            _ => return None,
        };
        return response
            .header(
                "Content-Type",
                if route.is_empty() {
                    "text/html; charset=utf-8"
                } else {
                    "text/javascript; charset=utf-8"
                },
            )
            .body(bytes)
            .ok();
    }
    let call = parse_call(route, &req)?;
    let reply = call_host(&host, json!({"type":"im_rpc","request":call})).await?;
    let status = reply["status"]
        .as_u64()
        .filter(|n| (200..600).contains(n))?;
    response
        .status(status as u16)
        .header("Content-Type", "application/json")
        .body(serde_json::to_vec(&reply["reply"]).ok()?)
        .ok()
}

async fn call_host(host: &Host, mut payload: Value) -> Option<Value> {
    host.verify().ok()?;
    let id = Uuid::new_v4().to_string();
    payload["id"] = json!(id);
    let (tx, rx) = oneshot::channel();
    {
        let mut calls = host.im_calls.lock().ok()?;
        if calls.len() >= 64 {
            return None;
        }
        calls.insert(id.clone(), tx);
    }
    let timeout = if payload["type"] == "im_access" && payload["reason"].is_string() {
        600
    } else if payload["type"] == "im_access"
        || (payload["type"] == "im_delivery" && payload["key"].is_null())
    {
        12
    } else {
        100
    };
    let reply = if host.send(payload).is_ok() {
        tokio::time::timeout(Duration::from_secs(timeout), rx)
            .await
            .ok()
            .and_then(|r| r.ok())
    } else {
        None
    };
    host.im_calls.lock().ok()?.remove(&id);
    host.verify().ok()?;
    reply
}

pub mod access;
pub(super) use access::{review_owner, trusted_material};

/// Outgoing text from a desktop conversation never passes through an inbound IM
/// turn. Only the local decision card receives the list of possible recipients.
pub(super) async fn deliver(chat: &Host, call: &str, text: &str, channel: &str) -> Result<Value> {
    if chat.im_dir.is_some() || text.len() > 64 * 1024 || channel.len() > 64 {
        return Err(error("请在桌面会话中发送一条简短的文字消息"));
    }
    loop {
        chat.verify()?;
        let robot = chat
            .window
            .state::<Sessions>()
            .0
            .lock()
            .map_err(closed)?
            .values()
            .find(|h| {
                h.im_dir.is_some()
                    && h.owner == chat.owner
                    && h.active.load(std::sync::atomic::Ordering::SeqCst)
            })
            .cloned();
        let independent = Uuid::nil().to_string();
        let mut rows = vec![];
        let note = match &robot {
            None => "请打开 IM 机器人，启动服务并绑定账号，然后刷新收件人。",
            Some(r) if r.case != chat.case && r.case != independent => {
                "机器人正在服务其他案件。请停止该服务，在本工作区启动后刷新。"
            }
            Some(r) => {
                let reply = call_host(r, json!({"type":"im_delivery","channel":channel})).await;
                let result = &reply.as_ref().unwrap_or(&Value::Null)["reply"];
                rows = result["rows"].as_array().cloned().unwrap_or_default();
                if !result["rows"].is_array() {
                    "暂时无法读取收件人。请检查机器人运行状态后刷新。"
                } else if result["bots"] == 0 {
                    "当前渠道尚未绑定。请打开 IM 机器人完成绑定后刷新。"
                } else if rows.is_empty() {
                    "请先给机器人发一条消息，或在机器人面板保存投递目标，然后刷新。"
                } else if r.case == independent {
                    "将通过独立工作区的机器人发送。请核对收件人和下方内容。"
                } else {
                    "将通过本案的机器人发送。请核对收件人和下方内容。"
                }
            }
        };
        let answer = chat
            .review(
                call,
                "delivery",
                json!({
                    "title":"通过 IM 机器人发送消息","text":text,"note":note,"rows":rows
                }),
            )
            .await?;
        if answer["refresh"] == true {
            continue;
        }
        let selected = answer["key"]
            .as_str()
            .filter(|k| !k.is_empty() && rows.iter().any(|r| r["key"] == *k))
            .ok_or_else(|| error("收件人已失效，未发送"))?;
        let service = robot.ok_or_else(|| error("机器人已停止，未发送"))?;
        service.verify()?;
        let reply = call_host(
            &service,
            json!({"type":"im_delivery","channel":channel,"key":selected,"text":text}),
        )
        .await;
        let result = &reply.as_ref().unwrap_or(&Value::Null)["reply"];
        return if result["sent"] == true {
            Ok(json!({"sent":true,"via":"IM 机器人"}))
        } else {
            Err(error(match result["error"].as_str() {
                Some("changed") => "目标已变更，未发送。请重新选择收件人。",
                Some("offline") => "机器人未连接，请在 IM 机器人面板核对账号。",
                Some("unavailable") => "无法核对机器人投递目标，未发送。",
                _ => "未取得发送回执，请核对目标聊天，不要自动重试。",
            }))
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn im_binds_route_to_origin_and_method() {
        let request = |origin: &str| {
            Request::builder()
                .method("POST")
                .header("origin", origin)
                .header("content-type", "application/json")
                .header("x-im-panel", "1")
                .body(br#"{"type":"client-request","method":"dsh-im/weixin","rpcId":"1"}"#.to_vec())
                .unwrap()
        };
        assert!(parse_call("dsh-im/weixin", &request(ORIGIN)).is_some());
        for route in [
            "dsh-im/feishu",
            "dsh-im/../credentials",
            "api/session",
            "dsh-im/",
        ] {
            assert!(parse_call(route, &request(ORIGIN)).is_none());
        }
        assert!(parse_call("dsh-im/weixin", &request("https://tauri.localhost")).is_none());
    }
}
