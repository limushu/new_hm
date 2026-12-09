//! CloudKit Web Services, private Production database shared with the iOS container.
use super::identity::Vault;
use hm_runtime::platform::*;
use reqwest::{
    blocking::{Client, Response},
    Url,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    io::Read,
    path::Path,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri_plugin_hm_cloudkit::blobs::{invalid, valid, BlobTransport};
const BASE: &str =
    "https://api.apple-cloudkit.com/database/1/iCloud.com.limushu.hm/production/private";
const CALLBACK: &str = "https://vfbufazqpzetjkmkvjwp.supabase.co/windows/icloud-return";
const KEY: &str = "cloudkit-web-production";
fn err(s: &str) -> DriverError {
    DriverError::invalid_state(s)
}
fn checked(v: &Value) -> DriverResult<()> {
    if let Some(code) = v["serverErrorCode"].as_str() {
        return Err(err(match code {
            "AUTHENTICATION_REQUIRED" | "AUTHENTICATION_FAILED" => "cloud_signin_required",
            "ACCESS_DENIED" => "cloud_permission_denied",
            "QUOTA_EXCEEDED" => "cloud_quota_exceeded",
            "CONFLICT" | "ALREADY_EXISTS" => "cloud_record_conflict",
            "NOT_FOUND" | "UNKNOWN_ITEM" | "ZONE_NOT_FOUND" => "cloud_record_missing",
            _ => "cloud_operation_failed",
        }));
    }
    Ok(())
}
fn decode(r: Response) -> DriverResult<Value> {
    let mut bytes = Vec::new();
    r.take(1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| err("cloud_offline"))?;
    if bytes.len() > 1024 * 1024 {
        return Err(invalid());
    }
    serde_json::from_slice(&bytes).map_err(|_| err("cloud_operation_failed"))
}
#[derive(Clone, Serialize, Deserialize)]
struct Ticket {
    subject: String,
    token: String,
}
#[derive(Clone)]
pub struct Cloud {
    app: tauri::AppHandle,
    vault: Vault,
    gate: Arc<Mutex<()>>,
    api: Option<String>,
}
impl Cloud {
    pub fn new(app: tauri::AppHandle, vault: Vault) -> Self {
        Self {
            app,
            vault,
            gate: Default::default(),
            api: option_env!("ANJIAN_CLOUDKIT_WEB_API_TOKEN")
                .map(str::to_owned)
                .or_else(|| std::env::var("ANJIAN_CLOUDKIT_WEB_API_TOKEN").ok())
                .filter(|v| !v.trim().is_empty()),
        }
    }
    fn client(&self) -> DriverResult<Client> {
        Client::builder()
            .timeout(Duration::from_secs(90))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| err("cloud_offline"))
    }
    fn raw(&self, op: &str, body: Option<&Value>, token: Option<&str>) -> DriverResult<Value> {
        let mut url = Url::parse(&format!("{BASE}/{op}")).unwrap();
        url.query_pairs_mut().append_pair(
            "ckAPIToken",
            self.api
                .as_deref()
                .ok_or_else(|| err("cloud_not_configured"))?,
        );
        if let Some(t) = token {
            url.query_pairs_mut().append_pair("ckWebAuthToken", t);
        }
        let client = self.client()?;
        let r = if let Some(b) = body {
            client.post(url).json(b)
        } else {
            client.get(url)
        }
        .send()
        .map_err(|_| err("cloud_offline"))?;
        let ok = r.status().is_success();
        let rotated = r
            .headers()
            .get("x-apple-cloudkit-web-auth-token")
            .or_else(|| r.headers().get("x-apple-cloudkit-session"))
            .and_then(|h| h.to_str().ok())
            .map(str::to_owned);
        let mut v = decode(r)?;
        if let Some(next) = rotated {
            v["ckWebAuthToken"] = next.into()
        }
        if !ok && v["serverErrorCode"].is_null() {
            return Err(err("cloud_operation_failed"));
        }
        Ok(v)
    }
    fn ticket(&self) -> DriverResult<Ticket> {
        serde_json::from_str(
            &self
                .vault
                .load(KEY)?
                .ok_or_else(|| err("cloud_signin_required"))?,
        )
        .map_err(|_| invalid())
    }
    fn save(&self, t: &Ticket) -> DriverResult<()> {
        self.vault
            .save(KEY, Some(&serde_json::to_string(t).map_err(|_| invalid())?))
    }
    fn request(
        &self,
        expected: Option<&str>,
        op: &str,
        body: Option<&Value>,
    ) -> DriverResult<Value> {
        let _lock = self.gate.lock().map_err(|_| invalid())?;
        let mut t = self.ticket()?;
        if expected.is_some_and(|s| s != t.subject) {
            return Err(err("sync_account_changed"));
        }
        let v = self.raw(op, body, Some(&t.token))?;
        if let Some(next) = v["ckWebAuthToken"].as_str() {
            t.token = next.into();
            self.save(&t)?
        }
        checked(&v)?;
        if op == "users/current" && v["userRecordName"].as_str() != Some(&t.subject) {
            return Err(err("sync_account_changed"));
        }
        Ok(v)
    }
    fn login(&self) -> DriverResult<()> {
        let _lock = self.gate.lock().map_err(|_| invalid())?;
        let v = self.raw("users/current", None, None)?;
        let url = Url::parse(
            v["redirectURL"]
                .as_str()
                .ok_or_else(|| err("cloud_signin_required"))?,
        )
        .map_err(|_| invalid())?;
        if !apple(&url) {
            return Err(invalid());
        }
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        let nav = tx.clone();
        let win = tauri::WebviewWindowBuilder::new(
            &self.app,
            "icloud-consent",
            tauri::WebviewUrl::External(url),
        )
        .title("案笺 · 登录 iCloud")
        .incognito(true)
        .on_navigation(move |url| {
            if url.as_str().split('?').next() == Some(CALLBACK) {
                let token = url
                    .query_pairs()
                    .find(|(k, _)| k == "ckWebAuthToken")
                    .map(|(_, v)| v.into_owned())
                    .filter(|s| !s.is_empty() && s.len() < 16384);
                let _ = nav.try_send(token);
                return false;
            }
            apple(url)
        })
        .build()
        .map_err(|_| err("cloud_signin_required"))?;
        win.on_window_event(move |e| {
            if matches!(e, tauri::WindowEvent::Destroyed) {
                let _ = tx.try_send(None);
            }
        });
        let token = rx.recv_timeout(Duration::from_secs(180));
        let _ = win.close();
        let token = token
            .map_err(|_| err("identity_timed_out"))?
            .ok_or_else(|| err("cloud_signin_required"))?;
        let user = self.raw("users/current", None, Some(&token))?;
        checked(&user)?;
        self.save(&Ticket {
            subject: field(&user, "userRecordName")?.into(),
            token: user["ckWebAuthToken"].as_str().unwrap_or(&token).into(),
        })
    }
}
fn apple(u: &Url) -> bool {
    u.scheme() == "https"
        && u.username().is_empty()
        && u.password().is_none()
        && u.port().is_none()
        && u.host_str().is_some_and(|h| {
            [
                "apple.com",
                "icloud.com",
                "apple-cloudkit.com",
                "icloud.com.cn",
            ]
            .iter()
            .any(|d| h == *d || h.ends_with(&format!(".{d}")))
        })
}
fn field<'a>(v: &'a Value, k: &str) -> DriverResult<&'a str> {
    v[k].as_str().filter(|s| !s.is_empty()).ok_or_else(invalid)
}
impl SyncDriver for Cloud {
    fn provider(&self) -> Option<&'static str> {
        Some("cloudkit")
    }
    fn support(&self) -> DriverResult<SyncSupport> {
        Ok(SyncSupport {
            installed: true,
            configured: self.api.is_some(),
        })
    }
    fn storage_account(&self) -> DriverResult<CloudIdentity> {
        let v = self.request(None, "users/current", None)?;
        Ok(CloudIdentity {
            provider: "cloudkit".into(),
            subject: field(&v, "userRecordName")?.into(),
        })
    }
    fn connect_storage(&self) -> DriverResult<CloudIdentity> {
        match self.storage_account() {
            Err(e) if e.code == "cloud_signin_required" => {
                self.login()?;
                self.storage_account()
            }
            r => r,
        }
    }
    fn open(&self, i: &ReplicaIdentity) -> DriverResult<Box<dyn SyncSession>> {
        if self.storage_account()? != i.storage {
            return Err(err("sync_account_changed"));
        }
        let s = Session {
            cloud: self.clone(),
            id: i.clone(),
            zone: json!({"zoneName":format!("anjian_{}_{}",i.user_id,i.workspace_id)}),
        };
        let z = json!({"zoneID":s.zone});
        let found = s
            .call("zones/lookup", json!({"zones":[s.zone]}))
            .and_then(|v| one(v, "zones"));
        match found {
            Ok(_) => {}
            Err(e) if e.code == "cloud_record_missing" => {
                let created = s
                    .call(
                        "zones/modify",
                        json!({"operations":[{"operationType":"create","zone":z}]}),
                    )
                    .and_then(|v| one(v, "zones"));
                if let Err(e) = created {
                    if e.code != "cloud_record_conflict" {
                        return Err(e);
                    }
                }
            }
            Err(e) => return Err(e),
        }
        Ok(Box::new(s))
    }
}
fn one(v: Value, key: &str) -> DriverResult<Value> {
    let a = v[key]
        .as_array()
        .filter(|a| a.len() == 1)
        .ok_or_else(invalid)?;
    checked(&a[0])?;
    Ok(a[0].clone())
}
struct Session {
    cloud: Cloud,
    id: ReplicaIdentity,
    zone: Value,
}
impl Session {
    fn call(&self, op: &str, v: Value) -> DriverResult<Value> {
        self.cloud
            .request(Some(&self.id.storage.subject), op, Some(&v))
    }
    fn lookup(&self, name: &str, keys: &[&str]) -> DriverResult<Option<Value>> {
        match self
            .call(
                "records/lookup",
                json!({"zoneID":self.zone,"records":[{"recordName":name}],"desiredKeys":keys}),
            )
            .and_then(|v| one(v, "records"))
        {
            Ok(v) if v["recordName"] == name => Ok(Some(v)),
            Ok(_) => Err(invalid()),
            Err(e) if e.code == "cloud_record_missing" => Ok(None),
            Err(e) => Err(e),
        }
    }
    fn write(&self, mut record: Value, version: Option<&str>) -> DriverResult<Option<Value>> {
        if let Some(s) = version {
            record["recordChangeTag"] = s.into()
        }
        match self.call("records/modify",json!({"zoneID":self.zone,"operations":[{"operationType":if version.is_some(){"update"}else{"create"},"record":record}]})).and_then(|v|one(v,"records")){
            Ok(v)=>Ok(Some(v)),Err(e) if e.code=="cloud_record_conflict"=>Ok(None),Err(e)=>Err(e)
        }
    }
    fn immutable(&self, kind: &str, name: &str, h: &str, fields: Value) -> DriverResult<()> {
        if self
            .write(
                json!({"recordName":format!("{name}_{h}"),"recordType":kind,"fields":fields}),
                None,
            )?
            .is_none()
            && !self.exists(name, h)?
        {
            return Err(invalid());
        }
        Ok(())
    }
}
impl BlobTransport for Session {
    fn chunk_size(&self) -> u64 {
        14 * 1024 * 1024
    }
    fn exists(&self, kind: &str, h: &str) -> DriverResult<bool> {
        match self.lookup(&format!("{kind}_{h}"), &["sha"])? {
            None => Ok(false),
            Some(v) if v["fields"]["sha"]["value"] == h => Ok(true),
            _ => Err(invalid()),
        }
    }
    fn put_index(&self, h: &str, text: &str) -> DriverResult<()> {
        self.immutable(
            "AnjianSyncIndex",
            "index",
            h,
            json!({"sha":{"value":h},"json":{"value":text}}),
        )
    }
    fn get_index(&self, h: &str) -> DriverResult<String> {
        let v = self
            .lookup(&format!("index_{h}"), &["sha", "json"])?
            .ok_or_else(invalid)?;
        if v["fields"]["sha"]["value"] != h {
            return Err(invalid());
        }
        Ok(field(&v["fields"]["json"], "value")?.into())
    }
    fn put_chunk(&self, h: &str, path: &Path, size: u64) -> DriverResult<()> {
        let tokens=self.call("assets/upload",json!({"zoneID":self.zone,"tokens":[{"recordName":format!("chunk_{h}"),"recordType":"AnjianSyncChunk","fieldName":"data"}]}))?;
        let url = asset_url(field(&one(tokens, "tokens")?, "url")?)?;
        let response = self
            .cloud
            .client()?
            .post(url)
            .body(std::fs::File::open(path)?)
            .send()
            .and_then(|r| r.error_for_status())
            .map_err(|_| err("cloud_offline"))?;
        let asset = decode(response)?["singleFile"].clone();
        if asset["size"].as_u64() != Some(size) {
            return Err(err("sync_upload_incomplete"));
        }
        self.immutable(
            "AnjianSyncChunk",
            "chunk",
            h,
            json!({"sha":{"value":h},"data":{"type":"ASSET","value":asset}}),
        )
    }
    fn get_chunk(&self, h: &str, path: &Path) -> DriverResult<()> {
        let v = self
            .lookup(&format!("chunk_{h}"), &["data", "sha"])?
            .ok_or_else(invalid)?;
        if v["fields"]["sha"]["value"] != h {
            return Err(invalid());
        }
        let asset = &v["fields"]["data"]["value"];
        let size = asset["size"]
            .as_u64()
            .filter(|n| *n <= 16 * 1024 * 1024)
            .ok_or_else(invalid)?;
        let url = asset_url(field(asset, "downloadURL")?)?;
        let r = self
            .cloud
            .client()?
            .get(url)
            .send()
            .and_then(|r| r.error_for_status())
            .map_err(|_| err("cloud_offline"))?;
        if std::io::copy(&mut r.take(size + 1), &mut std::fs::File::create_new(path)?)? != size {
            return Err(invalid());
        }
        Ok(())
    }
}
fn asset_url(s: &str) -> DriverResult<Url> {
    let u = Url::parse(s).map_err(|_| invalid())?;
    if !apple(&u)
        && !(u.scheme() == "https"
            && u.username().is_empty()
            && u.password().is_none()
            && u.port().is_none()
            && u.host_str().is_some_and(|h| {
                h.ends_with(".icloud-content.com") || h.ends_with(".icloud-content.com.cn")
            }))
    {
        return Err(invalid());
    }
    Ok(u)
}
impl SyncSession for Session {
    fn identity(&self) -> &ReplicaIdentity {
        &self.id
    }
    fn head(&mut self) -> DriverResult<Option<SyncHead>> {
        self.lookup("head", &["revision"])?
            .map(|v| {
                let h = field(&v["fields"]["revision"], "value")?;
                if !valid(h) {
                    return Err(invalid());
                }
                Ok(SyncHead {
                    revision: h.into(),
                    version: field(&v, "recordChangeTag")?.into(),
                })
            })
            .transpose()
    }
    fn has_blob(&mut self, h: &str) -> DriverResult<bool> {
        if !valid(h) {
            return Err(invalid());
        }
        self.exists("index", h)
    }
    fn put_blob(&mut self, h: &str, r: &mut dyn Read) -> DriverResult<u64> {
        BlobTransport::put_blob(self, h, r)
    }
    fn get_blob(&mut self, h: &str) -> DriverResult<Box<dyn Read>> {
        BlobTransport::get_blob(self, h)
    }
    fn publish(&mut self, e: Option<&SyncHead>, h: &str) -> DriverResult<Option<SyncHead>> {
        if !valid(h) {
            return Err(invalid());
        }
        if self.head()?.as_ref() != e {
            return Ok(None);
        }
        self.write(json!({"recordName":"head","recordType":"AnjianSyncHead","fields":{"revision":{"value":h}}}),e.map(|s|s.version.as_str()))?.map(|v|Ok(SyncHead{revision:h.into(),version:field(&v,"recordChangeTag")?.into()})).transpose()
    }
}
