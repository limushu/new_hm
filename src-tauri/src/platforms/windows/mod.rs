pub mod assistant;
pub mod calendar;
pub mod cloud;
pub mod identity;
pub mod personal_wechat;
pub(super) mod pinned;
pub mod printing;
pub mod recording;
pub mod sources;
pub mod speech;
#[cfg(test)]
mod tests;
use hm_runtime::platform::*;
use serde_json::Value;
use std::{
    io::{Read, Seek, Write},
    os::windows::process::CommandExt,
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

/// Fixed scripts only. User text and paths travel as UTF-8 JSON on stdin.
pub(super) struct Worker {
    child: Child,
    output: std::fs::File,
}
impl Worker {
    pub fn start(script: &'static str, input: &Value) -> DriverResult<Self> {
        let output = tempfile::tempfile()?;
        let exe = std::path::PathBuf::from(
            std::env::var_os("SystemRoot")
                .ok_or_else(|| DriverError::invalid_state("windows_component_unavailable"))?,
        )
        .join("System32/WindowsPowerShell/v1.0/powershell.exe");
        use base64::Engine;
        // Windows PowerShell re-parses -Command arguments. Preserve literal script
        // quotes (including the Media Foundation helper) with its UTF-16 protocol.
        let encoded = base64::engine::general_purpose::STANDARD.encode(
            script
                .encode_utf16()
                .flat_map(u16::to_le_bytes)
                .collect::<Vec<_>>(),
        );
        let child = Command::new(exe)
            .args([
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-STA",
                "-EncodedCommand",
                &encoded,
            ])
            .creation_flags(0x08000000)
            .stdin(Stdio::piped())
            .stdout(output.try_clone()?)
            .stderr(Stdio::null())
            .spawn()?;
        let mut worker = Self { child, output };
        let mut stdin = worker.child.stdin.take().unwrap();
        stdin.write_all(input.to_string().as_bytes())?;
        drop(stdin);
        Ok(worker)
    }
    pub fn poll(&mut self, fail: &str) -> DriverResult<Option<Value>> {
        let Some(status) = self.child.try_wait()? else {
            return Ok(None);
        };
        if !status.success() {
            return Err(DriverError::invalid_state(fail));
        }
        self.output.rewind()?;
        let mut data = Vec::new();
        (&self.output)
            .take(4 * 1024 * 1024 + 1)
            .read_to_end(&mut data)?;
        let v: Value =
            serde_json::from_slice(&data).map_err(|_| DriverError::invalid_state(fail))?;
        if let Some(code) = v["error"].as_str() {
            return Err(DriverError::invalid_state(code));
        }
        Ok(Some(v))
    }
    fn stop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
impl Drop for Worker {
    fn drop(&mut self) {
        self.stop()
    }
}
pub fn call(script: &'static str, input: Value, fail: &str) -> DriverResult<Value> {
    let mut worker = Worker::start(script, &input)?;
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(40) {
        if let Some(out) = worker.poll(fail)? {
            return Ok(out);
        }
        std::thread::sleep(Duration::from_millis(40));
    }
    Err(DriverError::invalid_state(fail))
}
pub fn manifest() -> hm_runtime::RuntimeManifest {
    use hm_runtime::{Availability, Capability, RuntimeManifest, SubsystemId};
    let mut m = RuntimeManifest::desktop();
    for sub in &mut m.subsystems {
        let cap = match sub.id {
            SubsystemId::Host => {
                sub.capabilities.push(Capability::RemoteHost);
                Capability::AssistantPlugins
            }
            SubsystemId::Documents => {
                sub.capabilities.push(Capability::SkillResources);
                sub.capabilities.push(Capability::SessionFiles);
                sub.capabilities.push(Capability::MaterialPrint);
                Capability::ChooseApplication
            }
            SubsystemId::Maintenance => Capability::PersonalWechat,
            SubsystemId::Identity => Capability::AccountLogin,
            SubsystemId::Speech => Capability::TranscribeAudio,
            SubsystemId::Agenda => Capability::SystemCalendar,
            _ => continue,
        };
        sub.state = Availability::Ready;
        sub.capabilities.push(cap);
    }
    m
}

/// Antivirus scanners can transiently hold a staged file without delete sharing.
pub(super) fn commit_directory(
    source: &std::path::Path,
    target: &std::path::Path,
) -> std::io::Result<()> {
    for _ in 1..40 {
        match std::fs::rename(source, target) {
            Err(error) if matches!(error.raw_os_error(), Some(5 | 32 | 33)) => {
                std::thread::sleep(std::time::Duration::from_millis(50))
            }
            result => return result,
        }
    }
    std::fs::rename(source, target)
}
