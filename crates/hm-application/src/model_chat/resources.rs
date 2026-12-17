//! Local file sets: identify, inspect and group; explicit approval pins the
//! chosen originals in a versioned skill. Provider-facing offers never receive bytes.
pub mod bundle;
mod collections;
mod drafting;
pub mod harness;
mod reading;
mod text;
pub use drafting::Composition;
pub(super) use reading::method_handles;
pub(super) use text::locate;
mod inspect;
pub(super) use collections::initialize;
pub use collections::Collection;
mod routing;
mod store;
#[cfg(test)]
mod tests;
use super::{
    err,
    history::storage,
    skills::Base,
    sources::{self, Hit, Results},
    ModelChat,
};
use hm_runtime::platform::DriverResult;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

pub use store::Selection;
use uuid::Uuid;
pub trait ResourceDriver: Send + Sync {
    fn location(&self, question: &str) -> Option<String>;
    fn enumerate(&self, location: Option<&str>, stop: &AtomicBool)
        -> DriverResult<Option<Results>>;
    fn original(&self, hit: &Hit) -> DriverResult<Vec<u8>>;
    fn origin(&self, hit: &Hit) -> String {
        hit.title.clone()
    }
}
pub fn supported(ext: &str) -> bool {
    sources::can_extract(ext)
        || matches!(
            ext,
            "doc"
                | "dotx"
                | "pptx"
                | "potx"
                | "xlsx"
                | "xltx"
                | "wps"
                | "wpt"
                | "dpt"
                | "dps"
                | "et"
                | "ett"
                | "pdf"
                | "rtf"
                | "xls"
                | "ppt"
        )
}
pub const MAX_CANDIDATES: usize = 10_000;
const TTL: Duration = Duration::from_secs(1800);
pub(super) struct Library {
    driver: Arc<dyn ResourceDriver>,
    sessions: Mutex<HashMap<String, Session>>,
}
struct Session {
    owner: String,
    case: String,
    started: Instant,
    stop: Arc<AtomicBool>,
    hits: HashMap<String, (Hit, String)>,
    view: ResultView,
}
impl Session {
    fn valid(&self, owner: &str, case: &str) -> bool {
        self.owner == owner
            && self.case == case
            && self.started.elapsed() < TTL
            && !self.stop.load(Ordering::Relaxed)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Intent {
    Collect {
        location: Option<String>,
        session: Option<String>,
        inventory: bool,
    },
    Browse {
        base: Base,
        query: String,
    },
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    Scan {
        session: String,
        location: Option<String>,
    },
    List {
        session: String,
    },
    Preview {
        session: String,
        key: String,
    },
    Passage {
        base: Base,
        key: String,
        #[serde(default)]
        offset: usize,
        find: Option<String>,
        page: Option<usize>,
    },
    Collections,
    Review {
        request: String,
    },
    Bind {
        skill: Base,
        libraries: Vec<Base>,
    },
    Remove {
        base: Base,
    },
    Save {
        #[serde(default)]
        title: String,
        library: Option<Base>,
        draft: Option<Box<super::skills::Draft>>,
        session: String,
        request: Option<String>,
        keys: Vec<String>,
        personal: bool,
    },
    Browse {
        base: Base,
    },
    Activate {
        base: Base,
        key: String,
        enabled: bool,
    },
    Close {
        session: String,
    },
}
#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ResultView {
    Passage {
        view: text::View,
    },
    List {
        rows: Vec<Candidate>,
        incomplete: bool,
        skipped: usize,
        duplicates: usize,
    },
    Preview {
        name: String,
        text: String,
        truncated: bool,
    },
    Reviewed {
        digest: String,
        text: String,
        truncated: bool,
        mixed: Vec<usize>,
        original: String,
    },
    Collections {
        rows: Vec<Collection>,
    },
    Bound {
        base: Base,
    },
    Saved {
        skill: Option<Base>,
        base: Base,
        count: u32,
        personal: bool,
        added: usize,
    },
    Library {
        base: Base,
        rows: Vec<Stored>,
    },
    Closed,
}
#[derive(Clone, Serialize)]
pub struct Candidate {
    key: String,
    name: String,
    recommended: bool,
    category: String,
    available: bool,
}
#[derive(Clone, Serialize)]
pub struct Stored {
    key: String,
    name: String,
    origin: String,
    category: String,
    creatable: bool,
    enabled: bool,
}
fn expired() -> hm_runtime::platform::DriverError {
    err("agent_source_changed")
}
fn key() -> String {
    Uuid::new_v4().to_string()
}
fn name(hit: &Hit) -> &str {
    hit.title.rsplit(['\\', '/']).next().unwrap_or_default()
}
fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn extension(s: &str) -> String {
    s.rsplit_once('.')
        .map(|(_, s)| s.to_ascii_lowercase())
        .unwrap_or_default()
}

impl Library {
    fn scan(
        &self,
        owner: &str,
        case: &str,
        id: &str,
        location: Option<&str>,
        stop: Arc<AtomicBool>,
        progress: &dyn Fn(&str),
    ) -> DriverResult<ResultView> {
        if Uuid::parse_str(id).is_err()
            || location
                .is_some_and(|s| s.is_empty() || s.len() > 2048 || s.chars().any(char::is_control))
        {
            return Err(err("agent_source_location"));
        }
        let lock = || self.sessions.lock().map_err(storage);
        {
            let mut sessions = lock()?;
            sessions.retain(|_, s| s.started.elapsed() < TTL && !s.stop.load(Ordering::Relaxed));
            if sessions.contains_key(id) {
                return Err(expired());
            }
            if sessions.len() >= 8 {
                let oldest = sessions
                    .iter()
                    .filter(|(_, s)| matches!(s.view, ResultView::List { .. }))
                    .min_by_key(|(_, s)| s.started)
                    .map(|(k, _)| k.clone())
                    .ok_or_else(|| err("research_unavailable"))?;
                sessions.remove(&oldest);
            }
            sessions.insert(
                id.into(),
                Session {
                    owner: owner.into(),
                    case: case.into(),
                    started: Instant::now(),
                    stop: stop.clone(),
                    hits: HashMap::new(),
                    view: ResultView::Closed,
                },
            );
        }
        progress("正在本机查找文件…");
        let result = self.driver.enumerate(location, &stop);
        let mut hits = HashMap::new();
        let mut rows = Vec::new();
        let mut seen = HashSet::new();
        let mut duplicates = 0;
        let start = Instant::now();
        let mut read = 0usize;
        let Some(mut found) = (match result {
            Ok(v) => v,
            Err(e) => {
                lock()?.remove(id);
                return Err(e);
            }
        }) else {
            lock()?.remove(id);
            return Ok(ResultView::Closed);
        };
        progress(&format!(
            "找到 {} 份候选，正在检查格式和重复内容…",
            found.hits.len()
        ));
        found.hits.sort_by_key(|hit| {
            (
                !inspect::likely(name(hit)),
                matches!(extension(name(hit)).as_str(), "txt" | "md" | "csv"),
            )
        });
        for hit in found.hits {
            if stop.load(Ordering::Relaxed) {
                break;
            }
            if rows.len() >= MAX_CANDIDATES
                || start.elapsed() > Duration::from_secs(120)
                || read >= 512 * 1024 * 1024
            {
                found.incomplete = true;
                break;
            }
            let filename = name(&hit);
            if !hit.readable
                || !sources::safe_text(&hit.title)
                || hit.title.len() > 2048
                || filename.is_empty()
                || !supported(&extension(filename))
            {
                found.skipped += 1;
                continue;
            }
            let item = key();
            let mut candidate = Candidate {
                key: item.clone(),
                name: hit.title.clone(),
                recommended: false,
                category: "未能读取".into(),
                available: false,
            };
            if let Ok(bytes) = self.driver.original(&hit) {
                read = read.saturating_add(bytes.len());
                let digest = hash(&bytes);
                if !seen.insert((digest.clone(), extension(filename))) {
                    duplicates += 1;
                    continue;
                }
                if let Ok(review) = inspect::analyze(filename, &bytes) {
                    candidate.recommended = review.recommended;
                    candidate.category = review.category.into();
                    candidate.available = true;
                    hits.insert(item, (hit, digest));
                } else {
                    candidate.category = "待转换或文件损坏".into();
                }
            }
            rows.push(candidate);
        }
        let mut sessions = lock()?;
        let Some(state) = sessions.get_mut(id).filter(|s| s.valid(owner, case)) else {
            return Ok(ResultView::Closed);
        };
        rows.sort_by_key(|r| (!r.recommended, !r.available));
        state.hits = hits;
        state.view = ResultView::List {
            rows,
            incomplete: found.incomplete,
            skipped: found.skipped,
            duplicates,
        };
        Ok(state.view.clone())
    }
    fn with_session<T>(
        &self,
        id: &str,
        owner: &str,
        case: &str,
        f: impl FnOnce(&Session) -> DriverResult<T>,
    ) -> DriverResult<T> {
        let sessions = self.sessions.lock().map_err(storage)?;
        f(sessions
            .get(id)
            .filter(|s| s.valid(owner, case))
            .ok_or_else(expired)?)
    }
    fn load(&self, id: &str, owner: &str, case: &str, key: &str) -> DriverResult<store::Document> {
        let (hit, digest) = self.with_session(id, owner, case, |s| {
            s.hits.get(key).cloned().ok_or_else(expired)
        })?;
        let bytes = self.driver.original(&hit)?;
        if hash(&bytes) != digest {
            return Err(expired());
        }
        let review = inspect::analyze(name(&hit), &bytes)?;
        Ok(store::Document {
            name: name(&hit).into(),
            origin: self.driver.origin(&hit),
            digest,
            bytes,
            review,
        })
    }
}

impl ModelChat {
    pub fn with_resources(mut self, driver: impl ResourceDriver + 'static) -> Self {
        let library = Arc::new(Library {
            driver: Arc::new(driver),
            sessions: Mutex::default(),
        });
        routing::register(&mut self.extensions, library.clone());
        self.extensions.install(reading::Read);
        self.extensions.install(drafting::Compose);
        self.resources = Some(library);
        self
    }
    pub fn resources(
        &self,
        owner: &str,
        case: &str,
        request: Request,
        check: impl Fn() -> DriverResult<()>,
    ) -> DriverResult<ResultView> {
        if owner.is_empty() || Uuid::parse_str(case).is_err() {
            return Err(err("permission_denied"));
        }
        let lib = self
            .resources
            .as_ref()
            .ok_or_else(|| err("agent_skill_unavailable"))?;
        check()?;
        let result = match request {
            Request::Scan { session, location } => lib.scan(
                owner,
                case,
                &session,
                location.as_deref(),
                Arc::new(AtomicBool::new(false)),
                &|_| {},
            )?,
            Request::List { session } => {
                lib.with_session(&session, owner, case, |s| Ok(s.view.clone()))?
            }
            Request::Preview { session, key } => {
                let doc = lib.load(&session, owner, case, &key)?;
                let body = text::preview(&doc)?;
                let mut chars = body.chars();
                let text = chars.by_ref().take(40_000).collect();
                let truncated = chars.next().is_some();
                lib.with_session(&session, owner, case, |_| {
                    Ok(ResultView::Preview {
                        name: doc.name,
                        text,
                        truncated,
                    })
                })?
            }
            Request::Review { request } => self.review_composition(owner, case, &request)?,
            Request::Passage {
                base,
                key,
                offset,
                find,
                page,
            } => {
                let db = self.history()?.open()?;
                let (name, bytes) = store::original_bytes(&db, owner, case, &base, &key)?;
                let view = text::view(&name, &bytes, offset, find.as_deref(), page)?;
                store::original_bytes(&db, owner, case, &base, &key)?;
                ResultView::Passage { view }
            }
            Request::Collections => self.collections(owner, case)?,
            Request::Bind { skill, libraries } => self.bind(owner, case, &skill, &libraries)?,
            Request::Remove { base } => self.remove_collection(owner, case, &base)?,
            Request::Save {
                title,
                library,
                draft,
                session,
                request,
                keys,
                personal,
            } => {
                if keys.is_empty()
                    || keys.len() > 200
                    || keys.iter().collect::<HashSet<_>>().len() != keys.len()
                {
                    return Err(err("agent_skill_invalid"));
                }
                let mut size = 0;
                let mut docs = Vec::new();
                for k in keys {
                    let doc = lib.load(&session, owner, case, &k)?;
                    size += doc.bytes.len();
                    if size > 192 * 1024 * 1024 {
                        return Err(err("agent_resource_batch"));
                    }
                    docs.push(doc);
                }
                check()?;
                return lib.with_session(&session, owner, case, |_| {
                    self.save_collection(
                        owner,
                        case,
                        collections::Save {
                            session: &session,
                            personal,
                            docs,
                            request,
                            title,
                            library,
                            draft,
                            source: None,
                        },
                    )
                });
            }
            Request::Close { session } => {
                let mut sessions = lib.sessions.lock().map_err(storage)?;
                if sessions
                    .get(&session)
                    .is_some_and(|s| s.owner == owner && s.case == case)
                {
                    if let Some(s) = sessions.remove(&session) {
                        s.stop.store(true, Ordering::Relaxed);
                    }
                }
                ResultView::Closed
            }
            Request::Browse { base } => self.browse(owner, case, &base, None)?,
            Request::Activate { base, key, enabled } => {
                self.browse(owner, case, &base, Some((key, enabled)))?
            }
        };
        check()?;
        Ok(result)
    }
}
