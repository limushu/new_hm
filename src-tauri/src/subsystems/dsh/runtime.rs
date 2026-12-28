//! Orchestrate the SDK protocol on the process supplied by the installed driver.
use super::{error, Host, Result};
use hm_runtime::platform::{AssistantProcess, AssistantRuntimeDriver};
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{mpsc, Mutex},
    time::Duration,
};
use tauri::{Manager, WebviewWindow};

fn io<T>(_: T) -> super::DriverError {
    error("dsh_runtime_unavailable")
}

fn command(
    window: &WebviewWindow,
    home: &Path,
    cwd: &Path,
    process: AssistantProcess,
) -> Result<Command> {
    window
        .state::<Box<dyn AssistantRuntimeDriver>>()
        .command(home, cwd, process)
}

// Only the read-only market reader is reusable. Keep its SDK search index
// between pages, and invalidate the account snapshot before any other command.
struct MarketReader {
    root: PathBuf,
    child: Child,
    replies: mpsc::Receiver<Value>,
}

impl Drop for MarketReader {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl MarketReader {
    fn start(mut cmd: Command, root: &Path) -> Result<Self> {
        let mut child = cmd.arg("--community").spawn().map_err(io)?;
        let out = child.stdout.take().ok_or_else(|| io(()))?;
        let (send, replies) = mpsc::sync_channel(1);
        std::thread::spawn(move || {
            for line in BufReader::new(out)
                .lines()
                .map_while(std::result::Result::ok)
            {
                if let Some(reply) = plugin_reply(&line) {
                    if send.send(reply).is_err() {
                        break;
                    }
                }
            }
        });
        Ok(Self {
            root: root.to_owned(),
            child,
            replies,
        })
    }

    fn query(&mut self, bytes: &[u8]) -> Option<Value> {
        let stdin = self.child.stdin.as_mut()?;
        stdin.write_all(bytes).ok()?;
        stdin.write_all(b"\n").ok()?;
        self.replies.recv_timeout(Duration::from_secs(55)).ok()
    }
}

fn plugin_reply(line: &str) -> Option<Value> {
    serde_json::from_str::<Value>(line.strip_prefix("ANJIAN_PLUGINS ")?)
        .ok()
        .filter(Value::is_object)
}

pub(super) fn plugins(window: &WebviewWindow, root: &Path, request: &Value) -> Result<Value> {
    static READER: Mutex<Option<MarketReader>> = Mutex::new(None);
    let failed = |_| error("plugin_manager_unavailable");
    let bytes = serde_json::to_vec(request).map_err(io)?;
    if bytes.len() > 64 * 1024
        || !matches!(
            request["kind"].as_str(),
            Some(
                "list"
                    | "pages"
                    | "client"
                    | "resolve-im"
                    | "detail"
                    | "bundle"
                    | "row"
                    | "install"
                    | "remove"
                    | "indexes"
                    | "search"
                    | "community"
                    | "community-detail"
            )
        )
    {
        return Err(error("plugin_request_invalid"));
    }
    let mut cmd = command(
        window,
        &root.join("home"),
        &root.join("plugin-setup"),
        AssistantProcess::Plugins,
    )?;
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped());
    let mut reader = READER.lock().map_err(io)?;
    if matches!(
        request["kind"].as_str(),
        Some("community" | "community-detail")
    ) {
        // An idle reader exits on its own. Never replay installs or other writes.
        if !reader
            .as_mut()
            .is_some_and(|r| r.root == root && matches!(r.child.try_wait(), Ok(None)))
        {
            *reader = None;
            *reader = Some(MarketReader::start(cmd, root)?);
        }
        if let Some(reply) = reader.as_mut().and_then(|r| r.query(&bytes)) {
            return Ok(reply);
        }
        *reader = None;
        return Err(error("plugin_market_timeout"));
    }
    *reader = None;
    drop(reader);
    let mut child = cmd.spawn().map_err(io)?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| error("plugin_manager_unavailable"))?;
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
            .and_then(|s| s.lines().rev().find_map(plugin_reply))
        {
            return Ok(result);
        }
    }
    Err(error("plugin_response_invalid"))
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
        AssistantProcess::Catalog,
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
        command(
            &self.window,
            &self.home,
            &self.cwd,
            AssistantProcess::Session,
        )?
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(io)
    }
}
