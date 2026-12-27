//! The Windows composition boundary for the standard DSH SDK. Each running
//! SDK process belongs to exactly one window, account, model and case.
pub mod clipboard;
mod filing;
mod history_index;
pub(crate) mod im;
mod inference;
pub mod outputs;
pub(crate) mod pages;
mod runtime;
mod tools;
use super::model_chat::{skill_owner, verify_owner};
use hm_application::model_chat::{resources::harness, FileRef};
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
    im_dir: Option<PathBuf>,
    im_calls: Senders,
    window: WebviewWindow,
    id: String,
    owner: String,
    case: String,
    route: Route,
    efforts: Vec<String>,
    image_input: bool,
    session: String,
    home: PathBuf,
    cwd: PathBuf,
    history: PathBuf,
    output: Channel<Value>,
    input: Mutex<Option<ChildStdin>>,
    active: AtomicBool,
    suspended: AtomicBool,
    pending: Senders,
    cancellations: Senders,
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
struct History {
    dir: PathBuf,
    legacy: Vec<PathBuf>,
}
impl History {
    // Upgrade only the selected transcript. Never move an original or probe
    // another account's directories. The SDK log and session ID stay intact.
    fn resolve(&self, id: &str) -> Result<PathBuf> {
        let name = format!("{}.jsonl", valid_id(id)?);
        let path = self.dir.join(&name);
        if !path.is_file() {
            if let Some(source) = self
                .legacy
                .iter()
                .map(|d| d.join(&name))
                .find(|p| p.is_file())
            {
                fs::create_dir_all(&self.dir).map_err(closed)?;
                let mut temp = tempfile::NamedTempFile::new_in(&self.dir).map_err(closed)?;
                std::io::copy(&mut fs::File::open(source).map_err(closed)?, &mut temp)
                    .map_err(closed)?;
                temp.as_file().sync_all().map_err(closed)?;
                if let Err(err) = temp.persist_noclobber(&path) {
                    if err.error.kind() != std::io::ErrorKind::AlreadyExists {
                        return Err(closed(err));
                    }
                }
            }
        }
        Ok(path)
    }
}

// Profile operations share the same account root as conversations but never
// need a model route or a chat session. A stale panel cannot edit a new account.
fn account_root(w: &WebviewWindow, owner: &str) -> PathBuf {
    w.state::<hm_core::StorageLocation>()
        .data_directory
        .join("dsh")
        .join(format!("{:x}", Sha256::digest(owner)))
}

static MANAGEMENT: Mutex<()> = Mutex::new(());
fn plugin_scope(owner: &str) -> String {
    format!(
        "{:x}",
        Sha256::digest(format!("anjian-plugins-v1\0{owner}"))
    )
}

#[tauri::command(async)]
pub fn dsh_plugins(
    window: WebviewWindow,
    case_id: String,
    request: Value,
    scope: Option<String>,
) -> Result<Value> {
    if window.label() != "main" || request["kind"] == "resolve-im" {
        return Err(error("permission_denied"));
    }
    // A sidebar snapshot and a foreground open may overlap. Serialize the
    // reads so opening the market never fails because of our own discovery.
    let _lock = if matches!(
        request["kind"].as_str(),
        Some("pages" | "client" | "list" | "detail" | "community" | "community-detail" | "search")
    ) {
        MANAGEMENT
            .lock()
            .map_err(|_| error("plugin_manager_busy"))?
    } else {
        MANAGEMENT
            .try_lock()
            .map_err(|_| error("plugin_manager_busy"))?
    };
    let owner = skill_owner(&window, &case_id)?;
    let key = plugin_scope(&owner);
    if request["kind"] != "list"
        && request["kind"] != "pages"
        && scope.as_deref() != Some(key.as_str())
    {
        return Err(error("sync_account_changed"));
    }
    let root = account_root(&window, &owner);
    if request["kind"] == "pages" && !root.join("home/profiles/sdk-preset/package.json").is_file() {
        return Ok(json!({"scope":key,"pages":[]}));
    }
    if request["name"] == "@xmanrui/dsh-im"
        && matches!(request["kind"].as_str(), Some("row" | "bundle" | "remove"))
        && window
            .state::<Sessions>()
            .0
            .lock()
            .map_err(closed)?
            .values()
            .any(|h| h.im_dir.is_some() && h.owner == owner)
    {
        return Err(error("请先停止 IM 机器人服务，再更改插件。"));
    }
    let mut output = runtime::plugins(&window, &root, &request)?;
    verify_owner(&window, &case_id, &owner)?;
    output["scope"] = Value::String(key);
    Ok(output)
}

