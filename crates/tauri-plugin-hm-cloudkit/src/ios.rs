use hm_runtime::platform::{
    CloudIdentity, DriverError, DriverResult, ReplicaIdentity, SyncDriver, SyncHead, SyncSession,
};
use serde::Deserialize;
use std::io::Read;
use tauri::{plugin::PluginHandle, Manager};

tauri::ios_plugin_binding!(init_plugin_hm_cloudkit);
use crate::blobs::{invalid, valid, BlobTransport};
#[derive(Clone)]
struct Bridge(PluginHandle<tauri::Wry>);
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Reply {
    error: Option<String>,
    subject: Option<String>,
    session_id: Option<String>,
    head: Option<SyncHead>,
    exists: Option<bool>,
    json: Option<String>,
    written: Option<u64>,
    conflict: Option<bool>,
    configured: Option<bool>,
}
impl Bridge {
    fn call(&self, command: &str, payload: serde_json::Value) -> DriverResult<Reply> {
        let reply: Reply = self
            .0
            .run_mobile_plugin(command, payload)
            .map_err(DriverError::io)?;
        if let Some(code) = &reply.error {
            return Err(DriverError::invalid_state(code));
        }
        Ok(reply)
    }
}
pub fn init() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("hm-cloudkit")
        .setup(|app, api| {
            let handle = api.register_ios_plugin(init_plugin_hm_cloudkit)?;
            app.manage(Bridge(handle));
            Ok(())
        })
        .build()
}
struct IosCloudKit {
    bridge: Bridge,
}
/// Caller supplies a backend-verified workspace binding, never a guessed email identity.
pub fn driver(app: &tauri::AppHandle) -> Box<dyn SyncDriver> {
    Box::new(IosCloudKit {
        bridge: app.state::<Bridge>().inner().clone(),
    })
}
impl SyncDriver for IosCloudKit {
    fn support(&self) -> DriverResult<hm_runtime::platform::SyncSupport> {
        let reply = self.bridge.call("support", serde_json::json!({}))?;
        Ok(hm_runtime::platform::SyncSupport {
            installed: true,
            configured: reply.configured == Some(true),
        })
    }
    fn provider(&self) -> Option<&'static str> {
        Some("cloudkit")
    }
    fn storage_account(&self) -> DriverResult<CloudIdentity> {
        let reply = self.bridge.call("account", serde_json::json!({}))?;
        Ok(CloudIdentity {
            provider: "cloudkit".into(),
            subject: reply
                .subject
                .filter(|s| !s.is_empty())
                .ok_or_else(invalid)?,
        })
    }
    fn open(&self, identity: &ReplicaIdentity) -> DriverResult<Box<dyn SyncSession>> {
        if identity.storage.provider != "cloudkit" {
            return Err(invalid());
        }
        let reply=self.bridge.call("sessionOpen",serde_json::json!({"ownerId":identity.user_id,"workspaceId":identity.workspace_id,"subject":identity.storage.subject}))?;
        let id = reply.session_id.ok_or_else(invalid)?;
        Ok(Box::new(Session {
            bridge: self.bridge.clone(),
            identity: identity.clone(),
            id,
        }))
    }
}
struct Session {
    bridge: Bridge,
    identity: ReplicaIdentity,
    id: String,
}
impl Session {
    fn call(&self, command: &str, mut value: serde_json::Value) -> DriverResult<Reply> {
        value["sessionId"] = self.id.clone().into();
        self.bridge.call(command, value)
    }
}
impl SyncSession for Session {
    fn identity(&self) -> &ReplicaIdentity {
        &self.identity
    }
    fn head(&mut self) -> DriverResult<Option<SyncHead>> {
        Ok(self.call("head", serde_json::json!({}))?.head)
    }
    fn has_blob(&mut self, hash: &str) -> DriverResult<bool> {
        if !valid(hash) {
            return Err(invalid());
        }
        Ok(self
            .call("exists", serde_json::json!({"digest":hash,"kind":"index"}))?
            .exists
            .unwrap_or(false))
    }
    fn put_blob(&mut self, h: &str, r: &mut dyn Read) -> DriverResult<u64> {
        BlobTransport::put_blob(self, h, r)
    }
    fn get_blob(&mut self, h: &str) -> DriverResult<Box<dyn Read>> {
        BlobTransport::get_blob(self, h)
    }
    fn publish(
        &mut self,
        expected: Option<&SyncHead>,
        revision: &str,
    ) -> DriverResult<Option<SyncHead>> {
        if !valid(revision) {
            return Err(invalid());
        }
        let reply = self.call(
            "publish",
            serde_json::json!({"expected":expected,"revision":revision}),
        )?;
        if reply.conflict == Some(true) {
            return Ok(None);
        }
        Ok(Some(reply.head.ok_or_else(invalid)?))
    }
}
impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.call("sessionClose", serde_json::json!({}));
    }
}
impl BlobTransport for Session {
    fn exists(&self, kind: &str, h: &str) -> DriverResult<bool> {
        Ok(self
            .call("exists", serde_json::json!({"kind":kind,"digest":h}))?
            .exists
            .unwrap_or(false))
    }
    fn put_chunk(&self, h: &str, path: &std::path::Path, size: u64) -> DriverResult<()> {
        if self
            .call(
                "putChunk",
                serde_json::json!({"digest":h,"path":path,"size":size}),
            )?
            .written
            != Some(size)
        {
            return Err(DriverError::invalid_state("sync_upload_incomplete"));
        }
        Ok(())
    }
    fn get_chunk(&self, h: &str, path: &std::path::Path) -> DriverResult<()> {
        self.call("getChunk", serde_json::json!({"digest":h,"path":path}))?;
        Ok(())
    }
    fn put_index(&self, h: &str, json: &str) -> DriverResult<()> {
        self.call("putIndex", serde_json::json!({"digest":h,"json":json}))?;
        Ok(())
    }
    fn get_index(&self, h: &str) -> DriverResult<String> {
        self.call("getIndex", serde_json::json!({"digest":h}))?
            .json
            .ok_or_else(invalid)
    }
}
