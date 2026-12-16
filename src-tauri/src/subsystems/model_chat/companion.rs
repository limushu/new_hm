//! Opt-in Windows transport. The browser has no Tauri bridge. Its only
//! API is a bounded request to a single-task capability, never a file path.
use super::{error, skill_owner, verify_owner, CompanionView, DriverResult, ModelChat};
use hm_application::model_chat::board::links::{Address, Host, Reply, Request};
use http_body_util::{BodyExt, Full, Limited};
use hyper::{
    body::{Bytes, Incoming},
    header,
    server::conn::http1,
    service::service_fn,
    Method, Response, StatusCode,
};
use hyper_util::rt::TokioIo;
use std::{
    convert::Infallible,
    net::{Ipv4Addr, SocketAddr},
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{Manager, WebviewWindow};
use tokio::{
    net::TcpListener,
    sync::Semaphore,
    time::{sleep, timeout},
};

#[derive(Default)]
pub(super) struct Server(Mutex<Option<SocketAddr>>);
fn unavailable() -> hm_runtime::platform::DriverError {
    error("agent_companion_unavailable")
}

pub(super) async fn host(
    window: WebviewWindow,
    address: Address,
    action: Host,
) -> DriverResult<CompanionView> {
    let case = address.case().to_string();
    let owner = skill_owner(&window, &case)?;
    let state = window.state::<Server>();
    let mut serving = state.0.lock().map_err(|_| unavailable())?;
    let listener = if serving.is_none() && matches!(action, Host::Invite { .. }) {
        let socket =
            std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|_| unavailable())?;
        socket.set_nonblocking(true).map_err(|_| unavailable())?;
        Some(TcpListener::from_std(socket).map_err(|_| unavailable())?)
    } else {
        None
    };
    let chat = window.state::<ModelChat>();
    let open_browser = matches!(action, Host::Open);
    let panel = chat.companion_host(&owner, address, action)?;
    verify_owner(&window, &case, &owner)?;
    if let Some(listener) = listener {
        let at = listener.local_addr().map_err(|_| unavailable())?;
        *serving = Some(at);
        tauri::async_runtime::spawn(serve(window.clone(), at, listener));
    }
    if open_browser {
        use tauri_plugin_opener::OpenerExt;
        let addr = serving
            .filter(|_| !panel.devices.is_empty())
            .ok_or_else(unavailable)?;
        window
            .app_handle()
            .opener()
            .open_url(format!("http://{addr}/"), None::<&str>)
            .map_err(|_| unavailable())?;
    }
    Ok(CompanionView {
        endpoint: serving
            .filter(|_| !panel.devices.is_empty())
            .map(|a| format!("http://{a}/")),
        panel,
    })
}

async fn serve(window: WebviewWindow, addr: SocketAddr, listener: TcpListener) {
    let slots = Arc::new(Semaphore::new(16));
    loop {
        {
            let server = window.state::<Server>();
            let Ok(mut listening) = server.0.lock() else {
                return;
            };
            if *listening != Some(addr) {
                return;
            }
            if !window
                .state::<ModelChat>()
                .companions_active()
                .unwrap_or(false)
            {
                *listening = None;
                return;
            }
        }
        let Ok(incoming) = timeout(Duration::from_secs(1), listener.accept()).await else {
            continue;
        };
        let Ok((stream, peer)) = incoming else {
            sleep(Duration::from_millis(100)).await;
            continue;
        };
        if !peer.ip().is_loopback() {
            continue;
        }
        let Ok(slot) = slots.clone().try_acquire_owned() else {
            continue;
        };
        let client = window.clone();
        tauri::async_runtime::spawn(async move {
            let _slot = slot;
            let svc = service_fn(move |req| {
                let client = client.clone();
                async move { Ok::<_, Infallible>(dispatch(client, addr, req).await) }
            });
            let mut config = http1::Builder::new();
            config
                .keep_alive(false)
                .max_buf_size(16 * 1024)
                .max_headers(48);
            let _ = timeout(
                Duration::from_secs(15),
                config.serve_connection(TokioIo::new(stream), svc),
            )
            .await;
        });
    }
}

