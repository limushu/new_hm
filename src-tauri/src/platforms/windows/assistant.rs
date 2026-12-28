//! Windows deployment and launch settings for the bundled assistant.
use hm_runtime::platform::{AssistantProcess, AssistantRuntimeDriver, DriverError, DriverResult};
use std::{
    fs,
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
use tauri::Manager;

pub(crate) struct Assistant(pub tauri::AppHandle);
fn error(code: &str) -> DriverError {
    DriverError::invalid_state(code)
}
fn io<T>(_: T) -> DriverError {
    error("dsh_runtime_unavailable")
}
impl AssistantRuntimeDriver for Assistant {
    fn installed(&self) -> bool {
        option_env!("ANJIAN_SDK_SHA").is_some()
    }
    fn command(&self, home: &Path, cwd: &Path, process: AssistantProcess) -> DriverResult<Command> {
        let script = match process {
            AssistantProcess::Catalog => "catalog.mjs",
            AssistantProcess::Plugins => "plugins.mjs",
            AssistantProcess::Session => "host.mjs",
        };
        let runtime = self.0.path().resource_dir().map_err(io)?.join("dsh/engine");
        let runtime = dunce::simplified(&runtime);
        let digest = option_env!("ANJIAN_SDK_SHA").ok_or_else(|| error("dsh_runtime_missing"))?;
        let node = runtime.join("node_modules/node-win-x64/bin/node.exe");
        let bridge = runtime.join("app/bridge").join(script);
        if fs::read_to_string(runtime.join(".installed"))
            .ok()
            .as_deref()
            != Some(digest)
            || !node.is_file()
            || !bridge.is_file()
        {
            return Err(error("dsh_runtime_missing"));
        }
        let tmp = home.join("temp");
        for dir in [home, cwd, &tmp] {
            fs::create_dir_all(dir).map_err(io)?
        }
        let mut cmd = Command::new(node);
        cmd.env_clear()
            .current_dir(cwd)
            .arg(bridge)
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
}
