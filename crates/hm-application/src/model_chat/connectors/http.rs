//! Stateless application adapter for MCP Streamable HTTP. A short-lived
//! transport session is bound to one origin, one resolver result, one use.
use super::*;
use reqwest::{
    blocking::{Client, Response},
    header::{ACCEPT, CONTENT_TYPE},
    StatusCode,
};
use std::{
    io::{BufRead, BufReader, Read},
    net::{IpAddr, Ipv4Addr, SocketAddr},
    time::{Duration, Instant},
};
use url::Url;

const VERSION: &str = "2025-11-25";
const LIMIT: u64 = 1024 * 1024;
pub struct StreamableHttp;
fn unavailable() -> DriverError {
    err("agent_connector_unavailable")
}
pub(super) fn endpoint(raw: &str) -> DriverResult<Url> {
    if raw.len() > 720
        || raw.contains(['?', '#', '@', '\\'])
        || raw.chars().any(char::is_whitespace)
    {
        return Err(invalid());
    }
    let url = Url::parse(raw).map_err(|_| invalid())?;
    if raw.starts_with("https://") {
        sources::web::Target::parse(raw).map_err(|_| invalid())?;
    } else if !(url.port().is_some_and(|p| p >= 1024)
        && raw == format!("http://127.0.0.1:{}/mcp", url.port().unwrap_or_default()))
    {
        return Err(invalid());
    }
    if url.as_str() != raw || url.path() == "/" {
        return Err(invalid());
    }
    Ok(url)
}
fn envelope(value: Value, id: &str) -> DriverResult<Option<Value>> {
    if value["jsonrpc"] != "2.0" {
        return Err(protocol());
    }
    if value.get("id").is_none()
        && value["method"]
            .as_str()
            .is_some_and(|s| s.starts_with("notifications/"))
    {
        return Ok(None);
    }
    if value["id"] != id || value.get("method").is_some() {
        return Err(protocol());
    }
    if value.get("error").is_some() {
        return Err(err("agent_connector_remote"));
    }
    let result = value
        .get("result")
        .filter(|v| v.is_object())
        .ok_or_else(protocol)?;
    Ok(Some(result.clone()))
}
fn decode(content: &str, data: impl Read, id: &str) -> DriverResult<Value> {
    let mut reader = BufReader::new(data.take(LIMIT + 1));
    let parse = |s: &str| serde_json::from_str(s).map_err(|_| protocol());
    match content
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "application/json" => {
            let mut body = String::new();
            reader
                .read_to_string(&mut body)
                .map_err(|_| unavailable())?;
            if body.len() as u64 > LIMIT {
                return Err(large());
            }
            envelope(parse(&body)?, id)?.ok_or_else(protocol)
        }
        "text/event-stream" => {
            let mut message = String::new();
            let mut line = String::new();
            let mut used = 0;
            loop {
                line.clear();
                let n = reader.read_line(&mut line).map_err(|_| unavailable())?;
                used += n as u64;
                if used > LIMIT {
                    return Err(large());
                }
                if n == 0 {
                    return Err(protocol());
                }
                let line = line.trim_end_matches(['\r', '\n']);
                if line.is_empty() && !message.is_empty() {
                    if let Some(result) = envelope(parse(&message)?, id)? {
                        return Ok(result);
                    }
                    message.clear();
                } else if let Some(value) = line.strip_prefix("data:") {
                    if !message.is_empty() {
                        message.push('\n')
                    }
                    message.push_str(value.strip_prefix(' ').unwrap_or(value));
                }
            }
        }
        _ => Err(protocol()),
    }
}
struct Session {
    client: Client,
    url: Url,
    addresses: Vec<SocketAddr>,
    id: Option<String>,
    version: Option<String>,
    deadline: Instant,
}
impl Session {
    fn new(m: &Manifest) -> DriverResult<Self> {
        let url = endpoint(&m.endpoint)?;
        let host = url.host_str().ok_or_else(invalid)?;
        let addresses = if url.scheme() == "https" {
            sources::web::resolve_public(host)?
        } else {
            vec![SocketAddr::new(
                IpAddr::V4(Ipv4Addr::LOCALHOST),
                url.port().ok_or_else(invalid)?,
            )]
        };
        let mut builder = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .referer(false)
            .retry(reqwest::retry::never())
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(15));
        if url.scheme() == "https" {
            builder = builder.https_only(true).resolve_to_addrs(host, &addresses);
        }
        Ok(Self {
            client: builder.build().map_err(|_| unavailable())?,
            url,
            addresses,
            id: None,
            version: None,
            deadline: Instant::now() + Duration::from_secs(45),
        })
    }
    fn post(&self, body: &Value) -> DriverResult<Response> {
        let remaining = self.deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(unavailable());
        }
        let mut req = self
            .client
            .post(self.url.clone())
            .timeout(remaining.min(Duration::from_secs(15)))
            .header(ACCEPT, "application/json, text/event-stream")
            .header("Accept-Encoding", "identity");
        if let Some(id) = &self.id {
            req = req.header("MCP-Session-Id", id)
        }
        if let Some(v) = &self.version {
            req = req.header("MCP-Protocol-Version", v)
        }
        let result = req.json(body).send().map_err(|_| unavailable())?;
        if !result
            .remote_addr()
            .is_some_and(|a| self.addresses.contains(&a))
        {
            return Err(denied());
        }
        if result.content_length().is_some_and(|n| n > LIMIT) {
            return Err(large());
        }
        match result.status() {
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Err(denied()),
            StatusCode::NOT_FOUND if self.id.is_some() => Err(changed()),
            StatusCode::OK | StatusCode::ACCEPTED => Ok(result),
            _ => Err(unavailable()),
        }
    }
    fn rpc(&mut self, method: &str, params: Value) -> DriverResult<Value> {
        let id = uuid();
        let response =
            self.post(&json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))?;
        if response.status() != StatusCode::OK {
            return Err(protocol());
        }
        if let Some(h) = response.headers().get("MCP-Session-Id") {
            let session = h.to_str().map_err(|_| protocol())?;
            if session.is_empty()
                || session.len() > 1024
                || !session.bytes().all(|c| c.is_ascii_graphic())
            {
                return Err(protocol());
            }
            if method == "initialize" {
                self.id = Some(session.into())
            } else if self.id.as_deref() != Some(session) {
                return Err(changed());
            }
        }
        let kind = response
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .ok_or_else(protocol)?
            .to_string();
        decode(&kind, response, &id)
    }
    fn list<T: serde::de::DeserializeOwned>(
        &mut self,
        kind: &str,
        limit: usize,
    ) -> DriverResult<Vec<T>> {
        let mut params = json!({});
        let mut seen = HashSet::new();
        let mut items = vec![];
        for _ in 0..8 {
            let page = self.rpc(&format!("{kind}/list"), params)?;
            for row in page[kind].as_array().ok_or_else(protocol)? {
                if items.len() >= limit {
                    return Err(large());
                }
                items.push(serde_json::from_value(row.clone()).map_err(|_| protocol())?);
            }
            if page.get("nextCursor").is_none() {
                return Ok(items);
            }
            let cursor = page["nextCursor"].as_str().ok_or_else(protocol)?;
            if cursor.is_empty() || cursor.len() > 2048 || !seen.insert(cursor.to_owned()) {
                return Err(protocol());
            }
            params = json!({"cursor":cursor});
        }
        Err(large())
    }
}

