//! The Windows composition boundary for the standard DSH SDK. Each running
//! SDK process belongs to exactly one window, account, model and case.
mod inference;
mod runtime;
mod tools;
use super::model_chat::{skill_owner, verify_owner};
use hm_application::model_chat::resources::harness::Template;
use hm_runtime::platform::{DriverError, DriverResult as Result};
use inference::Route;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::ChildStdin,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::{ipc::Channel, Manager, WebviewWindow};
use tokio::sync::oneshot;
use uuid::Uuid;

type Senders = Mutex<HashMap<String, oneshot::Sender<Value>>>;
#[derive(Default)]
pub struct Sessions(Mutex<HashMap<String, Arc<Host>>>);
struct Host {
    window: WebviewWindow,
    id: String,
    owner: String,
    case: String,
    route: Route,
    session: String,
    home: PathBuf,
    cwd: PathBuf,
    history: PathBuf,
    output: Channel<Value>,
    input: Mutex<Option<ChildStdin>>,
    active: AtomicBool,
    pending: Senders,
    cancellations: Senders,
    references: Mutex<HashMap<String, Template>>,
    collections: Mutex<HashMap<String, Value>>,
}
fn error(code: &str) -> DriverError {
    DriverError::invalid_state(code)
}
fn closed<T>(_: T) -> DriverError {
    error("dsh_session_closed")
}
fn valid_id(v: &str) -> Result<String> {
    Uuid::parse_str(v)
        .map(|s| s.to_string())
        .map_err(|_| error("model_thread_changed"))
}
fn scope(w: &WebviewWindow, case: &str, route: &Route) -> Result<(String, PathBuf, PathBuf)> {
    let owner = skill_owner(w, case)?;
    if valid_id(case)? != case
        || !matches!(
            route.provider.as_str(),
            "openai" | "chatgpt" | "deepseek" | "compatible"
        )
        || route.model.trim().is_empty()
        || route.model.len() > 256
        || route.model.chars().any(char::is_control)
        || route.connection.is_empty()
    {
        return Err(error("research_model_invalid"));
    }
    let root = w
        .state::<hm_core::StorageLocation>()
        .data_directory
        .join("dsh")
        .join(format!("{:x}", Sha256::digest(&owner)));
    let history = root
        .join("chat")
        .join(case)
        .join(format!("{:x}", Sha256::digest(&route.connection)));
    Ok((owner, root, history))
}
fn entries(file: &Path) -> Result<Vec<Value>> {
    let data = fs::File::open(file).map_err(closed)?;
    Ok(BufReader::new(data)
        .lines()
        .map_while(std::result::Result::ok)
        .filter_map(|s| serde_json::from_str(&s).ok())
        .collect())
}
#[tauri::command(async)]
pub fn dsh_history(
    window: WebviewWindow,
    case_id: String,
    route: Route,
    session: Option<String>,
) -> Result<Value> {
    let (owner, root, dir) = scope(&window, &case_id, &route)?;
    let mut rows = Vec::new();
    let mut skills = Vec::new();
    if let Some(session) = session {
        rows = entries(&dir.join(format!("{}.jsonl", valid_id(&session)?)))?;
    } else {
        for f in fs::read_dir(dir).into_iter().flatten().flatten() {
            let p = f.path();
            if p.extension().and_then(|s| s.to_str()) != Some("jsonl") {
                continue;
            }
            let Some(id) = p.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            if valid_id(id).is_err() {
                continue;
            }
            let log = entries(&p)?;
            if let Some(title) = log
                .iter()
                .find(|e| e["kind"] == "title")
                .or_else(|| log.iter().find(|e| e["kind"] == "user"))
            {
                let time = log.last().and_then(|e| e["time"].as_i64()).unwrap_or(0);
                rows.push(json!({"session":id,"title":title["text"],"time":time}));
            }
        }
        rows.sort_by_key(|r| std::cmp::Reverse(r["time"].as_i64().unwrap_or(0)));
        for f in fs::read_dir(root.join("home/skills"))
            .into_iter()
            .flatten()
            .flatten()
        {
            if let Ok(body) = fs::read_to_string(f.path().join("SKILL.md")) {
                skills.push(json!({"name":f.file_name().to_string_lossy(),"body":body}));
            }
        }
    }
    verify_owner(&window, &case_id, &owner)?;
    Ok(json!({"rows":rows,"skills":skills,"installed":option_env!("ANJIAN_SDK_SHA").is_some()}))
}
#[tauri::command(async)]
pub fn dsh_open(
    window: WebviewWindow,
    case_id: String,
    route: Route,
    session: Option<String>,
    on_event: Channel<Value>,
) -> Result<Value> {
    let (owner, root, dir) = scope(&window, &case_id, &route)?;
    let resume = session.is_some();
    let session = match session {
        Some(id) => valid_id(&id)?,
        None => Uuid::new_v4().to_string(),
    };
    let history = dir.join(format!("{session}.jsonl"));
    if resume && !history.is_file() {
        return Err(error("model_thread_changed"));
    }
    fs::create_dir_all(dir).map_err(closed)?;
    let id = Uuid::new_v4().to_string();
    let host = Arc::new(Host {
        id: id.clone(),
        owner,
        route,
        session: session.clone(),
        home: root.join("home"),
        cwd: root.join("work").join(&case_id),
        case: case_id,
        window: window.clone(),
        history,
        output: on_event,
        input: Mutex::default(),
        active: AtomicBool::new(true),
        pending: Mutex::default(),
        cancellations: Mutex::default(),
        references: Mutex::default(),
        collections: Mutex::default(),
    });
    {
        let state = window.state::<Sessions>();
        let mut hosts = state.0.lock().map_err(closed)?;
        if hosts.len() >= 8 || hosts.values().any(|h| h.session == session) {
            return Err(error("dsh_session_busy"));
        }
        hosts.insert(id.clone(), host.clone());
    }
    std::thread::spawn(move || {
        if let Err(e) = host.run(resume) {
            if host.active.load(Ordering::SeqCst) {
                host.event(json!({"type":"fatal","text":e.code}));
            }
        }
        host.stop();
        if let Ok(mut list) = host.window.state::<Sessions>().0.lock() {
            list.remove(&host.id);
        }
    });
    Ok(json!({"id":id,"session":session}))
}
#[tauri::command(async)]
pub fn dsh_dispatch(window: WebviewWindow, id: String, message: Value) -> Result<()> {
    if window.label() != "main" {
        return Err(error("permission_denied"));
    }
    let host = window
        .state::<Sessions>()
        .0
        .lock()
        .map_err(closed)?
        .get(&id)
        .cloned()
        .ok_or_else(|| closed(()))?;
    if message["type"] == "close" {
        host.stop();
        return Ok(());
    }
    host.verify()?;
    let request = message["id"].as_str().ok_or_else(|| closed(()))?;
    match message["type"].as_str() {
        Some("query")
            if message["text"]
                .as_str()
                .is_some_and(|s| !s.trim().is_empty() && s.len() <= 256 * 1024) =>
        {
            host.send(json!({"type":"query","id":request,"text":message["text"]}))
        }
        Some("answer") => {
            if let Some(pending) = host.pending.lock().map_err(closed)?.remove(request) {
                pending.send(message["value"].clone()).map_err(closed)
            } else {
                host.send(json!({"type":"answer","id":request,"value":message["value"]}))
            }
        }
        _ => Err(error("agent_skill_invalid")),
    }
}
impl Host {
    fn verify(&self) -> Result<()> {
        if !self.active.load(Ordering::SeqCst) {
            return Err(closed(()));
        }
        verify_owner(&self.window, &self.case, &self.owner)
    }
    fn event(&self, value: Value) {
        if self.active.load(Ordering::SeqCst) && self.output.send(value).is_err() {
            self.stop()
        }
    }
    fn record(&self, mut value: Value) -> Result<()> {
        if value["time"].is_null() {
            value["time"] = json!(chrono::Utc::now().timestamp_millis())
        }
        let mut line = serde_json::to_vec(&value).map_err(closed)?;
        line.push(b'\n');
        fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.history)
            .and_then(|mut f| f.write_all(&line))
            .map_err(closed)?;
        self.event(value);
        Ok(())
    }
    fn send(&self, value: Value) -> Result<()> {
        let mut input = self.input.lock().map_err(closed)?;
        let pipe = input.as_mut().ok_or_else(|| closed(()))?;
        let mut line = serde_json::to_vec(&value).map_err(closed)?;
        line.push(b'\n');
        pipe.write_all(&line).map_err(closed)
    }
    fn stop(&self) {
        if self.active.swap(false, Ordering::SeqCst) {
            if let Ok(mut s) = self.pending.lock() {
                s.clear()
            }
            if let Ok(mut s) = self.cancellations.lock() {
                s.clear()
            }
            if let Ok(mut s) = self.input.lock() {
                s.take();
            }
        }
    }
    fn run(self: &Arc<Self>, resume: bool) -> Result<()> {
        let mut child = self.spawn()?;
        *self.input.lock().map_err(closed)? = child.stdin.take();
        let output = child.stdout.take().ok_or_else(|| closed(()))?;
        let result = (|| {
            self.verify()?;
            self.send(json!({"type":"start","session":self.session,"resume":resume,"home":self.home,"cwd":self.cwd,
                "model":self.route.model,"responses":self.route.provider=="chatgpt","window":self.route.window_tokens}))?;
            for line in BufReader::new(output).lines() {
                let mut message: Value =
                    serde_json::from_str(&line.map_err(closed)?).map_err(closed)?;
                if !self.active.load(Ordering::SeqCst) {
                    break;
                }
                self.verify()?;
                let id = message["id"].as_str().unwrap_or_default().to_owned();
                match message["type"].as_str() {
                    Some("turn") => {
                        self.references.lock().map_err(closed)?.clear();
                        self.collections.lock().map_err(closed)?.clear();
                    }
                    Some("entry") => self.record(message)?,
                    Some("model" | "tool") => {
                        let (tx, rx) = oneshot::channel();
                        self.cancellations
                            .lock()
                            .map_err(closed)?
                            .insert(id.clone(), tx);
                        let host = self.clone();
                        tauri::async_runtime::spawn(async move {
                            tokio::select! {
                                _=rx=>{},
                                _=async{
                                    if message["type"]=="model"{
                                        if let Err(e)=host.forward(&id,message["body"].take()).await{
                                            let _=host.send(json!({"type":"end","id":id,"error":e.code}));
                                        }
                                    }else{
                                        let res=host.tool(&id,message["name"].as_str().unwrap_or(""),message["args"].clone()).await;
                                        let value=res.unwrap_or_else(|e|json!({"error":e.code,"detail":e.detail}));
                                        let _=host.send(json!({"type":"tool_result","id":id,"value":value}));
                                    }
                                }=>{}
                            }
                            if let Ok(mut pending) = host.cancellations.lock() {
                                pending.remove(&id);
                            }
                        });
                    }
                    Some("cancel") => {
                        self.cancellations.lock().map_err(closed)?.remove(&id);
                        self.pending.lock().map_err(closed)?.remove(&id);
                        self.event(message)
                    }
                    Some("fatal") => {
                        self.event(message);
                        return Ok(());
                    }
                    _ => self.event(message),
                }
            }
            if self.active.load(Ordering::SeqCst) {
                return Err(error("dsh_runtime_exit"));
            }
            Ok(())
        })();
        self.input.lock().map_err(closed)?.take();
        let _ = child.wait();
        result
    }
}