type ResponseBody = Response<Full<Bytes>>;
fn send(status: StatusCode, mime: &str, data: impl Into<Bytes>) -> ResponseBody {
    Response::builder().status(status)
      .header(header::CACHE_CONTROL,"no-store")
      .header(header::CONTENT_TYPE,mime)
      .header("Referrer-Policy","no-referrer")
      .header("X-Content-Type-Options","nosniff")
      .header("X-Frame-Options","DENY")
      .header("Cross-Origin-Resource-Policy","same-origin")
      .header("Cross-Origin-Opener-Policy","same-origin")
      .header("Content-Security-Policy","default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
      .body(Full::new(data.into())).expect("static headers")
}
fn reject(status: StatusCode) -> ResponseBody {
    send(status, "application/json", "{}")
}
fn only(headers: &hyper::HeaderMap, name: &str, expected: &str) -> bool {
    let mut values = headers.get_all(name).iter();
    values
        .next()
        .is_some_and(|v| v.as_bytes() == expected.as_bytes())
        && values.next().is_none()
}
fn allowed(headers: &hyper::HeaderMap, host: &str) -> bool {
    only(headers, "host", host)
        && only(headers, "content-type", "application/json")
        && only(headers, "x-anjian-client", "1")
        && (!headers.contains_key("origin") || only(headers, "origin", &format!("http://{host}")))
        && (!headers.contains_key("sec-fetch-site")
            || only(headers, "sec-fetch-site", "same-origin"))
}
async fn dispatch(
    window: WebviewWindow,
    addr: SocketAddr,
    req: hyper::Request<Incoming>,
) -> ResponseBody {
    let host = addr.to_string();
    if req.uri().authority().is_some()
        || req.uri().query().is_some()
        || !only(req.headers(), "host", &host)
    {
        return reject(StatusCode::FORBIDDEN);
    }
    let path = req.uri().path();
    if req.method() == Method::GET {
        return match path {
            "/" => send(
                StatusCode::OK,
                "text/html; charset=utf-8",
                include_str!("companion/index.html"),
            ),
            "/screen.css" => send(
                StatusCode::OK,
                "text/css; charset=utf-8",
                include_str!("companion/screen.css"),
            ),
            "/client.js" => send(
                StatusCode::OK,
                "text/javascript; charset=utf-8",
                include_str!("companion/client.js"),
            ),
            _ => reject(StatusCode::NOT_FOUND),
        };
    }
    if req.method() != Method::POST || path != "/v1/task" || !allowed(req.headers(), &host) {
        return reject(StatusCode::FORBIDDEN);
    }
    let Ok(Ok(body)) = timeout(
        Duration::from_secs(3),
        Limited::new(req.into_body(), 4096).collect(),
    )
    .await
    else {
        return reject(StatusCode::PAYLOAD_TOO_LARGE);
    };
    let Ok(request) = serde_json::from_slice::<Request>(&body.to_bytes()) else {
        return reject(StatusCode::BAD_REQUEST);
    };
    poll(window, Arc::new(request)).await
}

async fn poll(window: WebviewWindow, request: Arc<Request>) -> ResponseBody {
    for tick in 0..=5 {
        let (w, call) = (window.clone(), request.clone());
        let result = tauri::async_runtime::spawn_blocking(move || {
            w.state::<ModelChat>()
                .companion_request(&call, |owner, case| verify_owner(&w, case, owner))
        })
        .await;
        return match result {
            Ok(Ok(Reply::Unchanged)) if request.watching() && tick < 5 => {
                sleep(Duration::from_millis(1200)).await;
                continue;
            }
            Ok(Ok(reply)) => match serde_json::to_vec(&reply) {
                Ok(body) => send(StatusCode::OK, "application/json", body),
                Err(_) => reject(StatusCode::INTERNAL_SERVER_ERROR),
            },
            Ok(Err(e)) if e.code == "agent_board_changed" => reject(StatusCode::CONFLICT),
            Ok(Err(e)) if e.code == "agent_companion_limit" => {
                reject(StatusCode::TOO_MANY_REQUESTS)
            }
            Ok(Err(_)) => reject(StatusCode::FORBIDDEN),
            Err(_) => reject(StatusCode::SERVICE_UNAVAILABLE),
        };
    }
    reject(StatusCode::SERVICE_UNAVAILABLE)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn origin_and_host_are_bound_to_this_listener_only() {
        let addr = "127.0.0.1:8166";
        let mut h = hyper::HeaderMap::new();
        for (k, v) in [
            ("host", addr),
            ("content-type", "application/json"),
            ("x-anjian-client", "1"),
        ] {
            h.insert(k, v.parse().unwrap());
        }
        assert!(allowed(&h, addr));
        h.insert("origin", "https://example.org".parse().unwrap());
        assert!(!allowed(&h, addr));
        h.insert("origin", "http://127.0.0.1:8166".parse().unwrap());
        assert!(allowed(&h, addr));
        assert!(!allowed(&h, "127.0.0.1:8167"));
        h.append("origin", "https://example.org".parse().unwrap());
        assert!(!allowed(&h, addr));
    }
}
