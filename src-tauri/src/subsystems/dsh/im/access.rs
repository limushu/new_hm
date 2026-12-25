//! Local, revocable grants for the QR owner's private conversation. The IM
//! frame and the model have no IPC for granting access.
use super::{call_host, closed, error, Host, Result, Sessions};
use hm_application::model_chat::resources::harness::{owner_review, OwnerReview};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs, io::Write, path::PathBuf};
use tauri::{Manager, WebviewWindow};
use uuid::Uuid;

fn location(host: &Host) -> PathBuf {
    super::super::account_root(&host.window, &host.owner)
        .join("wechat-access")
        .join(&host.case)
}

fn binding(host: &Host, identity: &Value) -> Option<String> {
    let fp = identity["fingerprint"].as_str()?;
    if fp.len() != 64 || !fp.bytes().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let route = &host.route;
    let scope = json!([
        "owner-v1",
        host.owner,
        host.case,
        route.provider,
        route.connection,
        route.model,
        fp
    ]);
    Some(format!("{:x}", Sha256::digest(scope.to_string())))
}

fn stored(host: &Host) -> Option<Value> {
    let path = location(host);
    if fs::symlink_metadata(&path).is_ok_and(|m| m.is_file() && m.len() <= 256) {
        serde_json::from_slice(&fs::read(path).ok()?).ok()
    } else {
        None
    }
}

#[tauri::command(async)]
pub async fn dsh_wechat_access(
    window: WebviewWindow,
    id: String,
    enabled: Option<bool>,
    expected: Option<String>,
) -> Result<Value> {
    if window.label() != "main" {
        return Err(error("permission_denied"));
    }
    let host = window
        .state::<Sessions>()
        .0
        .lock()
        .map_err(closed)?
        .get(&id)
        .filter(|h| h.im_dir.is_some() && h.case != Uuid::nil().to_string())
        .cloned()
        .ok_or_else(|| closed(()))?;
    host.verify()?;
    let file = location(&host);
    if enabled == Some(false) {
        if let Err(e) = fs::remove_file(&file) {
            if e.kind() != std::io::ErrorKind::NotFound {
                return Err(error("无法撤销授权，请停止机器人服务"));
            }
        }
    }
    let reply = call_host(&host, json!({"type":"im_access"}))
        .await
        .unwrap_or(Value::Null);
    host.verify()?;
    let identity = &reply["reply"];
    let current = binding(&host, identity);
    if enabled == Some(true) {
        let token = current
            .as_ref()
            .filter(|t| Some(*t) == expected.as_ref())
            .ok_or_else(|| error("扫码账号已变化，请刷新后重新确认"))?;
        let dir = file.parent().ok_or_else(|| closed(()))?;
        fs::create_dir_all(dir).map_err(closed)?;
        let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(closed)?;
        let grant = json!({"binding":token, "id":Uuid::new_v4().to_string()});
        temp.write_all(grant.to_string().as_bytes())
            .map_err(closed)?;
        temp.as_file().sync_all().map_err(closed)?;
        host.verify()?;
        temp.persist(file).map_err(closed)?;
    }
    let saved = stored(&host);
    let active = current
        .as_ref()
        .is_some_and(|key| saved.as_ref().is_some_and(|s| s["binding"] == key.as_str()));
    Ok(
        json!({"enabled":active,"saved":saved.is_some(),"expected":current,
        "label":identity["label"],"problem":identity["problem"]}),
    )
}

// The request ID is generated inside the bridge. Only an active SDK tool
// execution with a matching reverse session mapping can exercise this grant.
async fn verified(host: &Host, call: &str) -> Option<(String, Value)> {
    if host.im_dir.is_none() || host.case == Uuid::nil().to_string() {
        return None;
    }
    let grant = stored(host)?;
    let reply = call_host(host, json!({"type":"im_access","call":call})).await?;
    let who = &reply["reply"];
    if grant["binding"] != binding(host, who)? || stored(host)? != grant {
        return None;
    }
    Some((who["fingerprint"].as_str()?.to_owned(), grant))
}

pub(in super::super) async fn trusted_material(host: &Host, call: &str) -> bool {
    owner_review("material") == OwnerReview::Material && verified(host, call).await.is_some()
}

pub(in super::super) async fn review_owner(
    host: &Host,
    call: &str,
    kind: &str,
    detail: &Value,
) -> Result<Option<Value>> {
    let decision = owner_review(kind);
    if host.im_dir.is_none()
        || matches!(decision, OwnerReview::Desktop | OwnerReview::Material)
        || (kind == "filing" && detail["existing_case"].as_str() != Some(host.case.as_str()))
    {
        return Ok(None);
    }
    let Some((expected, grant)) = verified(host, call).await else {
        return Ok(None);
    };
    if decision == OwnerReview::Confirm {
        let reason = ["title", "text", "note"]
            .iter()
            .filter_map(|k| detail[*k].as_str())
            .collect::<Vec<_>>()
            .join("\n");
        if reason.is_empty() || reason.chars().count() > 1000 {
            return Ok(None);
        }
        let result = call_host(
            host,
            json!({"type":"im_access","call":call,"reason":reason,"expected":expected}),
        )
        .await;
        let reply = &result.as_ref().unwrap_or(&Value::Null)["reply"];
        if reply["outcome"] == "rejected" {
            return Err(error("用户已在微信拒绝归档，未写入材料。请勿重试。"));
        }
        if reply["outcome"] != "allowed-once"
            || reply["fingerprint"] != expected
            || stored(host).as_ref() != Some(&grant)
        {
            return Err(error("未收到有效的微信批准，未写入材料。请勿重试。"));
        }
    }
    Ok(Some(json!({"allow":true})))
}
