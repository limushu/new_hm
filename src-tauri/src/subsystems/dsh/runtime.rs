//! Windows installation provisions the runtime. Sessions only launch it.
use super::{error, Host, Result};
use serde_json::{json, Value};
use std::{
    fs,
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
};
use tauri::{Manager, WebviewWindow};

fn io<T>(_: T) -> super::DriverError {
    error("案件助手组件不可用，请重新安装案笺。")
}

fn command(window: &WebviewWindow, home: &Path, cwd: &Path, script: &str) -> Result<Command> {
    let runtime = window.path().resource_dir().map_err(io)?.join("dsh/engine");
    let runtime = dunce::simplified(&runtime);
    let digest = option_env!("ANJIAN_SDK_SHA").ok_or_else(|| io(()))?;
    if fs::read_to_string(runtime.join(".installed")).map_err(io)? != digest {
        return Err(io(()));
    }
    let tmp = home.join("temp");
    for dir in [home, cwd, &tmp] {
        fs::create_dir_all(dir).map_err(io)?
    }
    let mut cmd = Command::new(runtime.join("node_modules/node-win-x64/bin/node.exe"));
    cmd.env_clear()
        .current_dir(cwd)
        .arg(runtime.join("app/bridge").join(script))
        .creation_flags(0x08000000);
    for key in [
        "HOME",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "SystemRoot",
        "SystemDrive",
        "WINDIR",
        "Path",
        "PATHEXT",
        "ComSpec",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "ProgramW6432",
        "NUMBER_OF_PROCESSORS",
        "PROCESSOR_ARCHITECTURE",
    ] {
        if let Some(value) = std::env::var_os(key) {
            cmd.env(key, value);
        }
    }
    // Isolate sessions from other accounts without redirecting the user's Desktop,
    // Documents and installed Windows applications into a synthetic home.
    cmd.env("DSH_HOME", home);
    // Include user-level skills via the SDK's secondary skills root. Do not
    // reuse another program's sessions, profiles, credentials or model settings.
    if let Some(profile) = std::env::var_os("USERPROFILE") {
        let user = PathBuf::from(profile).join(".dsh");
        if user.join("skills").is_dir() {
            cmd.env("DSH_AGENTS_HOME", &user);
        }
        let primary = user.join("dsh-runtimes/dsh-primary-runtime");
        if primary.join("dependencies/python/python.exe").is_file() {
            cmd.env("DSH_PRIMARY_RUNTIME", primary);
        }
    }
    cmd.env("DSH_BUNDLED_SKILL_DIR", runtime.join("app/skills"))
        .env("TMP", &tmp)
        .env("TEMP", &tmp)
        .stderr(Stdio::null());
    Ok(cmd)
}

pub(super) fn plugins(window: &WebviewWindow, root: &Path, request: &Value) -> Result<Value> {
    use std::io::Write;
    let failed = |_| error("暂时无法连接插件管理器，请重试。");
    let bytes = serde_json::to_vec(request).map_err(io)?;
    if bytes.len() > 64 * 1024
        || !matches!(
            request["kind"].as_str(),
            Some("list" | "bundle" | "row" | "install" | "remove" | "indexes" | "search")
        )
    {
        return Err(error("插件操作无效。"));
    }
    let mut child = command(
        window,
        &root.join("home"),
        &root.join("plugin-setup"),
        "plugins.mjs",
    )?
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .spawn()
    .map_err(io)?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| error("无法连接插件管理器。"))?;
    if let Err(e) = stdin.write_all(&bytes) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(failed(e));
    }
    drop(stdin);
    let output = child.wait_with_output().map_err(failed)?;
    if output.status.success() {
        if let Some(result) = std::str::from_utf8(&output.stdout)
            .ok()
            .and_then(|s| {
                s.lines()
                    .rev()
                    .find_map(|line| line.strip_prefix("ANJIAN_PLUGINS "))
            })
            .and_then(|s| serde_json::from_str::<Value>(s).ok())
            .filter(|v| v.is_object())
        {
            return Ok(result);
        }
    }
    Err(error("插件管理器未返回有效结果，请重试。"))
}

pub(super) fn inspect(
    window: &WebviewWindow,
    root: &Path,
    case: &str,
    session: Option<&str>,
) -> Result<Vec<Value>> {
    let out = command(
        window,
        &root.join("home"),
        &root.join("work").join(case),
        "catalog.mjs",
    )?
    .args(session)
    .stdin(Stdio::null())
    .output()
    .map_err(io)?;
    if !out.status.success() {
        return Err(error("暂时无法读取技能目录"));
    }
    serde_json::from_slice(&out.stdout).map_err(|_| error("无法读取技能名称和说明"))
}

impl Host {
    pub(super) fn spawn(&self) -> Result<Child> {
        self.verify()?;
        self.event(json!({"type":"phase","text":"正在连接案件助手…"}));
        command(&self.window, &self.home, &self.cwd, "host.mjs")?
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(io)
    }
}