impl Session {
    fn catalog(&mut self) -> DriverResult<Catalog> {
        let hello=self.rpc("initialize",json!({
            "protocolVersion":VERSION,"capabilities":{},"clientInfo":{"name":"anjian","version":env!("CARGO_PKG_VERSION")}
        }))?;
        let version = hello["protocolVersion"].as_str().ok_or_else(protocol)?;
        if !matches!(version, "2025-11-25" | "2025-06-18" | "2025-03-26") {
            return Err(protocol());
        }
        self.version = Some(version.to_owned());
        let server = hello["serverInfo"]["name"].as_str().ok_or_else(protocol)?;
        let release = hello["serverInfo"]["version"]
            .as_str()
            .ok_or_else(protocol)?;
        let caps = hello["capabilities"].as_object().ok_or_else(protocol)?;
        let ack = self.post(&json!({"jsonrpc":"2.0","method":"notifications/initialized"}))?;
        if ack.status() != StatusCode::ACCEPTED {
            return Err(protocol());
        }
        let mut catalog = Catalog {
            server: server.into(),
            version: release.into(),
            protocol: version.into(),
            resources: if caps.get("resources").is_some_and(Value::is_object) {
                self.list("resources", 128)?
            } else {
                vec![]
            },
            tools: if caps.get("tools").is_some_and(Value::is_object) {
                self.list("tools", 64)?
            } else {
                vec![]
            },
        };
        catalog.check()?;
        catalog.resources.sort_by(|a, b| a.uri.cmp(&b.uri));
        catalog.tools.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(catalog)
    }
}
impl Drop for Session {
    fn drop(&mut self) {
        if let (Some(id), Some(v)) = (&self.id, &self.version) {
            // Sessions are ephemeral. Some servers refuse explicit termination.
            let _ = self
                .client
                .delete(self.url.clone())
                .header("MCP-Session-Id", id)
                .header("MCP-Protocol-Version", v)
                .timeout(Duration::from_secs(2))
                .send();
        }
    }
}

