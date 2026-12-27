//! HTTP adapter for the model list and compatible event streams.
use super::{error, profiles::local, DriverResult, ModelTransport, LIMIT};
use serde_json::Value;
use std::{io::Read, time::Duration};
use url::Url;

pub struct ModelHttp;

fn check_status(status: reqwest::StatusCode) -> DriverResult<()> {
    if status.is_success() {
        return Ok(());
    }
    Err(error(match status.as_u16() {
        401 | 403 => "research_unauthorized",
        402 | 429 => "research_limited",
        400 | 404 | 415 => "research_model_invalid",
        _ => "research_remote_error",
    }))
}

impl ModelTransport for ModelHttp {
    fn models(&self, base: &Url, token: &str) -> DriverResult<Value> {
        let mut client = reqwest::blocking::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(150));
        if local(base) {
            client = client.no_proxy();
        }
        let url = base
            .join("models")
            .map_err(|_| error("research_model_endpoint_invalid"))?;
        let mut request = client
            .build()
            .map_err(|_| error("research_offline"))?
            .get(url);
        if !token.is_empty() {
            request = request.bearer_auth(token);
        }
        let response = request.send().map_err(|_| error("research_offline"))?;
        check_status(response.status())?;
        let mut data = vec![];
        response
            .take(LIMIT + 1)
            .read_to_end(&mut data)
            .map_err(|_| error("research_interrupted"))?;
        if data.len() as u64 > LIMIT {
            return Err(error("research_protocol_invalid"));
        }
        serde_json::from_slice(&data).map_err(|_| error("research_protocol_invalid"))
    }

    async fn stream(
        &self,
        base: Url,
        token: &str,
        body: Value,
        mut consume: impl FnMut(&[u8]) -> DriverResult<bool> + Send,
    ) -> DriverResult<()> {
        let mut client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(180));
        if local(&base) {
            client = client.no_proxy();
        }
        let url = base
            .join("chat/completions")
            .map_err(|_| error("research_model_endpoint_invalid"))?;
        let mut request = client
            .build()
            .map_err(|_| error("research_offline"))?
            .post(url);
        if !token.is_empty() {
            request = request.bearer_auth(token);
        }
        let mut response = request.json(&body).send().await.map_err(|e| {
            if e.is_connect() {
                error("model_connect_failed")
            } else {
                error("research_interrupted")
            }
        })?;
        check_status(response.status())?;
        if !response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| {
                v.split(';')
                    .next()
                    .unwrap_or("")
                    .trim()
                    .eq_ignore_ascii_case("text/event-stream")
            })
        {
            return Err(error("research_protocol_invalid"));
        }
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
            if consume(&chunk)? {
                break;
            }
        }
        Ok(())
    }
}
