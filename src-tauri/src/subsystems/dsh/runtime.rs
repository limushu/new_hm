//! Offline installation of the official npm runtime. A signed build pins the
//! digest of the entire archive. No fetch, shell, or global Node lookup.
use super::{error, Host, Result};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    fs,
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::Mutex,
};
use tauri::Manager;
const HOST: &str = include_str!("../../../../desktop/dsh/host.mjs");
const APPROVAL: &str = include_str!("../../../../desktop/dsh/approval.mjs");
const SDK: Option<&str> = option_env!("ANJIAN_SDK_SHA");
static INSTALL: Mutex<()> = Mutex::new(());
fn io<T>(_: T) -> hm_runtime::platform::DriverError {
    error("dsh_runtime_install")
}
fn runtime(root: &Path, archive: PathBuf, host: &Host) -> Result<PathBuf> {
    let _lock = INSTALL.lock().map_err(io)?;
    let sha = SDK.ok_or_else(|| error("dsh_runtime_missing"))?;
    let dest = root.join(format!("sdk-{}", &sha[..16]));
    if !dest.join(".installed").exists() {
        fs::create_dir_all(root).map_err(io)?;
        let zipped = fs::read(archive).map_err(|_| error("dsh_runtime_missing"))?;
        if format!("{:x}", Sha256::digest(&zipped)) != sha {
            return Err(error("dsh_runtime_checksum"));
        }
        let tmp = tempfile::Builder::new()
            .prefix("sdk-")
            .tempdir_in(root)
            .map_err(io)?;
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(zipped)).map_err(io)?;
        let mut parent = PathBuf::new();
        let count = archive.len();
        for index in 0..count {
            if index % 500 == 0 {
                if !host.active.load(std::sync::atomic::Ordering::SeqCst) {
                    return Err(error("dsh_session_closed"));
                }
                host.event(json!({"type":"phase","text":format!("首次准备本机 DSH 环境 · {}%",index*100/count)}));
            }
            let mut item = archive.by_index(index).map_err(io)?;
            let relative = item.enclosed_name().ok_or_else(|| io(()))?;
            if item.is_dir() {
                continue;
            }
            let path = tmp.path().join(relative);
            let folder = path.parent().ok_or_else(|| io(()))?;
            if parent != folder {
                fs::create_dir_all(folder).map_err(io)?;
                parent = folder.to_owned();
            }
            let mut file = fs::File::create_new(path).map_err(io)?;
            std::io::copy(&mut item, &mut file).map_err(io)?;
        }
        fs::write(tmp.path().join(".installed"), sha).map_err(io)?;
        if fs::rename(tmp.path(), &dest).is_err() && !dest.join(".installed").is_file() {
            return Err(error("dsh_runtime_install"));
        }
    }
    let bindings = dest.join(format!(
        "host-{:x}",
        Sha256::digest(format!("{HOST}{APPROVAL}"))
    ));
    fs::create_dir_all(&bindings).map_err(io)?;
    let policy = bindings.join("approval.mjs");
    if fs::read_to_string(&policy).ok().as_deref() != Some(APPROVAL) {
        fs::write(policy, APPROVAL).map_err(io)?;
    }
    let entry = bindings.join("host.mjs");
    if fs::read_to_string(&entry).ok().as_deref() != Some(HOST) {
        fs::write(&entry, HOST).map_err(io)?;
    }
    Ok(entry)
}
impl Host {
    pub(super) fn spawn(&self) -> Result<Child> {
        let app = self.window.app_handle();
        let archive = app.path().resource_dir().map_err(io)?.join("dsh/sdk.zip");
        let cache = if app.state::<hm_core::StorageLocation>().portable {
            app.path().resource_dir().map_err(io)?.join("dsh/cache")
        } else {
            app.path().app_cache_dir().map_err(io)?.join("sdk")
        };
        self.event(json!({"type":"phase","text":"正在准备本机 DSH 运行环境，首次打开需解包…"}));
        let entry = runtime(&cache, archive, self)?;
        self.verify()?;
        let node = entry
            .parent()
            .and_then(Path::parent)
            .ok_or_else(|| io(()))?
            .join("node_modules/node-win-x64/bin/node.exe");
        let temp = self.home.join("temp");
        for path in [&self.home, &self.cwd, &temp] {
            fs::create_dir_all(path).map_err(io)?;
        }
        let mut cmd = Command::new(node);
        cmd.env_clear()
            .current_dir(&self.cwd)
            .arg(entry)
            .creation_flags(0x08000000);
        for key in [
            "SystemRoot",
            "SystemDrive",
            "WINDIR",
            "ComSpec",
            "PATHEXT",
            "PATH",
            "NUMBER_OF_PROCESSORS",
            "PROCESSOR_ARCHITECTURE",
        ] {
            if let Some(value) = std::env::var_os(key) {
                cmd.env(key, value);
            }
        }
        for key in ["USERPROFILE", "HOME", "APPDATA", "LOCALAPPDATA"] {
            cmd.env(key, &self.home);
        }
        cmd.env("TMP", &temp).env("TEMP", temp);
        self.event(json!({"type":"phase","text":"正在连接 DeepSeek Harness…"}));
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(io)
    }
}
