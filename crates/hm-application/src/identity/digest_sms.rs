use super::{failure, IdentityService};
use crate::automations::{DeliveryState, DigestSmsDriver, PendingSms};
use hm_runtime::platform::DriverResult;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

#[derive(Deserialize, Serialize)]
pub struct VerifiedRecipient {
    pub binding: Uuid,
    pub masked: String,
}

pub struct MainlandPhone(String);
impl std::str::FromStr for MainlandPhone {
    type Err = hm_runtime::platform::DriverError;
    fn from_str(phone: &str) -> DriverResult<Self> {
        let number = phone.strip_prefix("+86").unwrap_or(phone);
        if number.len() != 11
            || !number.bytes().all(|c| c.is_ascii_digit())
            || !number.starts_with('1')
            || !(b'3'..=b'9').contains(&number.as_bytes()[1])
        {
            return Err(failure("sms_invalid_phone"));
        }
        Ok(Self(format!("+86{number}")))
    }
}

impl TryFrom<&str> for MainlandPhone {
    type Error = <Self as std::str::FromStr>::Err;
    fn try_from(phone: &str) -> DriverResult<Self> {
        phone.parse()
    }
}

impl IdentityService {
    fn sms_request(&self, expected: Option<&str>, body: Value) -> DriverResult<(String, Value)> {
        let session = self.session()?.ok_or_else(|| failure("sms_sign_in"))?;
        if expected.is_some_and(|id| id != session.user_id) {
            return Err(failure("sms_account_changed"));
        }
        // The endpoint verifies this bearer independently and derives the account from it.
        let response = self.backend.request(
            "POST",
            "/functions/v1/digest-sms",
            Some(&session.access_token),
            Some(body),
        )?;
        if response.status != 200 {
            return Err(failure(match response.body["code"].as_str() {
                Some("sms_rate_limit") => "sms_rate_limit",
                Some("sms_invalid_code") => "sms_invalid_code",
                Some("sms_code_failed") => "sms_code_failed",
                Some("sms_sign_in") => "sms_sign_in",
                Some("sms_not_configured") => "sms_not_configured",
                Some("sms_invalid_request") => "sms_invalid_request",
                _ if response.status == 404 => "sms_not_configured",
                _ => "sms_unavailable",
            }));
        }
        Ok((session.user_id, response.body))
    }
    pub fn sms_challenge(&self, phone: &MainlandPhone) -> DriverResult<Uuid> {
        let (_, reply) = self.sms_request(None, json!({"action":"challenge","phone":phone.0}))?;
        serde_json::from_value(reply["challenge"].clone()).map_err(|_| failure("sms_unavailable"))
    }
    pub fn sms_verify(
        &self,
        challenge: Uuid,
        code: &str,
    ) -> DriverResult<(String, VerifiedRecipient)> {
        if code.len() != 6 || !code.bytes().all(|c| c.is_ascii_digit()) {
            return Err(failure("sms_invalid_code"));
        }
        let (owner, reply) = self.sms_request(
            None,
            json!({"action":"verify","challenge":challenge,"code":code}),
        )?;
        Ok((
            owner,
            serde_json::from_value(reply).map_err(|_| failure("sms_unavailable"))?,
        ))
    }
    pub fn sms_unlink(&self, owner: &str, binding: &str) -> DriverResult<()> {
        let (_, reply) =
            self.sms_request(Some(owner), json!({"action":"unlink","binding":binding}))?;
        if reply["removed"] != true {
            return Err(failure("sms_unavailable"));
        }
        Ok(())
    }
}
impl DigestSmsDriver for IdentityService {
    fn deliver(&self, message: &PendingSms, receipt_only: bool) -> Result<DeliveryState, String> {
        let mut body = json!({"action":if receipt_only {"receipt"} else {"submit"},"day":message.day,"binding":message.binding});
        if !receipt_only {
            body["counts"] = json!(message.counts);
        }
        let (_, reply) = self
            .sms_request(Some(&message.owner), body)
            .map_err(|e| e.code)?;
        serde_json::from_value(reply["state"].clone()).map_err(|_| "sms_unavailable".into())
    }
}

#[cfg(test)]
mod tests {
    use super::MainlandPhone;

    #[test]
    fn phone_inputs_share_one_parser() {
        for input in ["13900000000", "+8613900000000"] {
            let parsed = input.parse::<MainlandPhone>().unwrap();
            assert_eq!(parsed.0, "+8613900000000");
            assert_eq!(MainlandPhone::try_from(input).unwrap().0, parsed.0);
        }
        for input in [
            "+861390000000",
            "12900000000",
            "13900000000 ",
            "+861390000000a",
        ] {
            let err = input.parse::<MainlandPhone>().err().unwrap();
            assert_eq!(err.code, "sms_invalid_phone");
            assert_eq!(MainlandPhone::try_from(input).err().unwrap().code, err.code);
        }
    }
}
