use super::*;
use reqwest::{
    blocking::Client,
    header::{CONTENT_ENCODING, CONTENT_TYPE},
    redirect::Policy as Redirect,
};
use std::{
    io::Read,
    net::{IpAddr, SocketAddr, ToSocketAddrs},
    time::Duration,
};

pub struct Https;
fn unavailable() -> hm_runtime::platform::DriverError {
    err("agent_source_unavailable")
}

// Conservatively exclude special ranges from IANA's IPv4 and IPv6
// special-purpose registries, plus non-unicast and transition prefixes.
pub(super) fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(addr) => !matches!(
            addr.octets(),
            [0 | 10 | 127 | 224..=255, ..]
                | [100, 64..=127, ..]
                | [169, 254, ..]
                | [172, 16..=31, ..]
                | [192, 0, 0 | 2, _]
                | [192, 31, 196, _]
                | [192, 52, 193, _]
                | [192, 88, 99, _]
                | [192, 168, ..]
                | [192, 175, 48, _]
                | [198, 18 | 19, ..]
                | [198, 51, 100, _]
                | [203, 0, 113, _]
        ),
        IpAddr::V6(addr) => {
            let [a, b, c, ..] = addr.segments();
            (0x2000..=0x3fff).contains(&a)
                && !matches!(
                    (a, b, c),
                    (0x2001, 0..=0x1ff | 0xdb8, _)
                        | (0x2002, _, _)
                        | (0x2620, 0x4f, 0x8000)
                        | (0x3fff, 0..=0xfff, _)
                )
        }
    }
}
pub(super) fn endpoints(addresses: Vec<SocketAddr>) -> DriverResult<Vec<SocketAddr>> {
    if addresses.is_empty()
        || addresses.len() > 64
        || addresses.iter().any(|a| a.port() != 443 || !public(a.ip()))
    {
        return Err(denied());
    }
    Ok(addresses)
}
pub(in crate::model_chat) fn resolve(host: &str) -> DriverResult<Vec<SocketAddr>> {
    // Use an absolute DNS name, never a workstation search suffix.
    let dns = format!("{host}.");
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    std::thread::Builder::new()
        .spawn(move || {
            let _ = tx.send(
                (dns.as_str(), 443)
                    .to_socket_addrs()
                    .map(|a| a.collect::<Vec<_>>()),
            );
        })
        .map_err(|_| unavailable())?;
    let addrs = rx
        .recv_timeout(Duration::from_secs(6))
        .map_err(|_| unavailable())?
        .map_err(|_| unavailable())?;
    endpoints(addrs)
}
impl Reader for Https {
    fn fetch(&self, target: &Target) -> DriverResult<Document> {
        let url = &target.0;
        let host = url.host_str().ok_or_else(denied)?;
        let endpoints = resolve(host)?;
        let mut resp = Client::builder()
            .no_proxy()
            .https_only(true)
            .redirect(Redirect::none())
            .referer(false)
            .user_agent("Anjian/1.0 (https://github.com/limushu/new_hm)")
            .timeout(Duration::from_secs(18))
            .connect_timeout(Duration::from_secs(8))
            .resolve_to_addrs(host, &endpoints)
            .build()
            .map_err(|_| unavailable())?
            .get(url.clone())
            .header("Accept", "text/html, text/plain, application/xhtml+xml")
            .header("Accept-Encoding", "identity")
            .send()
            .map_err(|_| unavailable())?;
        if !resp.remote_addr().is_some_and(|ip| endpoints.contains(&ip)) {
            return Err(denied());
        }
        if resp.status().is_redirection() {
            return Err(err("agent_web_redirect"));
        }
        if resp.status() != reqwest::StatusCode::OK {
            return Err(unavailable());
        }
        if resp.content_length().is_some_and(|n| n > MAX_BYTES) {
            return Err(err("agent_source_budget"));
        }
        let encoding = resp.headers().get(CONTENT_ENCODING);
        if encoding.is_some_and(|v| v != "identity") {
            return Err(err("agent_source_format"));
        }
        let kind = resp
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|s| s.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();
        let mut raw = vec![];
        resp.by_ref()
            .take(MAX_BYTES + 1)
            .read_to_end(&mut raw)
            .map_err(|_| unavailable())?;
        decode(&kind, &raw)
    }
}
pub(super) fn decode(content_type: &str, data: &[u8]) -> DriverResult<Document> {
    let invalid = || err("agent_source_format");
    if data.len() as u64 > MAX_BYTES {
        return Err(err("agent_source_budget"));
    }
    let mut types = content_type.split(';').map(str::trim);
    let mime = types.next().unwrap_or_default();
    if types.filter_map(|s| s.split_once('=')).any(|(k, v)| {
        k.trim() == "charset"
            && !matches!(v.trim().trim_matches('"'), "utf-8" | "utf8" | "us-ascii")
    }) {
        return Err(invalid());
    }
    let text = std::str::from_utf8(data)
        .map_err(|_| invalid())?
        .trim_start_matches('\u{feff}');
    if text.contains('\0') {
        return Err(invalid());
    }
    let body = match mime {
        "text/html" | "application/xhtml+xml" => plain_html(text)?,
        "text/plain" => text.to_owned(),
        _ => return Err(invalid()),
    };
    Ok(Document {
        body,
        received: chrono::Utc::now().timestamp(),
    })
}