fn extract(response: Value, uri: Option<&str>) -> DriverResult<String> {
    if response["isError"] == true {
        return Err(err("agent_connector_remote"));
    }
    let kind = if uri.is_some() { "contents" } else { "content" };
    let mut blocks = vec![];
    for part in response[kind].as_array().ok_or_else(protocol)? {
        if let Some(expected) = uri {
            if part["uri"] != expected {
                return Err(changed());
            }
        } else if part["type"] != "text" {
            return Err(err("agent_connector_binary"));
        }
        let text = part["text"]
            .as_str()
            .ok_or_else(|| err("agent_connector_binary"))?;
        if text.contains('\0') {
            return Err(protocol());
        }
        blocks.push(text);
    }
    let mut result = blocks.join("\n");
    if uri.is_none() && response["structuredContent"].is_object() {
        let structured = response["structuredContent"].to_string();
        if !result.contains(&structured) {
            if !result.is_empty() {
                result.push('\n')
            }
            result.push_str(&structured);
        }
    }
    if result.trim().is_empty() {
        return Err(protocol());
    }
    Ok(result)
}

impl Driver for StreamableHttp {
    fn discover(&self, service: &Manifest) -> DriverResult<Catalog> {
        Session::new(service)?.catalog()
    }
    fn invoke(
        &self,
        service: &Manifest,
        expected: &Catalog,
        op: &Operation,
        verify: &dyn Fn() -> DriverResult<()>,
    ) -> DriverResult<String> {
        let mut session = Session::new(service)?;
        let remote = session.catalog()?;
        if remote != *expected {
            return Err(changed());
        }
        verify()?;
        match op {
            Operation::Read { uri } => {
                let value = session.rpc("resources/read", json!({"uri":uri}))?;
                extract(value, Some(uri))
            }
            Operation::Call { name, arguments } => {
                let value =
                    session.rpc("tools/call", json!({"name":name,"arguments":arguments}))?;
                extract(value, None)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn strict_addresses_and_envelopes() {
        for url in [
            "http://localhost:8100/mcp",
            "http://127.0.0.1:1234/admin",
            "http://127.0.0.1:80/mcp",
            "http://127.1:9999/mcp",
            "https://a.test/mcp",
            "https://internal.local/mcp",
            "https://user@foo.com/mcp",
            "https://example.com/mcp?access=abc",
            "file:///docs/mcp",
        ] {
            assert!(endpoint(url).is_err(), "{url}")
        }
        for url in ["http://127.0.0.1:8888/mcp", "https://example.com/api/mcp"] {
            assert!(endpoint(url).is_ok())
        }
        let ok = r#"{"jsonrpc":"2.0","id":"abc","result":{"hello":"你好"}}"#;
        assert_eq!(
            decode("application/json", ok.as_bytes(), "abc").unwrap()["hello"],
            "你好"
        );
        assert!(decode("application/json", ok.as_bytes(), "old").is_err());
        let stream=format!(": ping\r\n\r\ndata: {{\"jsonrpc\":\"2.0\",\"method\":\"notifications/message\"}}\n\ndata: {ok}\r\n\r\n");
        assert_eq!(
            decode("text/event-stream; charset=UTF-8", stream.as_bytes(), "abc").unwrap()["hello"],
            "你好"
        );
        assert!(decode(
            "application/json",
            vec![b' '; LIMIT as usize + 1].as_slice(),
            "abc"
        )
        .is_err());
        assert!(extract(json!({"contents":[{"uri":"b","text":"内容"}]}), Some("a")).is_err());
        assert!(extract(json!({"content":[{"type":"image","data":"raw"}]}), None).is_err());
    }
}
