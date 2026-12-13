use super::{error, network, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use jsonwebtoken::{decode, decode_header, jwk::JwkSet, Algorithm, DecodingKey, Validation};
use reqwest::{Client, Response, Url};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{net::TcpListener, path::PathBuf, time::Duration};
use uuid::Uuid;

pub(super) const RESOURCE: &str = "https://api.openai.com/v1";
const ISSUER: &str = "https://auth.openai.com";
const TOKEN: &str = "https://auth.openai.com/api/accounts/oauth/token";
const NEW_CLIENT: &str = "dynamic_agent_client";
const PLAN_SCOPE: &str = "chatgpt.tokens.use.direct";

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Registration {
    pub client_id: String,
    pub subject: String,
    pub email: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Grant {
    pub access: String,
    pub refresh: String,
    pub expires_at: i64,
}
#[derive(Deserialize)]
struct Tokens {
    access_token: String,
    refresh_token: Option<String>,
    id_token: Option<String>,
    scope: Option<String>,
    token_type: String,
    expires_in: i64,
}
#[derive(Deserialize)]
struct Claims {
    sub: String,
    nonce: String,
    email: Option<String>,
}

pub(super) async fn read_json<T: DeserializeOwned>(mut res: Response) -> Result<T> {
    let mut bytes = Vec::new();
    while let Some(chunk) = res
        .chunk()
        .await
        .map_err(|_| error("chatgpt_proxy_failed"))?
    {
        if bytes.len() + chunk.len() > 2 * 1024 * 1024 {
            return Err(error("research_protocol_invalid"));
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| error("research_protocol_invalid"))
}
fn authorized(scope: &str) -> bool {
    scope.split_ascii_whitespace().any(|s| s == PLAN_SCOPE)
}
fn grant(tokens: Tokens, previous: Option<&Grant>) -> Result<Grant> {
    if !tokens.token_type.eq_ignore_ascii_case("bearer")
        || tokens.access_token.is_empty()
        || tokens.expires_in <= 0
    {
        return Err(error("chatgpt_auth_invalid"));
    }
    if !tokens
        .scope
        .as_deref()
        .map(authorized)
        .unwrap_or(previous.is_some())
    {
        return Err(error("chatgpt_consent"));
    }
    let refresh = tokens
        .refresh_token
        .or_else(|| previous.map(|g| g.refresh.clone()))
        .filter(|s| !s.is_empty())
        .ok_or_else(|| error("chatgpt_auth_invalid"))?;
    Ok(Grant {
        access: tokens.access_token,
        refresh,
        expires_at: chrono::Utc::now()
            .timestamp()
            .saturating_add(tokens.expires_in),
    })
}
fn random() -> String {
    let mut bytes = [0; 32];
    bytes[..16].copy_from_slice(Uuid::new_v4().as_bytes());
    bytes[16..].copy_from_slice(Uuid::new_v4().as_bytes());
    URL_SAFE_NO_PAD.encode(bytes)
}
fn issued(value: &str) -> bool {
    value.starts_with("oaiapp_")
        && value.len() > 7
        && value.len() <= 256
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
}
fn parse_callback(
    raw: &str,
    redirect: &Url,
    state: &str,
    registration: Option<&Registration>,
) -> Result<(String, String)> {
    let bad = || error("chatgpt_auth_invalid");
    let url = Url::parse(raw).map_err(|_| bad())?;
    if url.origin() != redirect.origin()
        || url.path() != redirect.path()
        || url.fragment().is_some()
    {
        return Err(bad());
    }
    let mut fields = std::collections::HashMap::new();
    for (k, v) in url.query_pairs() {
        if fields.insert(k, v).is_some() {
            return Err(bad());
        }
    }
    if fields.get("state").map(|s| s.as_ref()) != Some(state) {
        return Err(bad());
    }
    if let Some(e) = fields.get("error") {
        return Err(if e == "access_denied" {
            error("chatgpt_consent")
        } else {
            bad()
        });
    }
    let code = fields
        .get("code")
        .filter(|c| !c.is_empty())
        .ok_or_else(bad)?;
    let previous = registration.map(|r| r.client_id.as_str());
    let id = fields
        .get("client_id")
        .map(|s| s.as_ref())
        .or(previous)
        .filter(|s| issued(s))
        .ok_or_else(bad)?;
    if previous.is_some_and(|s| s != id) {
        return Err(bad());
    }
    Ok((id.into(), code.to_string()))
}
async fn token(client: &Client, fields: &[(&str, &str)]) -> Result<Tokens> {
    let res = client
        .post(TOKEN)
        .form(fields)
        .send()
        .await
        .map_err(|_| error("chatgpt_proxy_failed"))?;
    if !res.status().is_success() {
        return Err(error(match res.status().as_u16() {
            400 | 401 => "chatgpt_reauthorize",
            403 => "chatgpt_access_denied",
            429 => "research_limited",
            _ => "research_remote_error",
        }));
    }
    read_json(res).await
}
pub(super) async fn login(
    client: &Client,
    proxy: &Url,
    directory: PathBuf,
    host_id: &str,
    previous: Option<&Registration>,
) -> Result<(Registration, Grant)> {
    let listener =
        TcpListener::bind(("127.0.0.1", 0)).map_err(|_| error("identity_callback_port_busy"))?;
    let redirect = Url::parse(&format!("http://{}/auth/callback", listener.local_addr()?)).unwrap();
    let (state, nonce, verifier) = (random(), random(), random());
    let mut auth = Url::parse("https://auth.openai.com/api/accounts/authorize").unwrap();
    auth.query_pairs_mut().extend_pairs([
        ("client_id", previous.map_or(NEW_CLIENT, |p| &p.client_id)),
        ("ext_agent_host_id", host_id),
        ("response_type", "code"),
        ("redirect_uri", redirect.as_str()),
        (
            "scope",
            "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
        ),
        ("resource", RESOURCE),
        ("state", &state),
        ("nonce", &nonce),
        (
            "code_challenge",
            &URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes())),
        ),
        ("code_challenge_method", "S256"),
    ]);
    if let Some(prior) = previous {
        if let Some(email) = &prior.email {
            auth.query_pairs_mut().append_pair("login_hint", email);
        }
    } else {
        auth.query_pairs_mut()
            .append_pair("agent_name_hint", "案笺");
    }
    network::browser(&auth, proxy, directory)?;
    let expected = state.clone();
    let raw = tauri::async_runtime::spawn_blocking(move || {
        crate::platforms::receive_callback(listener, Duration::from_secs(300), Some(&expected))
    })
    .await
    .map_err(|_| error("chatgpt_auth_invalid"))??;
    let (id, code) = parse_callback(&raw, &redirect, &state, previous)?;
    let tokens = token(
        client,
        &[
            ("grant_type", "authorization_code"),
            ("client_id", &id),
            ("code", &code),
            ("code_verifier", &verifier),
            ("redirect_uri", redirect.as_str()),
            ("resource", RESOURCE),
        ],
    )
    .await?;
    let jwt = tokens
        .id_token
        .as_deref()
        .ok_or_else(|| error("chatgpt_auth_invalid"))?;
    let keys = client
        .get("https://auth.openai.com/.well-known/jwks.json")
        .send()
        .await
        .and_then(Response::error_for_status)
        .map_err(|_| error("chatgpt_proxy_failed"))?;
    let keys: JwkSet = read_json(keys).await?;
    let claims = verify(jwt, &keys, &id, &nonce)?;
    if previous.is_some_and(|r| r.subject != claims.sub) {
        return Err(error("chatgpt_auth_invalid"));
    }
    Ok((
        Registration {
            client_id: id,
            subject: claims.sub,
            email: claims.email,
        },
        grant(tokens, None)?,
    ))
}
fn verify(jwt: &str, keys: &JwkSet, id: &str, nonce: &str) -> Result<Claims> {
    let bad = || error("chatgpt_auth_invalid");
    let header = decode_header(jwt).map_err(|_| bad())?;
    if header.alg != Algorithm::RS256 {
        return Err(bad());
    }
    let key = keys.find(&header.kid.ok_or_else(bad)?).ok_or_else(bad)?;
    let mut checks = Validation::new(Algorithm::RS256);
    checks.set_required_spec_claims(&["iss", "aud", "exp", "sub"]);
    checks.set_issuer(&[ISSUER]);
    checks.set_audience(&[id]);
    checks.validate_nbf = true;
    let claims = decode::<Claims>(
        jwt,
        &DecodingKey::from_jwk(key).map_err(|_| bad())?,
        &checks,
    )
    .map_err(|_| bad())?
    .claims;
    if claims.sub.is_empty() || claims.nonce != nonce {
        return Err(bad());
    }
    Ok(claims)
}
pub(super) async fn refresh(client: &Client, id: &str, old: &Grant) -> Result<Grant> {
    let tokens = token(
        client,
        &[
            ("grant_type", "refresh_token"),
            ("client_id", id),
            ("refresh_token", &old.refresh),
            ("resource", RESOURCE),
        ],
    )
    .await?;
    grant(tokens, Some(old))
}
pub(super) async fn revoke(client: &Client, id: &str, grant: &Grant) -> Result<()> {
    client
        .post("https://auth.openai.com/api/accounts/oauth/revoke")
        .form(&[
            ("token", grant.refresh.as_str()),
            ("token_type_hint", "refresh_token"),
            ("client_id", id),
        ])
        .send()
        .await
        .and_then(Response::error_for_status)
        .map(|_| ())
        .map_err(|_| error("chatgpt_revoke_unconfirmed"))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn callbacks_bind_state_registration_and_return_location() {
        let redirect = Url::parse("http://127.0.0.1:1234/auth/callback").unwrap();
        let p = Registration {
            client_id: "oaiapp_a".into(),
            subject: "sub".into(),
            email: None,
        };
        let check = |q: &str| parse_callback(&format!("{redirect}?{q}"), &redirect, "ok", Some(&p));
        assert!(check("state=ok&code=123").is_ok());
        for q in [
            "state=wrong&code=123",
            "state=ok&code=123&client_id=oaiapp_b",
            "state=ok&state=ok&code=123",
            "state=ok&error=access_denied",
        ] {
            assert!(check(q).is_err());
        }
        assert!(parse_callback(
            &format!("{redirect}?state=ok&code=123"),
            &redirect,
            "ok",
            None
        )
        .is_err());
        assert!(parse_callback(
            "http://127.0.0.1:4321/auth/callback?state=ok&code=x",
            &redirect,
            "ok",
            Some(&p)
        )
        .is_err());
        assert!(!authorized("openid profile"));
    }
}