fn scope(w: &WebviewWindow, case: &str, route: &Route) -> Result<(String, PathBuf, History)> {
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
    let root = account_root(w, &owner);
    let chat = root.join("chat").join(case);
    let mut dirs = inference::history_keys(w, route)?
        .into_iter()
        .map(|key| chat.join(format!("{:x}", Sha256::digest(key))));
    let dir = dirs
        .next()
        .ok_or_else(|| error("model_connection_required"))?;
    Ok((
        owner,
        root,
        History {
            dir,
            legacy: dirs.collect(),
        },
    ))
}
fn append_entry(history: &Path, value: &Value) -> Result<()> {
    static WRITER: Mutex<()> = Mutex::new(());
    let _guard = WRITER.lock().map_err(closed)?;
    let mut line = serde_json::to_vec(&value).map_err(closed)?;
    line.push(b'\n');
    fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(history)
        .and_then(|mut f| f.write_all(&line))
        .map_err(closed)?;
    Ok(())
}
#[tauri::command(async)]
pub fn dsh_pin_material(window: WebviewWindow, case_id: String, key: String) -> Result<FileRef> {
    let owner = skill_owner(&window, &case_id)?;
    let pin = harness::pin_material(&window.state::<crate::AppState>().0, &case_id, &key)?;
    verify_owner(&window, &case_id, &owner)?;
    Ok(pin)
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
pub fn dsh_pick_files(window: WebviewWindow) -> Result<Vec<String>> {
    if window.label() != "main" {
        return Err(error("permission_denied"));
    }
    let platform = window.state::<crate::platforms::NativeDrivers>();
    platform
        .manifest()
        .require(hm_runtime::Capability::LocalFilePicker)?;
    Ok(platform
        .local_filesystem
        .pick_files("选择要引用的文件", true)?
        .unwrap_or_default()
        .into_iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect())
}
#[tauri::command(async)]
pub fn dsh_history(
    window: WebviewWindow,
    case_id: String,
    route: Route,
    session: Option<String>,
    history_only: Option<bool>,
    skills_only: Option<bool>,
    scope_only: Option<bool>,
    transcript_only: Option<bool>,
) -> Result<Value> {
    let (owner, root, dir) = scope(&window, &case_id, &route)?;
    if scope_only == Some(true) {
        // The UI keys by case and this account digest. No log read or SDK start.
        // This digest never authorizes opening a transcript: scope() checks each request.
        let account = dir
            .dir
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(|| error("model_connection_required"))?;
        let key = Sha256::digest(format!("anjian-history-v1\0{owner}\0{account}"));
        verify_owner(&window, &case_id, &owner)?;
        return Ok(json!({"scope":format!("{key:x}"), "canPrepare":true}));
    }
    let rows;
    let mut skills = Vec::new();
    let mut view = Vec::new();
    let mut skill_error = None;
    if let Some(session) = session {
        let session = valid_id(&session)?;
        rows = entries(&dir.resolve(&session)?)?;
        // The only source for the resumed permission, plan and goal is the SDK log.
        // Conversation text remains readable if that log is unavailable.
        // A prepared host returns this projection from its single meter restore.
        if transcript_only != Some(true) {
            view = runtime::inspect(&window, &root, &case_id, Some(&session)).unwrap_or_default();
        }
    } else {
        rows = if skills_only == Some(true) {
            Vec::new()
        } else {
            history_index::list(&dir)?
        };
        if history_only != Some(true) {
            match runtime::inspect(&window, &root, &case_id, None) {
                Ok(catalog) => skills = catalog,
                Err(failure) => skill_error = Some(failure.code),
            }
        }
    }
    verify_owner(&window, &case_id, &owner)?;
    Ok(
        json!({"workspace":dunce::simplified(&root.join("work").join(&case_id)),"rows":rows,"view":view,"skills":skills,"skillError":skill_error,"installed":option_env!("ANJIAN_SDK_SHA").is_some()}),
    )
}
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImLaunch {
    scope: String,
    version: String,
}

#[tauri::command(async)]
pub fn dsh_open(
    window: WebviewWindow,
    case_id: String,
    route: Route,
    session: Option<String>,
    on_event: Channel<Value>,
    prepare: Option<bool>,
    im: Option<ImLaunch>,
) -> Result<Value> {
    let (owner, root, dir) = scope(&window, &case_id, &route)?;
    let _management;
    let im_dir = if let Some(launch) = im {
        if launch.scope != plugin_scope(&owner) || session.is_some() || prepare == Some(true) {
            return Err(error("sync_account_changed"));
        }
        // Resolving an installed robot is a read. Wait for any in-flight
        // sidebar discovery, then revalidate the account and plugin version.
        _management = MANAGEMENT
            .lock()
            .map_err(|_| error("plugin_manager_busy"))?;
        verify_owner(&window, &case_id, &owner)?;
        let result = runtime::plugins(
            &window,
            &root,
            &json!({"kind":"resolve-im","version":launch.version}),
        )?;
        verify_owner(&window, &case_id, &owner)?;
        Some(PathBuf::from(result["dir"].as_str().ok_or_else(|| {
            error("请确认 IM 机器人已安装并启用，然后刷新插件。")
        })?))
    } else {
        None
    };
    let resume = session.is_some();
    let session = match session {
        Some(id) => valid_id(&id)?,
        None => Uuid::new_v4().to_string(),
    };
    let history = if im_dir.is_some() {
        root.join("robots").join(&case_id).join("receipts.jsonl")
    } else {
        dir.resolve(&session)?
    };
    if resume && !history.is_file() {
        return Err(error("model_thread_changed"));
    }
    if im_dir.is_none() {
        fs::create_dir_all(&dir.dir).map_err(closed)?;
    }
    let id = Uuid::new_v4().to_string();
    // Pairings, credentials, sessions and files of an IM workspace are never
    // implicitly reused for another account, case or interactive conversation.
    let (home, cwd) = if im_dir.is_some() {
        let home = root.join("robots").join(&case_id);
        let cwd = home.join("im");
        (home, cwd)
    } else {
        (root.join("home"), root.join("work").join(&case_id))
    };
    let (efforts, image_input) = inference::model_capabilities(&window, &route)?;
    let host = Arc::new(Host {
        id: id.clone(),
        owner,
        efforts,
        image_input,
        route,
        session: session.clone(),
        home,
        im_dir,
        im_calls: Mutex::default(),
        cwd: cwd.clone(),
        case: case_id,
        window: window.clone(),
        history,
        output: on_event,
        input: Mutex::default(),
        active: AtomicBool::new(true),
        suspended: AtomicBool::new(prepare == Some(true)),
        pending: Mutex::default(),
        cancellations: Mutex::default(),
    });
    {
        let state = window.state::<Sessions>();
        let mut hosts = state.0.lock().map_err(closed)?;
        if hosts.len() >= 8
            || hosts
                .values()
                .any(|h| h.session == session || (host.im_dir.is_some() && h.im_dir.is_some()))
        {
            return Err(error("dsh_session_busy"));
        }
        hosts.insert(id.clone(), host.clone());
    }
    std::thread::spawn(move || {
        if let Err(e) = host.run(resume, prepare == Some(true)) {
            if host.active.load(Ordering::SeqCst) {
                host.event(json!({"type":"fatal","text":e.code}));
            }
        }
        host.stop();
        if let Ok(mut list) = host.window.state::<Sessions>().0.lock() {
            list.remove(&host.id);
        }
    });
    Ok(json!({"id":id,"session":session,"workspace":dunce::simplified(&cwd)}))
}
#[tauri::command(async)]
pub async fn dsh_dispatch(window: WebviewWindow, id: String, message: Value) -> Result<()> {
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
        // Allow the SDK writer to release its session lease before resuming
        // the same ID under a different model.
        for _ in 0..100 {
            if !window
                .state::<Sessions>()
                .0
                .lock()
                .map_err(closed)?
                .contains_key(&id)
            {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        return Ok(());
    }
    host.verify()?;
    if host.im_dir.is_some() && message["type"] != "answer" {
        return Err(error("permission_denied"));
    }
    let request = message["id"].as_str().ok_or_else(|| closed(()))?;
    match message["type"].as_str() {
        Some("query")
            if message["text"]
                .as_str()
                .is_some_and(|s| s.len() <= 256 * 1024) =>
        {
            let pins: Vec<FileRef> = message
                .get("attachments")
                .map(|a| serde_json::from_value(a.clone()))
                .transpose()
                .map_err(|_| error("research_arguments_invalid"))?
                .unwrap_or_default();
            let mut paths: Vec<String> = message
                .get("paths")
                .map(|a| serde_json::from_value(a.clone()))
                .transpose()
                .map_err(|_| error("research_arguments_invalid"))?
                .unwrap_or_default();
            if pins.is_empty()
                && paths.is_empty()
                && message["text"]
                    .as_str()
                    .is_none_or(|text| text.trim().is_empty())
            {
                return Err(error("research_arguments_invalid"));
            }
            if paths.iter().any(|p| {
                !Path::new(p).is_absolute() || p.chars().any(|c| c.is_control() || c == '"')
            }) {
                return Err(error("research_arguments_invalid"));
            }
            let mut copies = Vec::new();
            for pin in &pins {
                let (folder, file) = outputs::stage_material(&host, pin)?;
                paths.push(
                    dunce::simplified(&file)
                        .to_str()
                        .ok_or_else(|| error("agent_workspace_path"))?
                        .to_owned(),
                );
                copies.push(folder);
            }
            host.verify()?;
            host.suspended.store(false, Ordering::SeqCst);
            host.send(json!({"type":"query","paths":paths,"id":request,"text":message["text"]}))?;
            for copy in copies {
                let _ = copy.keep();
            }
            Ok(())
        }
        Some("park") => {
            host.suspended.store(true, Ordering::SeqCst);
            Ok(())
        }
        Some("activate") => {
            host.suspended.store(false, Ordering::SeqCst);
            host.send(json!({"type":"activate"}))
        }
        Some("control") => {
            let operation = message["operation"].as_str().unwrap_or_default();
            if operation == "page" {
                let choice = &message["text"];
                if !message["message"]
                    .as_str()
                    .is_some_and(|s| !s.is_empty() && s.len() <= 256)
                    || !matches!(
                        choice["verb"].as_str(),
                        Some("create" | "undo" | "cancel" | "restore" | "dismiss")
                    )
                    || !matches!(
                        choice["slot"].as_str(),
                        Some("sidebar-left" | "sidebar-right" | "page")
                    )
                {
                    return Err(error("research_arguments_invalid"));
                }
                return host.send(json!({"type":"control","id":request,"operation":"page",
                    "message":message["message"],"text":{"verb":choice["verb"],"slot":choice["slot"]}}));
            }
            if operation != "cancel"
                && (!matches!(operation, "edit" | "remove" | "steer")
                    || !message["message"]
                        .as_str()
                        .is_some_and(|s| !s.is_empty() && s.len() <= 256)
                    || (operation == "edit"
                        && !message["text"]
                            .as_str()
                            .is_some_and(|s| !s.trim().is_empty() && s.len() <= 256 * 1024)))
            {
                return Err(error("research_arguments_invalid"));
            }
            host.send(json!({"type":"control","id":request,"operation":operation,
                "message":message["message"],"text":message["text"]}))
        }
        Some("answer") => {
            if let Some(pending) = host.pending.lock().map_err(closed)?.remove(request) {
                pending.send(message["value"].clone()).map_err(closed)
            } else {
                host.send(json!({"type":"answer","id":request,"value":message["value"]}))
            }
        }
        _ => Err(error("research_arguments_invalid")),
    }
}
impl Host {
    fn tool_scope(&self) -> harness::access::Scope<'_> {
        use harness::access::{Channel, Scope};
        let channel = if self.im_dir.is_some() {
            Channel::Remote
        } else {
            Channel::Desktop
        };
        Scope::new(&self.case, channel)
    }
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
        append_entry(&self.history, &value)?;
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
            if let Ok(mut calls) = self.im_calls.lock() {
                calls.clear()
            }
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
    fn run(self: &Arc<Self>, resume: bool, prepare: bool) -> Result<()> {
        let mut child = self.spawn()?;
        *self.input.lock().map_err(closed)? = child.stdin.take();
        let output = child.stdout.take().ok_or_else(|| closed(()))?;
        let result = (|| {
            self.verify()?;
            self.send(json!({"type":"start","imDir":self.im_dir,"prepare":prepare,"session":self.session,"resume":resume,"home":self.home,"cwd":self.cwd,"tools":self.tool_scope().tools(),
                "imageInput":self.image_input,"efforts":self.efforts,"effort":self.route.reasoning_effort,"model":self.route.model,"responses":self.route.provider=="chatgpt","window":self.route.window_tokens}))?;
            for line in BufReader::new(output).lines() {
                let line = line.map_err(closed)?;
                let payload = if self.im_dir.is_some() {
                    let Some(value) = line.strip_prefix("ANJIAN_IM ") else {
                        continue;
                    };
                    value
                } else {
                    &line
                };
                let mut message: Value = serde_json::from_str(payload).map_err(closed)?;
                if !self.active.load(Ordering::SeqCst) {
                    break;
                }
                self.verify()?;
                let id = message["id"].as_str().unwrap_or_default().to_owned();
                match message["type"].as_str() {
                    Some("ready") if self.im_dir.is_some()=>self.event(json!({"type":"ready","panel":format!("https://anjian-im.localhost/{}/", self.id)})),
                    Some("im_result") if self.im_dir.is_some()=>{
                        if let Some(call)=self.im_calls.lock().map_err(closed)?.remove(&id) {let _=call.send(message);}
                    }
                    Some("entry") if self.im_dir.is_some() => self.event(message),
                    Some("entry") => self.record(message)?,
                    // A cold reader or idle writer cannot start a model call
                    // or operate on a case while another topic is visible.
                    Some("model" | "tool") if self.suspended.load(Ordering::SeqCst) => {
                        return Err(closed(()));
                    }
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
                                        if let Err(e)=host.forward(&id,message["body"].take(),message["affinity"].take()).await{
                                            let _=host.send(json!({"type":"end","id":id,"error":e.code}));
                                        }
                                    }else{
                                        let res=host.tool(&id,message["name"].as_str().unwrap_or(""),message["args"].clone()).await;
                                        let value=res.unwrap_or_else(|e|match e.detail {Some(detail)=>json!({"error":e.code,"detail":detail}),None=>json!({"error":e.code})});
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
