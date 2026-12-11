use super::failure;
use hm_application::model_chat::providers::website::{Page, Readout, Target, WEB_HOME};
use hm_runtime::platform::DriverResult;
use tauri::{
    webview::NewWindowResponse, AppHandle, Manager, Url, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};
use tokio::time::{sleep, timeout, Duration, Instant};

const LABEL: &str = "zhihe-workspace";
const BRIDGE: &str = include_str!("page.js");
pub struct OfficialPage(WebviewWindow, Vec<super::OriginalFile>);
fn official(u: &Url) -> bool {
    u.scheme() == "https"
        && u.host_str() == Some("www.zhiexa.com")
        && u.port().is_none()
        && u.username().is_empty()
        && u.password().is_none()
}
pub fn existing(app: &AppHandle) -> Option<OfficialPage> {
    app.get_webview_window(LABEL)
        .map(|w| OfficialPage(w, Vec::new()))
}
pub(crate) fn open(app: &AppHandle) -> DriverResult<OfficialPage> {
    let failed = |_| failure("main_chat_window");
    if let Some(page) = existing(app) {
        page.0.show().map_err(failed)?;
        page.0.unminimize().map_err(failed)?;
        page.0.set_focus().map_err(failed)?;
        return Ok(page);
    }
    let url = Url::parse(WEB_HOME).expect("fixed official URL");
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(failed)?
        .join("zhihe-webview");
    let view = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::External(url))
        .title("案笺 · 智合官方工作台（www.zhiexa.com）")
        .inner_size(1100.0, 760.0)
        .data_directory(dir)
        .incognito(true)
        .devtools(false)
        .on_navigation(official)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_download(|_, _| false)
        .build()
        .map_err(failed)?;
    app.state::<super::MainAccount>()
        .1
        .store(true, std::sync::atomic::Ordering::SeqCst);
    Ok(OfficialPage(view, Vec::new()))
}
impl OfficialPage {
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
    pub fn close(self) -> DriverResult<()> {
        self.0.destroy().map_err(|_| failure("main_chat_window"))
    }
    async fn inspect(&self, op: &str, target: Option<&Target<'_>>) -> DriverResult<Readout> {
        if !official(&self.0.url().map_err(|_| failure("main_chat_window"))?) {
            return Err(failure("main_chat_window"));
        }
        let names: Vec<_> = self.1.iter().map(|f| &f.name).collect();
        let files = if op == "attach" { Some(&self.1) } else { None };
        let args = serde_json::to_string(&(op, target, names, files))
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
                } else if op == "reply" {
                    "main_chat_uncertain"
                } else {
                    "main_chat_layout"
                }));
            }
            let mut r = match self.inspect(op, Some(target)).await {
                Ok(r) => r,
                Err(e)
                    if op == "reply"
                        && (e.code == "main_chat_window" || e.code == "main_chat_layout") =>
                {
                    stable = None;
                    sleep(Duration::from_millis(400)).await;
                    continue;
                }
                Err(e) => return Err(e),
            };
            if r.state != "settling" {
                stable = None;
            }
            match r.state.as_str() {
                s if s == wanted => return Ok(r),
                "settling" if op == "reply" => {
                    match &stable {
                        Some((old, since))
                            if old.cid == r.cid
                                && old.round == r.round
                                && old.count == r.count
                                && old.answer == r.answer =>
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
                "login" => return Err(failure("main_chat_login")),
                "changed" => return Err(failure("main_chat_changed")),
                "blocked" => return Err(failure("main_chat_action")),
                "failed" => return Err(failure("research_remote_error")),
                "oversize" => return Err(failure("research_protocol_invalid")),
                "dirty" => return Err(failure("main_chat_dirty")),
                "uploadFailed" => return Err(failure("main_chat_upload")),
                "layout" => return Err(failure("main_chat_layout")),
                "waiting" if Instant::now() < end => sleep(Duration::from_millis(350)).await,
                _ => {
                    return Err(failure(if op == "reply" {
                        "main_chat_uncertain"
                    } else {
                        "main_chat_layout"
                    }))
                }
            }
        }
    }
}
impl Page for OfficialPage {
    async fn prepare(&self, t: &Target<'_>) -> DriverResult<()> {
        if self.status().await? != "ready" {
            return Err(failure("main_chat_login"));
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
            let current = self.0.url().map_err(|_| failure("main_chat_window"))?;
            if current.path().trim_end_matches('/') != "/agents/agent"
                || !current
                    .query_pairs()
                    .any(|(k, v)| (k == "cid" || k == "conversation") && v == cid)
            {
                let mut url = Url::parse("https://www.zhiexa.com/agents/agent").unwrap();
                url.query_pairs_mut().append_pair("cid", cid);
                self.0
                    .navigate(url)
                    .map_err(|_| failure("main_chat_window"))?;
                self.wait("thread", t, 20, "thread").await?;
            }
        }
        self.wait("fill", t, 12, "filled").await?;
        if !self.1.is_empty() {
            if self
                .inspect("attach", Some(t))
                .await
                .map_err(|_| failure("main_chat_upload"))?
                .state
                != "attached"
            {
                return Err(failure("main_chat_upload"));
            }
            self.wait("uploads", t, 65, "uploaded")
                .await
                .map_err(|_| failure("main_chat_upload"))?;
        }
        self.wait("canSend", t, 5, "armed").await.map_err(|e| {
            if self.1.is_empty() {
                e
            } else {
                failure("main_chat_upload")
            }
        })?;
        Ok(())
    }
    async fn submit(&self, t: &Target<'_>) -> DriverResult<()> {
        // This call is made exactly once, even if the callback is lost.
        match self.inspect("send", Some(t)).await {
            Ok(r) if r.state == "sent" => Ok(()),
            // The click may already have navigated to the answer. Observe it without clicking again.
            Err(e) if e.code == "main_chat_window" || e.code == "main_chat_layout" => Ok(()),
            Ok(_) => Err(failure("main_chat_uncertain")),
            Err(e) => Err(e),
        }
    }
    async fn receive(&self, t: &Target<'_>) -> DriverResult<Readout> {
        self.wait("reply", t, 180, "done").await
    }
}
