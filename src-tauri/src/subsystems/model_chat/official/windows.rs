use super::failure;
use hm_application::model_chat::providers::website::{Page, Readout, Target, WEB_HOME};
use hm_runtime::platform::DriverResult;
use std::path::{Path, PathBuf};
use tauri::{
    webview::{DownloadEvent, NewWindowResponse},
    AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};
use tokio::time::{sleep, timeout, Duration, Instant};

const LABEL: &str = "zhihe-workspace";
const DOCUMENT_LABEL: &str = "zhihe-document-preview";
const CHAT_VIEWS: [&str; 2] = ["zhihe-chat-1", "zhihe-chat-2"];
const BRIDGE: &str = include_str!("page.js");
pub struct OfficialPage(WebviewWindow, Vec<super::OriginalFile>);
#[derive(Default)]
pub(super) struct Downloads {
    slot: std::sync::Mutex<Option<Transfer>>,
}
struct Transfer {
    path: std::path::PathBuf,
    expected: String,
    started: Option<Url>,
    link: Option<tokio::sync::oneshot::Sender<Url>>,
    finished: Option<tokio::sync::oneshot::Sender<bool>>,
}
impl Downloads {
    fn download_window(&self, url: Url) {
        if !document_host(&url) {
            return;
        }
        if let Ok(mut lock) = self.slot.lock() {
            if let Some(t) = lock.as_mut().filter(|t| t.started.is_none()) {
                if let Some(tx) = t.link.take() {
                    t.started = Some(url.clone());
                    let _ = tx.send(url);
                }
            }
        }
    }
    fn event(&self, event: DownloadEvent<'_>) -> bool {
        let Ok(mut lock) = self.slot.lock() else {
            return false;
        };
        let Some(t) = lock.as_mut() else { return false };
        match event {
            DownloadEvent::Requested { url, destination }
                if t.started.is_none()
                    && destination
                        .file_name()
                        .and_then(|s| s.to_str())
                        .is_some_and(|s| s.eq_ignore_ascii_case(&t.expected))
                    && (url.scheme() == "https"
                        || (url.scheme() == "blob"
                            && url.origin().ascii_serialization() == "https://www.zhiexa.com")) =>
            {
                *destination = t.path.clone();
                t.started = Some(url);
                true
            }
            DownloadEvent::Finished { path, success, url }
                if t.started.as_ref() == Some(&url)
                    && (!success || path.as_ref() == Some(&t.path)) =>
            {
                if let Some(tx) = t.finished.take() {
                    let _ = tx.send(success);
                }
                true
            }
            _ => false,
        }
    }
}
fn document_host(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(
            url.host_str(),
            Some(
                "share-file.zhiexa.com"
                    | "zhiheai-document-private-sh.oss-cn-shanghai.aliyuncs.com"
            )
        )
}

async fn download_link(url: Url) -> DriverResult<Vec<u8>> {
    // Use the link issued by this file card without carrying account credentials.
    let failed = |_| failure("model_document_download");
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(45))
        .build()
        .map_err(failed)?;
    let mut response = client
        .get(url)
        .header(reqwest::header::REFERER, "https://www.zhiexa.com/")
        .send()
        .await
        .map_err(failed)?
        .error_for_status()
        .map_err(failed)?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(failed)? {
        if bytes.len() + chunk.len() > 32 * 1024 * 1024 {
            return Err(failure("research_attachment_large"));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}
struct ArmedDownload<'a>(&'a Downloads);
impl Drop for ArmedDownload<'_> {
    fn drop(&mut self) {
        if let Ok(mut slot) = self.0.slot.lock() {
            slot.take();
        }
    }
}
fn official(u: &Url) -> bool {
    u.scheme() == "https"
        && u.host_str() == Some("www.zhiexa.com")
        && u.port().is_none()
        && u.username().is_empty()
        && u.password().is_none()
}
fn chat_url(cid: Option<&str>) -> Url {
    let mut url = Url::parse(WEB_HOME).unwrap();
    if let Some(cid) = cid {
        url.set_path("/agents/agent");
        url.query_pairs_mut().append_pair("cid", cid);
    }
    url
}
pub fn existing(app: &AppHandle) -> Option<OfficialPage> {
    app.get_webview_window(LABEL)
        .map(|w| OfficialPage(w, Vec::new()))
}
pub(super) fn chat_view(app: &AppHandle) -> DriverResult<OfficialPage> {
    let account = app.state::<super::MainAccount>();
    let mut active = account
        .active_chat_window
        .lock()
        .map_err(|_| failure("research_unavailable"))?;
    if let Some(view) = active.and_then(|label| app.get_webview_window(label)) {
        return Ok(OfficialPage(view, Vec::new()));
    }
    *active = None;
    existing(app).ok_or_else(|| failure("model_login_required"))
}

