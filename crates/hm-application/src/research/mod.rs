//! User-initiated MCP calls to the explicitly configured Zhihe employee.
//! No workspace access, automatic tool execution, roots, sampling, or filesystem.
mod service;
#[cfg(test)]
mod transport_tests;
use hm_runtime::platform::{DriverError, DriverResult};
use reqwest::{
    blocking::{Client, Response},
    header::HeaderValue,
    Url,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
pub use service::{ResearchService, Status};
use std::{
    io::{BufRead, BufReader, Read},
    time::Duration,
};

pub const WEB_HOME: &str = "https://www.zhiexa.com/agents/home";
pub fn web_link(raw: &str) -> DriverResult<String> {
    let u = Url::parse(raw.trim()).map_err(|_| error("research_link_invalid"))?;
    if raw.len() > 4096
        || u.scheme() != "https"
        || !matches!(
            u.host_str(),
            Some("www.zhiexa.com" | "zhiexa.com" | "skill.zhiexa.com")
        )
        || !u.username().is_empty()
        || u.password().is_some()
        || u.port().is_some()
        || u.query_pairs().any(|(k, _)| {
            matches!(
                k.to_ascii_lowercase().as_str(),
                "token" | "access_token" | "auth" | "code" | "api_key"
            )
        })
    {
        return Err(error("research_link_invalid"));
    }
    Ok(u.to_string())
}
fn error(s: &str) -> DriverError {
    DriverError::invalid_state(s)
}
const VERSIONS: [&str; 3] = ["2025-11-25", "2025-06-18", "2025-03-26"];
const LIMIT: u64 = 2 * 1024 * 1024;
#[derive(Serialize, Deserialize)]
pub struct ConnectionConfig {
    endpoint: String,
    token: String,
}
impl ConnectionConfig {
    pub fn new(endpoint: &str, token: &str) -> DriverResult<Self> {
        let u = Url::parse(endpoint.trim()).map_err(|_| error("research_endpoint_invalid"))?;
        if u.scheme() != "https"
            || !u
                .host_str()
                .is_some_and(|h| h == "zhiexa.com" || h.ends_with(".zhiexa.com"))
            || u.port().is_some()
            || !u.username().is_empty()
            || u.password().is_some()
            || u.query().is_some()
            || u.fragment().is_some()
        {
            return Err(error("research_endpoint_invalid"));
        }
        let t = token.trim().strip_prefix("Bearer ").unwrap_or(token.trim());
        if t.is_empty() || t.len() > 8192 || !t.bytes().all(|b| b.is_ascii_graphic()) {
            return Err(error("research_token_invalid"));
        }
        Ok(Self {
            endpoint: u.to_string(),
            token: t.into(),
        })
    }
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tool {
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub input_schema: Value,
}
#[derive(Serialize)]
pub struct Catalog {
    pub connection: String,
    pub tools: Vec<Tool>,
}
pub struct Session {
    client: Client,
    config: ConnectionConfig,
    version: String,
    sid: Option<HeaderValue>,
    seq: u64,
    tools: Vec<Tool>,
    id: String,
}
fn match_response(v: Value, id: u64) -> DriverResult<Option<Value>> {
    if v["jsonrpc"] != "2.0" {
        return Err(error("research_protocol_invalid"));
    }
    if v["id"].as_u64() != Some(id) {
        return Ok(None);
    }
    if v.get("error").is_some() {
        return Err(error("research_remote_error"));
    }
    Ok(Some(
        v.get("result")
            .cloned()
            .ok_or_else(|| error("research_protocol_invalid"))?,
    ))
}
fn read_result(r: Response, id: u64) -> DriverResult<Value> {
    let sse = r
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|s| s.starts_with("text/event-stream"));
    read_message(r, sse, id)
}
fn read_message(reader: impl Read, sse: bool, id: u64) -> DriverResult<Value> {
    let mut limited = reader.take(LIMIT + 1);
    let invalid = || error("research_protocol_invalid");
    if !sse {
        let mut b = Vec::new();
        limited
            .read_to_end(&mut b)
            .map_err(|_| error("research_interrupted"))?;
        if b.len() as u64 > LIMIT {
            return Err(invalid());
        }
        return match_response(serde_json::from_slice(&b).map_err(|_| invalid())?, id)?
            .ok_or_else(invalid);
    }
    let mut reader = BufReader::new(limited);
    let mut data = String::new();
    let mut size = 0;
    loop {
        let mut line = String::new();
        let n = reader
            .read_line(&mut line)
            .map_err(|_| error("research_interrupted"))?;
        size += n;
        if size as u64 > LIMIT {
            return Err(invalid());
        }
        let line = line.trim_end_matches(['\r', '\n']);
        if line.is_empty() && !data.is_empty() {
            let v = serde_json::from_str(&data).map_err(|_| invalid())?;
            data.clear();
            if let Some(out) = match_response(v, id)? {
                return Ok(out);
            }
        } else if let Some(s) = line.strip_prefix("data:") {
            data.push_str(s.strip_prefix(' ').unwrap_or(s));
            data.push('\n')
        }
        if n == 0 {
            return Err(error("research_interrupted"));
        }
    }
}
impl Session {
    pub fn open(config: ConnectionConfig) -> DriverResult<Self> {
        Self::handshake(ConnectionConfig::new(&config.endpoint, &config.token)?)
    }
    fn handshake(config: ConnectionConfig) -> DriverResult<Self> {
        let client = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(150))
            .build()
            .map_err(|_| error("research_offline"))?;
        let mut s = Self {
            client,
            config,
            version: String::new(),
            sid: None,
            seq: 0,
            tools: vec![],
            id: uuid::Uuid::new_v4().to_string(),
        };
        let hello=s.rpc("initialize",json!({"protocolVersion":VERSIONS[0],"capabilities":{},"clientInfo":{"name":"anjian","version":env!("CARGO_PKG_VERSION")}}))?;
        s.version = hello["protocolVersion"]
            .as_str()
            .filter(|v| VERSIONS.contains(v))
            .ok_or_else(|| error("research_protocol_invalid"))?
            .into();
        if !hello["capabilities"]["tools"].is_object() {
            return Err(error("research_no_tools"));
        }
        s.send(json!({"jsonrpc":"2.0","method":"notifications/initialized"}))?;
        let mut params = json!({});
        for _ in 0..16 {
            let list = s.rpc("tools/list", params)?;
            let tools: Vec<Tool> = serde_json::from_value(list["tools"].clone())
                .map_err(|_| error("research_protocol_invalid"))?;
            for t in tools {
                if s.tools.len() >= 128
                    || t.name.is_empty()
                    || t.name.len() > 128
                    || s.tools.iter().any(|old| old.name == t.name)
                    || t.input_schema.to_string().len() > 32768
                {
                    return Err(error("research_protocol_invalid"));
                }
                s.tools.push(t)
            }
            match list["nextCursor"].as_str().filter(|c| !c.is_empty()) {
                Some(c) => params = json!({"cursor":c}),
                None => {
                    if s.tools.is_empty() {
                        return Err(error("research_no_tools"));
                    }
                    return Ok(s);
                }
            }
        }
        Err(error("research_protocol_invalid"))
    }
    fn send(&mut self, msg: Value) -> DriverResult<Response> {
        let mut req = self
            .client
            .post(&self.config.endpoint)
            .bearer_auth(&self.config.token)
            .header("Accept", "application/json, text/event-stream");
        if !self.version.is_empty() {
            req = req.header("MCP-Protocol-Version", &self.version)
        }
        if let Some(sid) = &self.sid {
            req = req.header("Mcp-Session-Id", sid)
        }
        let r = req
            .json(&msg)
            .send()
            .map_err(|_| error("research_interrupted"))?;
        if !r.status().is_success() {
            return Err(error(match r.status().as_u16() {
                401 | 403 => "research_unauthorized",
                404 | 410 => "research_endpoint_expired",
                429 => "research_limited",
                _ => "research_remote_error",
            }));
        }
        if msg["method"] == "initialize" {
            self.sid = r.headers().get("mcp-session-id").cloned()
        }
        Ok(r)
    }
    fn rpc(&mut self, method: &str, params: Value) -> DriverResult<Value> {
        self.seq += 1;
        let id = self.seq;
        let response =
            self.send(json!({"jsonrpc":"2.0","method":method,"id":id,"params":params}))?;
        read_result(response, id)
    }
    pub fn catalog(&self) -> Catalog {
        Catalog {
            connection: self.id.clone(),
            tools: self.tools.clone(),
        }
    }
    pub fn call(&mut self, connection: &str, name: &str, args: Value) -> DriverResult<String> {
        if self.id != connection {
            return Err(error("research_endpoint_expired"));
        }
        if !args.is_object()
            || args.to_string().len() > 128 * 1024
            || !self.tools.iter().any(|t| t.name == name)
        {
            return Err(error("research_arguments_invalid"));
        }
        let v = self.rpc("tools/call", json!({"name":name,"arguments":args}))?;
        if v["isError"] == true {
            return Err(error("research_remote_error"));
        }
        let mut text = vec![];
        if let Some(parts) = v["content"].as_array() {
            for p in parts {
                if p["type"] == "text" {
                    if let Some(s) = p["text"].as_str() {
                        text.push(s.to_string())
                    }
                }
            }
        }
        if let Some(s) = v.get("structuredContent") {
            let formatted =
                serde_json::to_string_pretty(s).map_err(|_| error("research_protocol_invalid"))?;
            if !text.contains(&formatted) {
                text.push(formatted)
            }
        }
        if text.is_empty() {
            return Err(error("research_no_text"));
        }
        Ok(text.join("\n\n"))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restrict_endpoint_and_token() {
        for url in [
            "https://notzhiexa.com/mcp",
            "https://localhost/mcp",
            "https://zhiexa.com.evil.invalid",
            "https://a@zhiexa.com/",
            "https://zhiexa.com/mcp?t=key",
            "http://skill.zhiexa.com",
        ] {
            assert!(ConnectionConfig::new(url, "ok").is_err())
        }
        assert!(ConnectionConfig::new("https://skill.zhiexa.com/mcp", "Bearer ok").is_ok());
        assert!(ConnectionConfig::new("https://skill.zhiexa.com/mcp", "a\nb").is_err())
    }
    #[test]
    fn streaming_filters_notifications_and_stops_at_result() {
        let data=b"event: message\r\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\"}\r\n\r\ndata: {\"jsonrpc\":\"2.0\",\"id\":4,\"result\":{\"ok\":true}}\n\n";
        assert_eq!(
            read_message(data.as_slice(), true, 4).unwrap(),
            json!({"ok":true})
        );
        assert!(read_message(data.as_slice(), true, 2).is_err())
    }
}
