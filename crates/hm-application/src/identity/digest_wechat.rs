use super::{failure, IdentityService};
use crate::automations::{
    CountSnapshot, DigestSubscriptionDriver, SubscriptionAction, SubscriptionSettings,
    SubscriptionStatus,
};
use hm_runtime::platform::DriverResult;
use serde_json::{json, Value};
impl IdentityService {
    pub fn digest_account(&self) -> DriverResult<String> {
        self.session()?
            .map(|s| s.user_id)
            .ok_or_else(|| failure("wechat_sign_in"))
    }
    fn wechat_request(&self, owner: &str, body: Value) -> Result<Value, String> {
        let session = self
            .session()
            .map_err(|e| e.code)?
            .ok_or("wechat_sign_in")?;
        if session.user_id != owner {
            return Err("identity_account_changed".into());
        }
        let r = self
            .backend
            .request(
                "POST",
                "/functions/v1/digest-wechat",
                Some(&session.access_token),
                Some(body),
            )
            .map_err(|e| e.code)?;
        if r.status == 200 {
            return Ok(r.body);
        }
        Err(match r.body["code"].as_str() {
            Some("wechat_sign_in") => "wechat_sign_in",
            Some("wechat_rate_limit") => "wechat_rate_limit",
            Some("wechat_qr_unavailable") => "wechat_qr_unavailable",
            Some("wechat_not_configured") => "wechat_not_configured",
            _ if r.status == 404 => "wechat_not_configured",
            _ => "wechat_unavailable",
        }
        .into())
    }
}
impl DigestSubscriptionDriver for IdentityService {
    fn settings(
        &self,
        owner: &str,
        device: &str,
        action: &SubscriptionAction,
    ) -> Result<SubscriptionStatus, String> {
        let mut body = json!(action);
        body["device"] = json!(device);
        let reply = self.wechat_request(owner, body)?;
        serde_json::from_value(reply).map_err(|_| "wechat_unavailable".into())
    }
    fn synchronize(
        &self,
        owner: &str,
        device: &str,
        binding: &str,
        plan: &SubscriptionSettings,
        snapshot: &CountSnapshot,
    ) -> Result<bool, String> {
        self.wechat_request(owner,json!({"action":"snapshot","device":device,"binding":binding,"plan":plan,"snapshot":snapshot}))?
            ["active"].as_bool().ok_or_else(||"wechat_unavailable".into())
    }
}