pub(super) fn close_alternate_chat_views(app: &AppHandle) -> DriverResult<()> {
    for label in CHAT_VIEWS {
        if let Some(window) = app.get_webview_window(label) {
            window.destroy().map_err(|_| failure("main_chat_window"))?;
        }
    }
    *app.state::<super::MainAccount>()
        .active_chat_window
        .lock()
        .map_err(|_| failure("research_unavailable"))? = None;
    Ok(())
}
// This is the application's WebView2 profile, isolated from Edge, the case
// database, backups and the main window. The marker contains no site data.
fn profile_dir(app: &AppHandle) -> DriverResult<PathBuf> {
    app.path()
        .app_local_data_dir()
        .map(|dir| dir.join("zhihe-webview"))
        .map_err(|_| failure("model_profile_unavailable"))
}
const REMEMBERED: &str = "remember-login";

fn remember(dir: &Path) -> DriverResult<()> {
    std::fs::write(dir.join(REMEMBERED), uuid::Uuid::new_v4().to_string())
        .map_err(|_| failure("model_profile_unavailable"))
}

// Only the local login generation is persisted, never a cookie or a remote
// model name. The web service manages the model for this route.
fn managed_route(dir: &Path) -> DriverResult<String> {
    let marker = dir.join(REMEMBERED);
    let id = std::fs::read_to_string(&marker).map_err(|_| failure("model_login_required"))?;
    if id.is_empty() {
        // Older installations used a zero-byte marker. Called under the
        // window lifecycle lock so concurrent readers see the same upgrade.
        remember(dir)?;
        return std::fs::read_to_string(marker).map_err(|_| failure("model_profile_unavailable"));
    }
    uuid::Uuid::parse_str(&id).map_err(|_| failure("model_profile_unavailable"))?;
    Ok(id)
}

pub(super) fn current_route(app: &AppHandle) -> DriverResult<String> {
    managed_route(&profile_dir(app)?)
}

#[test]
fn task_route_follows_the_remembered_login() {
    let profile = tempfile::tempdir().unwrap();
    let dir = profile.path();
    assert!(managed_route(dir).is_err());
    std::fs::write(dir.join(REMEMBERED), []).unwrap();
    let old = managed_route(dir).unwrap();
    assert_eq!(managed_route(dir).unwrap(), old);
    std::fs::remove_file(dir.join(REMEMBERED)).unwrap();
    assert!(managed_route(dir).is_err());
    remember(dir).unwrap();
    assert_ne!(managed_route(dir).unwrap(), old);
    std::fs::write(dir.join(REMEMBERED), "damaged").unwrap();
    assert!(managed_route(dir).is_err());
}

pub(super) fn remembered_view(app: &AppHandle) -> DriverResult<Option<OfficialPage>> {
    if let Some(page) = existing(app) {
        return Ok(Some(page));
    }
    let dir = profile_dir(app)?;
    if !dir
        .join(REMEMBERED)
        .try_exists()
        .map_err(|_| failure("model_profile_unavailable"))?
    {
        return Ok(None);
    }
    build(app, dir, false, LABEL, Url::parse(WEB_HOME).unwrap()).map(Some)
}

