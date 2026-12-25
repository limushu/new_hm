//! Capability-scoped frame for the installed IM client. This is a WebView
//! resource handler, never a listening port or a general SDK/IPC proxy.
use super::{Host, Sessions};
use serde_json::Value;
use std::{sync::Arc, time::Duration};
use tauri::{
    http::{Request, Response},
    Manager,
};
use tokio::sync::oneshot;
use uuid::Uuid;

const PANEL: &[u8] = include_bytes!("../../../../desktop/dsh/im-panel.html");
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
    let id = Uuid::new_v4().to_string();
    let (tx, rx) = oneshot::channel();
    {
        let mut calls = host.im_calls.lock().ok()?;
        if calls.len() >= 64 {
            return None;
        }
        calls.insert(id.clone(), tx);
    }
    let reply = if host
        .send(serde_json::json!({"id":id,"type":"im_rpc","request":call}))
        .is_ok()
    {
        tokio::time::timeout(Duration::from_secs(100), rx)
            .await
            .ok()
            .and_then(|r| r.ok())
    } else {
        None
    };
    host.im_calls.lock().ok()?.remove(&id);
    host.verify().ok()?;
    let reply = reply?;
    let status = reply["status"]
        .as_u64()
        .filter(|n| (200..600).contains(n))?;
    response
        .status(status as u16)
        .header("Content-Type", "application/json")
        .body(serde_json::to_vec(&reply["reply"]).ok()?)
        .ok()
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
