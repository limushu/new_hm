//! Tencent iLink's personal bot pairing and text transport. Secrets stay in the device vault.
use super::identity::Vault;
use base64::{engine::general_purpose::STANDARD, Engine};
use hm_application::automations::personal::{
    Pairing, PersonalInboxDriver, PersonalMessageDriver, SendResult,
};
use reqwest::{
    blocking::{Client, RequestBuilder},
    Url,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    io::Read,
    sync::Mutex,
    time::{Duration, Instant},
};
use uuid::Uuid;

const HOME: &str = "https://ilinkai.weixin.qq.com";
const VERSION: &str = concat!("3.0.1/anjian-", env!("CARGO_PKG_VERSION"));
const AGENT: &str = concat!("Anjian/", env!("CARGO_PKG_VERSION"));
const SERVICE: &str = "personal_wechat_network";
const INVALID: &str = "personal_wechat_protocol";
#[derive(Clone)]
struct Challenge {
    id: String,
    owner: String,
    code: String,
    origin: String,
    expires: Instant,
}
#[derive(Serialize, Deserialize)]
struct Session {
    token: String,
    peer: String,
    bot: String,
    origin: String,
    cursor: String,
    context: Option<String>,
    #[serde(default)]
    reconnect: bool,
}
pub struct Wechat {
    vault: Vault,
    challenge: Mutex<Option<Challenge>>,
    session_lock: Mutex<()>,
}
fn field<'a>(v: &'a Value, k: &str) -> Result<&'a str, String> {
    v[k].as_str()
        .filter(|s| !s.is_empty() && s.len() <= 16384)
        .ok_or_else(|| INVALID.into())
}
fn trusted_url(text: &str) -> Result<Url, String> {
    let u = Url::parse(text).map_err(|_| INVALID.to_string())?;
    if u.scheme() != "https"
        || !u.username().is_empty()
        || u.password().is_some()
        || u.port().is_some()
        || !u.host_str().is_some_and(|h| h.ends_with(".weixin.qq.com"))
    {
        return Err(INVALID.into());
    }
    Ok(u)
}
fn origin(text: &str) -> Result<String, String> {
    let u = trusted_url(text)?;
    if u.path() != "/" || u.query().is_some() || u.fragment().is_some() {
        return Err(INVALID.into());
    }
    Ok(u.origin().ascii_serialization())
}
fn client() -> Result<Client, String> {
    Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(37))
        .build()
        .map_err(|_| SERVICE.into())
}
fn headers(req: RequestBuilder) -> RequestBuilder {
    req.header("iLink-App-Id", "bot")
        .header("iLink-App-ClientVersion", "196609")
}
fn post(
    origin: &str,
    path: &str,
    token: Option<&str>,
    body: &Value,
) -> Result<RequestBuilder, String> {
    let n = Uuid::new_v4().as_fields().0;
    let mut req = headers(client()?.post(format!("{origin}/ilink/bot/{path}")))
        .header("AuthorizationType", "ilink_bot_token")
        .header("X-WECHAT-UIN", STANDARD.encode(n.to_string()))
        .json(body);
    if let Some(token) = token {
        req = req.bearer_auth(token)
    }
    Ok(req)
}
fn read(req: RequestBuilder) -> Result<Value, String> {
    let response = req
        .send()
        .and_then(|r| r.error_for_status())
        .map_err(|_| SERVICE.to_string())?;
    let mut bytes = Vec::new();
    response
        .take(1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| SERVICE.to_string())?;
    if bytes.len() > 1024 * 1024 {
        return Err(INVALID.into());
    }
    serde_json::from_slice(&bytes).map_err(|_| INVALID.into())
}
fn base() -> Value {
    json!({"channel_version":VERSION,"bot_agent":AGENT})
}
fn outcome(v: &Value, acknowledged: bool) -> SendResult {
    let code = v["errcode"]
        .as_i64()
        .filter(|v| *v != 0)
        .or_else(|| v["ret"].as_i64());
    match code {
        Some(0) => SendResult::Accepted,
        Some(-2) => SendResult::Activate,
        Some(-14) => SendResult::Reconnect,
        Some(_) => SendResult::Failed,
        None if acknowledged && v["errmsg"].as_str().is_none_or(str::is_empty) => {
            SendResult::Accepted
        }
        None => SendResult::Unconfirmed,
    }
}
fn send_outcome(v: &Value) -> SendResult {
    // Some supported responses only carry the positive server-assigned message ID.
    let id = &v["message_id"];
    let acknowledged = id
        .as_u64()
        .or_else(|| id.as_str()?.parse().ok())
        .is_some_and(|id| id > 0);
    outcome(v, acknowledged)
}
fn owner_context<'a>(messages: &'a Value, session: &Session) -> Option<&'a str> {
    messages
        .as_array()?
        .iter()
        .rev()
        .filter(|msg| {
            msg["message_type"].as_i64() == Some(1)
                && msg["from_user_id"].as_str() == Some(&session.peer)
                && msg["group_id"].as_str().is_none_or(str::is_empty)
                && msg["to_user_id"]
                    .as_str()
                    .is_none_or(|s| s.is_empty() || s == session.bot)
        })
        .find_map(|msg| field(msg, "context_token").ok())
}
impl Wechat {
    pub fn new(vault: Vault) -> Self {
        Self {
            vault,
            challenge: Mutex::new(None),
            session_lock: Mutex::new(()),
        }
    }
    fn key(binding: &str) -> String {
        format!("personal-wechat/{binding}")
    }
    fn session(&self, binding: &str) -> Result<Session, String> {
        let raw = self
            .vault
            .load(&Self::key(binding))
            .map_err(|e| e.code)?
            .ok_or("personal_wechat_reconnect")?;
        serde_json::from_str(&raw).map_err(|_| INVALID.into())
    }
    fn save(&self, binding: &str, s: &Session) -> Result<(), String> {
        self.vault
            .save(
                &Self::key(binding),
                Some(&serde_json::to_string(s).map_err(|_| INVALID.to_string())?),
            )
            .map_err(|e| e.code)
    }
    fn invalidate_context(
        &self,
        binding: &str,
        previous: &Session,
        reconnect: bool,
    ) -> Result<(), String> {
        let _lock = self.session_lock.lock().map_err(|_| SERVICE.to_string())?;
        let mut s = self.session(binding)?;
        if reconnect || (s.context.is_some() && s.context == previous.context) {
            s.context = None;
            s.reconnect = reconnect;
            self.save(binding, &s)?;
        }
        Ok(())
    }
}
impl PersonalInboxDriver for Wechat {
    fn start(&self, owner: &str) -> Result<Pairing, String> {
        let id = Uuid::new_v4().to_string();
        *self.challenge.lock().map_err(|_| SERVICE.to_string())? = Some(Challenge {
            id: id.clone(),
            owner: owner.into(),
            code: String::new(),
            origin: HOME.into(),
            expires: Instant::now() + Duration::from_secs(480),
        });
        let body = read(post(
            HOME,
            "get_bot_qrcode?bot_type=3",
            None,
            &json!({"local_token_list":[]}),
        )?)?;
        let content = field(&body, "qrcode_img_content")?.to_string();
        trusted_url(&content)?;
        let mut pending = self.challenge.lock().map_err(|_| SERVICE.to_string())?;
        let Some(c) = pending.as_mut().filter(|c| c.id == id) else {
            return Ok(Pairing::Expired);
        };
        c.code = field(&body, "qrcode")?.into();
        Ok(Pairing::Scan { id, content })
    }
    fn poll(
        &self,
        owner: &str,
        id: &str,
        pin: Option<&str>,
    ) -> Result<(Pairing, Option<Uuid>), String> {
        let current = self
            .challenge
            .lock()
            .map_err(|_| SERVICE.to_string())?
            .clone();
        let Some(c) =
            current.filter(|c| c.id == id && c.owner == owner && Instant::now() < c.expires)
        else {
            return Ok((Pairing::Expired, None));
        };
        let mut u = trusted_url(&format!("{}/ilink/bot/get_qrcode_status", c.origin))?;
        u.query_pairs_mut().append_pair("qrcode", &c.code);
        if let Some(p) = pin {
            if p.is_empty() || p.len() > 12 || !p.bytes().all(|b| b.is_ascii_digit()) {
                return Err("personal_wechat_pin".into());
            }
            u.query_pairs_mut().append_pair("verify_code", p);
        }
        let body = read(headers(client()?.get(u)))?;
        let mut pending = self.challenge.lock().map_err(|_| SERVICE.to_string())?;
        let Some(current) = pending
            .as_mut()
            .filter(|item| item.id == id && Instant::now() < item.expires)
        else {
            return Ok((Pairing::Expired, None));
        };
        let stage = match field(&body, "status")? {
            "wait" => Pairing::Waiting,
            "scaned" => Pairing::Scanned,
            status if status.contains("need_verifycode") => Pairing::Pin,
            "scaned_but_redirect" => {
                current.origin = origin(&format!("https://{}", field(&body, "redirect_host")?))?;
                Pairing::Scanned
            }
            "expired" | "verify_code_blocked" | "binded_redirect" => {
                *pending = None;
                Pairing::Expired
            }
            "confirmed" => {
                let session = Session {
                    token: field(&body, "bot_token")?.into(),
                    peer: field(&body, "ilink_user_id")?.into(),
                    bot: field(&body, "ilink_bot_id")?.into(),
                    origin: origin(
                        body["baseurl"]
                            .as_str()
                            .filter(|s| !s.is_empty())
                            .unwrap_or(&c.origin),
                    )?,
                    cursor: String::new(),
                    context: None,
                    reconnect: false,
                };
                let binding = Uuid::new_v4();
                self.save(&binding.to_string(), &session)?;
                *pending = None;
                return Ok((Pairing::Connected, Some(binding)));
            }
            _ => return Err(INVALID.into()),
        };
        Ok((stage, None))
    }
    fn cancel(&self, id: &str) {
        if let Ok(mut guard) = self.challenge.lock() {
            if guard.as_ref().is_some_and(|c| c.id == id) {
                *guard = None
            }
        }
    }
    fn active(&self, binding: &str) -> Result<bool, String> {
        Ok(self.session(binding)?.context.is_some())
    }
    fn refresh(&self, binding: &str) -> Result<bool, String> {
        let snapshot = self.session(binding)?;
        if snapshot.reconnect {
            return Err("personal_wechat_reconnect".into());
        }
        let request = json!({"get_updates_buf":snapshot.cursor,"base_info":base()});
        let body = read(post(
            &snapshot.origin,
            "getupdates",
            Some(&snapshot.token),
            &request,
        )?)?;
        let update = body["msgs"].is_array() && body["get_updates_buf"].is_string();
        match outcome(&body, update) {
            SendResult::Accepted => {}
            SendResult::Reconnect => {
                self.invalidate_context(binding, &snapshot, true)?;
                return Err("personal_wechat_reconnect".into());
            }
            _ => return Err(SERVICE.into()),
        }
        let _lock = self.session_lock.lock().map_err(|_| SERVICE.to_string())?;
        let mut current = self.session(binding)?;
        if current.cursor != snapshot.cursor {
            return Ok(false);
        }
        let new_context = owner_context(&body["msgs"], &snapshot);
        let mut changed = false;
        if let Some(cursor) = body["get_updates_buf"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 65536 && *s != current.cursor)
        {
            current.cursor = cursor.into();
            changed = true;
        }
        if let Some(token) = new_context {
            current.context = Some(token.into());
            changed = true;
        }
        if changed {
            self.save(binding, &current)?
        }
        Ok(new_context.is_some())
    }
    fn forget(&self, binding: &str) -> Result<(), String> {
        let _lock = self.session_lock.lock().map_err(|_| SERVICE.to_string())?;
        self.vault
            .save(&Self::key(binding), None)
            .map_err(|e| e.code)
    }
}
impl PersonalMessageDriver for Wechat {
    fn send_to_self(&self, binding: &str, id: &str, text: &str) -> SendResult {
        let Ok(s) = self.session(binding) else {
            return SendResult::Reconnect;
        };
        if s.reconnect {
            return SendResult::Reconnect;
        }
        let Some(token) = &s.context else {
            return SendResult::Activate;
        };
        let msg = json!({"from_user_id":"","to_user_id":s.peer,"client_id":id,"message_type":2,
            "message_state":2,"context_token":token,"item_list":[{"type":1,"text_item":{"text":text}}]});
        let request = post(
            &s.origin,
            "sendmessage",
            Some(&s.token),
            &json!({"msg":msg,"base_info":base()}),
        );
        let result = match request.and_then(read) {
            Ok(body) => send_outcome(&body),
            Err(_) => SendResult::Unconfirmed,
        };
        if matches!(result, SendResult::Activate | SendResult::Reconnect) {
            let _ = self.invalidate_context(binding, &s, result == SendResult::Reconnect);
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn personal_wechat_context_and_credentials_stay_bound_to_the_scanner() {
        let dir = tempfile::tempdir().unwrap();
        let driver = Wechat::new(Vault(dir.path().into()));
        let session = Session {
            token: "fixture-secret".into(),
            peer: "owner".into(),
            bot: "bot".into(),
            origin: HOME.into(),
            cursor: String::new(),
            context: None,
            reconnect: false,
        };
        driver.save("test", &session).unwrap();
        let bytes = std::fs::read(
            std::fs::read_dir(dir.path())
                .unwrap()
                .next()
                .unwrap()
                .unwrap()
                .path(),
        )
        .unwrap();
        assert!(!bytes
            .windows(session.token.len())
            .any(|w| w == session.token.as_bytes()));
        assert!(!driver.active("test").unwrap());
        let msg = |from: &str, to: &str, kind: i32, group: &str, t: &str| json!({"from_user_id":from,"to_user_id":to,"message_type":kind,"group_id":group,"context_token":t});
        let messages = json!([
            msg("owner", "bot", 1, "", "mine"),
            msg("other", "bot", 1, "", "alien"),
            msg("owner", "bot", 1, "group", "group"),
            msg("owner", "bot", 2, "", "outbound"),
            msg("owner", "another", 1, "", "another")
        ]);
        assert_eq!(owner_context(&messages, &session), Some("mine"));
        assert_eq!(send_outcome(&json!({"ret":0})), SendResult::Accepted);
        assert_eq!(
            send_outcome(&json!({"message_id":"6847400000000000100"})),
            SendResult::Accepted
        );
        assert_eq!(
            send_outcome(&json!({"ret":0,"errcode":-14})),
            SendResult::Reconnect
        );
        assert_eq!(
            send_outcome(&json!({"ret":-2,"message_id":55})),
            SendResult::Activate
        );
        assert_eq!(
            send_outcome(&json!({"errmsg":"ok"})),
            SendResult::Unconfirmed
        );
        assert_eq!(
            send_outcome(&json!({"message_id":"0"})),
            SendResult::Unconfirmed
        );
        assert!(origin("https://ilinkai.weixin.qq.com.invalid").is_err());
        assert!(origin("https://user@ilinkai.weixin.qq.com").is_err());
        driver.forget("test").unwrap();
        assert!(driver.session("test").is_err());
    }
    #[test]
    #[ignore = "requests an ephemeral self-pairing QR from the live WeChat service"]
    fn personal_wechat_live_pairing_handshake() {
        let dir = tempfile::tempdir().unwrap();
        let driver = Wechat::new(Vault(dir.path().into()));
        let Pairing::Scan { id, content } = driver.start("local").unwrap() else {
            panic!("expected a real QR")
        };
        assert!(trusted_url(&content).is_ok());
        assert!(matches!(
            driver.poll("different", &id, None).unwrap().0,
            Pairing::Expired
        ));
        let (stage, binding) = driver.poll("local", &id, None).unwrap();
        assert!(matches!(stage, Pairing::Waiting));
        assert!(binding.is_none());
        driver.cancel(&id);
        assert!(matches!(
            driver.poll("local", &id, None).unwrap().0,
            Pairing::Expired
        ));
    }
}

#[cfg(test)]
mod delivery_tests;