pub(super) fn document_view(
    app: &AppHandle,
    source: &hm_application::model_chat::documents::Source,
) -> DriverResult<OfficialPage> {
    let (cid, _, _) =
        hm_application::model_chat::providers::website::Conversation::document_target(source)?;
    let dir = profile_dir(app)?;
    if !dir
        .join(REMEMBERED)
        .try_exists()
        .map_err(|_| failure("model_profile_unavailable"))?
    {
        return Err(failure("model_login_required"));
    }
    if let Some(view) = app.get_webview_window(DOCUMENT_LABEL) {
        return Ok(OfficialPage(view, Vec::new()));
    }
    build(app, dir, false, DOCUMENT_LABEL, chat_url(Some(&cid)))
}
pub(super) fn close_document_view(app: &AppHandle) -> DriverResult<()> {
    if let Some(view) = app.get_webview_window(DOCUMENT_LABEL) {
        view.destroy().map_err(|_| failure("main_chat_window"))?;
    }
    Ok(())
}

pub(super) fn open(app: &AppHandle) -> DriverResult<OfficialPage> {
    let failed = |_| failure("main_chat_window");
    let dir = profile_dir(app)?;
    let page = match existing(app) {
        Some(page) => {
            page.0.show().map_err(failed)?;
            page.0.unminimize().map_err(failed)?;
            page.0.set_focus().map_err(failed)?;
            page
        }
        None => build(app, dir.clone(), true, LABEL, Url::parse(WEB_HOME).unwrap())?,
    };
    remember(&dir)?;
    app.state::<super::MainAccount>()
        .fold_after_login
        .store(true, std::sync::atomic::Ordering::SeqCst);
    Ok(page)
}

fn build(
    app: &AppHandle,
    dir: PathBuf,
    visible: bool,
    label: &'static str,
    url: Url,
) -> DriverResult<OfficialPage> {
    let view = WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
        .title("案笺 · 智合账号授权（www.zhiexa.com）")
        .inner_size(1100.0, 760.0)
        .visible(visible)
        .focused(visible)
        .data_directory(dir)
        .additional_browser_args("--no-proxy-server")
        .devtools(false)
        .on_navigation(official)
        .on_new_window({
            let app = app.clone();
            move |url, _| {
                if label == DOCUMENT_LABEL {
                    app.state::<super::MainAccount>()
                        .downloads
                        .download_window(url);
                }
                NewWindowResponse::Deny
            }
        })
        .on_download(move |view, event| {
            label == DOCUMENT_LABEL && view.state::<super::MainAccount>().downloads.event(event)
        })
        .build()
        .map_err(|_| failure("main_chat_window"))?;
    Ok(OfficialPage(view, Vec::new()))
}
impl OfficialPage {
    // A separate composer can address the same server conversation without editing another draft.
    // Keep the successful view for replies, form choices, and recovery after a lost callback.
    async fn prepare_in_new_view(&mut self, t: &Target<'_>) -> DriverResult<()> {
        let app = self.0.app_handle();
        let label = if self.0.label() == CHAT_VIEWS[0] {
            CHAT_VIEWS[1]
        } else {
            CHAT_VIEWS[0]
        };
        let mut next = build(app, profile_dir(app)?, false, label, chat_url(t.cid))?;
        next.1 = std::mem::take(&mut self.1);
        let screen = if t.cid.is_some() { "thread" } else { "home" };
        let prepared = async {
            next.wait(screen, t, 20, screen).await?;
            next.prepare_composer(t).await
        }
        .await;
        if let Err(error) = prepared {
            let _ = next.0.destroy();
            return Err(error);
        }
        // Only app-created, hidden chat views can be retired. The account view keeps its draft.
        if CHAT_VIEWS.contains(&self.0.label()) {
            if self.0.destroy().is_err() {
                let _ = next.0.destroy();
                return Err(failure("main_chat_window"));
            }
        }
        *app.state::<super::MainAccount>()
            .active_chat_window
            .lock()
            .map_err(|_| failure("research_unavailable"))? = Some(label);
        *self = next;
        Ok(())
    }

    async fn prepare_composer(&self, t: &Target<'_>) -> DriverResult<()> {
        self.wait("fill", t, 12, "filled").await?;
        if !self.1.is_empty() {
            match self.inspect("attach", Some(t)).await?.state.as_str() {
                "attached" => (),
                "dirty" => return Err(failure("main_chat_dirty")),
                _ => return Err(failure("main_chat_upload")),
            }
            self.wait("uploads", t, 65, "uploaded").await?;
        }
        self.wait("canSend", t, 5, "armed").await?;
        Ok(())
    }
    fn choice_payload(
        interaction: &hm_application::model_chat::Interaction,
        decision: &hm_application::model_chat::Decision,
    ) -> serde_json::Value {
        serde_json::json!({
            "prompt": interaction.prompt, "options": interaction.options, "multiple": interaction.multiple,
            "groups": interaction.groups, "selected": decision.selected
        })
    }
    pub(super) async fn document(
        &self,
        source: &hm_application::model_chat::documents::Source,
    ) -> DriverResult<Vec<u8>> {
        use hm_application::model_chat::providers::website::Conversation;
        use std::io::Read;
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            match self.status().await {
                Ok("ready") => break,
                Ok("login") => return Err(failure("model_login_required")),
                Err(e) if e.code != "main_chat_window" && e.code != "main_chat_layout" => {
                    return Err(e)
                }
                _ if Instant::now() >= deadline => return Err(failure("main_chat_window")),
                _ => sleep(Duration::from_millis(200)).await,
            }
        }
        let (cid, ordinal, question) = Conversation::document_target(source)?;
        let target = Target {
            cid: Some(&cid),
            round: None,
            count: ordinal,
            previous_question: None,
            question,
        };
        self.visit_thread(&cid, &target).await?;
        let act = |op| self.inspect_document(op, Some(&target), Some(&source.name));
        let check = |state: &str| match state {
            "changed" => Err(failure("model_conversation_changed")),
            "login" => Err(failure("model_login_required")),
            "missing" => Err(failure("model_document_missing")),
            _ => Ok(()),
        };
        let end = Instant::now() + Duration::from_secs(12);
        loop {
            let read = act("openDocument").await?;
            if read.state == "opened" {
                break;
            }
            if read.state != "missing" || Instant::now() >= end {
                check(&read.state)?;
            }
            if Instant::now() >= end {
                return Err(failure("model_document_missing"));
            }
            sleep(Duration::from_millis(250)).await;
        }
        let dir = tempfile::tempdir().map_err(|_| failure("storage_unavailable"))?;
        let path = dir.path().join("download.docx");
        let account = self.0.state::<super::MainAccount>();
        let (tx, rx) = tokio::sync::oneshot::channel();
        let (link_tx, link_rx) = tokio::sync::oneshot::channel();
        {
            let mut slot = account
                .downloads
                .slot
                .lock()
                .map_err(|_| failure("research_unavailable"))?;
            if slot.is_some() {
                return Err(failure("research_unavailable"));
            }
            *slot = Some(Transfer {
                path: path.clone(),
                expected: source.name.clone(),
                started: None,
                link: Some(link_tx),
                finished: Some(tx),
            });
        }
        let _armed = ArmedDownload(&account.downloads);
        let end = Instant::now() + Duration::from_secs(15);
        loop {
            let read = act("downloadDocument").await?;
            if read.state == "downloading" {
                break;
            }
            check(&read.state)?;
            if Instant::now() >= end {
                return Err(failure("model_document_download"));
            }
            sleep(Duration::from_millis(250)).await;
        }
        tokio::select! {
            Ok(url) = link_rx => return download_link(url).await,
            result = rx => if !matches!(result, Ok(true)) { return Err(failure("model_document_download")); },
            _ = sleep(Duration::from_secs(60)) => return Err(failure("model_document_download")),
        }
        let file = std::fs::File::open(path).map_err(|_| failure("model_document_download"))?;
        let limit = 32 * 1024 * 1024;
        if file
            .metadata()
            .map_err(|_| failure("model_document_download"))?
            .len()
            > limit
        {
            return Err(failure("research_attachment_large"));
        }
        let mut bytes = Vec::new();
        file.take(limit + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| failure("model_document_download"))?;
        Ok(bytes)
    }
    async fn visit_thread(&self, cid: &str, target: &Target<'_>) -> DriverResult<()> {
        let current = self.0.url().map_err(|_| failure("main_chat_window"))?;
        if current.path().trim_end_matches('/') != "/agents/agent"
            || !current
                .query_pairs()
                .any(|(k, v)| (k == "cid" || k == "conversation") && v == cid)
        {
            self.0
                .navigate(chat_url(Some(cid)))
                .map_err(|_| failure("main_chat_window"))?;
            self.wait("thread", target, 20, "thread").await?;
        }
        Ok(())
    }
    pub(super) fn set_files(&mut self, files: Vec<super::OriginalFile>) {
        self.1 = files;
    }
    pub fn fold(&self, main: &WebviewWindow) -> DriverResult<()> {
        let foreground = self.0.is_focused().unwrap_or(false);
        self.0.hide().map_err(|_| failure("main_chat_window"))?;
        if foreground {
            let _ = main.set_focus();
        }
        Ok(())
    }
    pub(super) async fn forget(self) -> DriverResult<()> {
        use webview2_com::{
            ClearBrowsingDataCompletedHandler,
            Microsoft::Web::WebView2::Win32::{ICoreWebView2Profile2, ICoreWebView2_13},
        };
        use windows_core::Interface;

        let dir = profile_dir(self.0.app_handle())?;
        let (done, result) = tokio::sync::oneshot::channel::<bool>();
        // Tauri's clear_all_browsing_data returns when the request is queued.
        // Keep this isolated profile alive until WebView2 confirms completion.
        self.0
            .with_webview(move |view| {
                let profile = unsafe {
                    view.controller()
                        .CoreWebView2()
                        .and_then(|view| view.cast::<ICoreWebView2_13>())
                        .and_then(|view| view.Profile())
                        .and_then(|profile| profile.cast::<ICoreWebView2Profile2>())
                };
                if let Ok(profile) = profile {
                    let callback =
                        ClearBrowsingDataCompletedHandler::create(Box::new(move |status| {
                            let _ = done.send(status.is_ok());
                            Ok(())
                        }));
                    // An immediate COM error drops the callback and closes the channel.
                    let _ = unsafe { profile.ClearBrowsingDataAll(&callback) };
                }
            })
            .map_err(|_| failure("main_chat_forget"))?;
        if !matches!(timeout(Duration::from_secs(30), result).await, Ok(Ok(true))) {
            return Err(failure("main_chat_forget"));
        }
        match std::fs::remove_file(dir.join(REMEMBERED)) {
            Ok(()) => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(_) => return Err(failure("main_chat_forget")),
        }
        self.0.destroy().map_err(|_| failure("main_chat_window"))
    }
    async fn inspect(&self, op: &str, target: Option<&Target<'_>>) -> DriverResult<Readout> {
        self.inspect_document(op, target, None).await
    }
    async fn inspect_document(
        &self,
        op: &str,
        target: Option<&Target<'_>>,
        document: Option<&str>,
    ) -> DriverResult<Readout> {
        self.inspect_controls(op, target, document, None).await
    }
    async fn inspect_controls(
        &self,
        op: &str,
        target: Option<&Target<'_>>,
        document: Option<&str>,
        choice: Option<&serde_json::Value>,
    ) -> DriverResult<Readout> {
        if !official(&self.0.url().map_err(|_| failure("main_chat_window"))?) {
            return Err(failure("main_chat_window"));
        }
        let names: Vec<_> = self.1.iter().map(|f| &f.name).collect();
        let files = if op == "attach" { Some(&self.1) } else { None };
        let isolated_composer = CHAT_VIEWS.contains(&self.0.label());
        let args = serde_json::to_string(&(
            op,
            target,
            names,
            files,
            document,
            choice,
            isolated_composer,
        ))
        .map_err(|_| failure("research_arguments_invalid"))?;
        let js = format!("({BRIDGE})(...{args})");
        let (tx, rx) = tokio::sync::oneshot::channel();
        let tx = std::sync::Mutex::new(Some(tx));
        self.0
            .eval_with_callback(js, move |v| {
                if let Ok(mut tx) = tx.lock() {
                    if let Some(tx) = tx.take() {
                        let _ = tx.send(v);
                    }
                }
            })
            .map_err(|_| failure("main_chat_window"))?;
        let raw = timeout(Duration::from_secs(5), rx)
            .await
            .ok()
            .and_then(Result::ok)
            .ok_or_else(|| failure("main_chat_window"))?;
        // Navigation after the click can destroy a document before its callback runs.
        if raw.is_empty() || raw == "null" {
            return Err(failure("main_chat_window"));
        }
        serde_json::from_str(&raw).map_err(|_| failure("main_chat_layout"))
    }
    pub async fn status(&self) -> DriverResult<&'static str> {
        match self.inspect("status", None).await?.state.as_str() {
            "ready" => Ok("ready"),
            "login" => Ok("login"),
            _ => Ok("loading"),
        }
    }
    async fn wait(
        &self,
        op: &str,
        target: &Target<'_>,
        seconds: u64,
        wanted: &str,
    ) -> DriverResult<Readout> {
        let end = Instant::now() + Duration::from_secs(seconds);
        let mut stable: Option<(Readout, Instant)> = None;
        loop {
            if Instant::now() >= end {
                return Err(failure(if op == "uploads" {
                    "main_chat_upload"
                } else if matches!(op, "reply" | "anchor" | "resume") {
                    "model_reply_pending"
                } else {
                    "main_chat_layout"
                }));
            }
            let mut r = match self.inspect(op, Some(target)).await {
                Ok(r) => r,
                Err(e)
                    if matches!(op, "home" | "thread" | "reply" | "anchor" | "resume")
                        && (e.code == "main_chat_window" || e.code == "main_chat_layout") =>
                {
                    stable = None;
                    sleep(Duration::from_millis(400)).await;
                    continue;
                }
                Err(e) => return Err(e),
            };
            if r.state != "settling" && r.state != "absent" {
                stable = None;
            }
            match r.state.as_str() {
                s if s == wanted => return Ok(r),
                "dailyAllowance" if op == "anchor" => return Ok(r),
                "choice" if op == "reply" => return Ok(r),
                "current" if op == "next" => return Ok(r),
                "absent" if op == "resume" => {
                    if stable.is_some() {
                        return Err(failure("model_delivery_absent"));
                    }
                    stable = Some((r, Instant::now()));
                    sleep(Duration::from_millis(1200)).await;
                }
                "settling" if op == "reply" => {
                    match &stable {
                        Some((old, since))
                            if old.cid == r.cid
                                && old.round == r.round
                                && old.count == r.count
                                && old.answer == r.answer
                                && old.documents == r.documents =>
                        {
                            if since.elapsed() >= Duration::from_millis(1400) {
                                r.state = "done".into();
                                return Ok(r);
                            }
                        }
                        _ => stable = Some((r, Instant::now())),
                    }
                    sleep(Duration::from_millis(350)).await;
                }
                "login" => return Err(failure("model_login_required")),
                "changed" => return Err(failure("model_conversation_changed")),
                "blocked" => return Err(failure("model_action_required")),
                "dailyLimit" => return Err(failure("model_quota_exhausted")),
                "failed" => return Err(failure("model_turn_ended")),
                "oversize" => return Err(failure("research_protocol_invalid")),
                "dirty" => return Err(failure("main_chat_dirty")),
                "uploadFailed" => return Err(failure("main_chat_upload")),
                "layout" => return Err(failure("main_chat_layout")),
                "waiting" if Instant::now() < end => sleep(Duration::from_millis(350)).await,
                _ => {
                    return Err(failure(if op == "reply" {
                        "model_reply_pending"
                    } else {
                        "main_chat_layout"
                    }))
                }
            }
        }
    }
}
impl Page for OfficialPage {
    fn owns_unanchored(&self, request: &str) -> bool {
        self.0
            .state::<super::MainAccount>()
            .last_request
            .lock()
            .is_ok_and(|r| r.as_deref() == Some(request))
    }
    async fn next(&self, t: &Target<'_>) -> DriverResult<Readout> {
        self.visit_thread(
            t.cid.ok_or_else(|| failure("model_conversation_changed"))?,
            t,
        )
        .await?;
        self.wait("next", t, 12, "next").await
    }
    async fn prepare(&mut self, t: &Target<'_>) -> DriverResult<()> {
        if self.status().await? != "ready" {
            return Err(failure("model_login_required"));
        }
        if t.cid.is_none() {
            // Begin only on a fresh home composer. Never adopt an existing history from the site.
            if self.inspect("home", Some(t)).await?.state != "home" {
                self.0
                    .navigate(Url::parse(WEB_HOME).unwrap())
                    .map_err(|_| failure("main_chat_window"))?;
                self.wait("home", t, 20, "home").await?;
            }
        }
        if let Some(cid) = t.cid {
            self.visit_thread(cid, t).await?;
        }
        match self.prepare_composer(t).await {
            Err(error) if error.code == "main_chat_dirty" => self.prepare_in_new_view(t).await,
            result => result,
        }
    }
    async fn submit(&self, t: &Target<'_>) -> DriverResult<()> {
        // This call is made exactly once, even if the callback is lost.
        match self.inspect("send", Some(t)).await {
            Ok(r) if r.state == "sent" => Ok(()),
            Ok(r) if r.state == "dailyLimit" => Err(failure("model_quota_exhausted")),
            // The click may already have navigated to the answer. Observe it without clicking again.
            Err(e) if e.code == "main_chat_window" || e.code == "main_chat_layout" => Ok(()),
            Ok(_) => Err(failure("model_delivery_absent")),
            Err(e) => Err(e),
        }
    }
    async fn anchor(&self, t: &Target<'_>) -> DriverResult<Readout> {
        self.wait("anchor", t, 30, "anchored").await
    }
    async fn claim_daily_allowance(&self, t: &Target<'_>) -> DriverResult<()> {
        match self.inspect("claimDailyAllowance", Some(t)).await {
            Ok(read) if read.state == "claimed" => Ok(()),
            Ok(read) if read.state == "dailyLimit" => Err(failure("model_quota_exhausted")),
            Err(e) if e.code == "main_chat_window" => Ok(()),
            _ => Err(failure("model_action_required")),
        }
    }
    async fn resume(&self, t: &Target<'_>) -> DriverResult<()> {
        if let Some(cid) = t.cid {
            self.visit_thread(cid, t).await?;
        }
        self.wait("resume", t, 20, "anchored").await.map(|_| ())
    }
    async fn prepare_choice(
        &self,
        t: &Target<'_>,
        interaction: &hm_application::model_chat::Interaction,
        decision: &hm_application::model_chat::Decision,
    ) -> DriverResult<()> {
        let mut payload = Self::choice_payload(interaction, decision);
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            let r = self
                .inspect_controls("prepareChoice", Some(t), None, Some(&payload))
                .await?;
            match r.state.as_str() {
                "readyChoice" => return Ok(()),
                "selected" => {
                    payload["awaitingIndex"] = r.pending_index.into();
                    sleep(Duration::from_millis(100)).await;
                }
                "login" => return Err(failure("model_login_required")),
                _ => return Err(failure("model_choice_changed")),
            }
        }
        Err(failure("model_choice_not_ready"))
    }
    async fn choose(
        &self,
        t: &Target<'_>,
        interaction: &hm_application::model_chat::Interaction,
        decision: &hm_application::model_chat::Decision,
    ) -> DriverResult<()> {
        let payload = Self::choice_payload(interaction, decision);
        match self
            .inspect_controls("choose", Some(t), None, Some(&payload))
            .await?
            .state
            .as_str()
        {
            "chosen" => Ok(()),
            _ => Err(failure("model_choice_changed")),
        }
    }
    async fn receive(&self, t: &Target<'_>) -> DriverResult<Readout> {
        self.wait("reply", t, 180, "done").await
    }
}
