//! User-mounted, session-local files. No filesystem authority is serialized in a job.
//! The only write path consumes a host-issued review of an exact byte transition.
mod journal;
mod tools;

use super::{err, history::storage, privacy, ModelChat};
use hm_runtime::platform::{DriverError, DriverResult};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use uuid::Uuid;

pub(super) use journal::initialize;
pub const MAX_BYTES: usize = 512 * 1024;
pub const MAX_ENTRIES: usize = 2048;
fn invalid() -> DriverError {
    err("agent_workspace_path")
}
fn changed() -> DriverError {
    err("agent_workspace_changed")
}
fn denied() -> DriverError {
    err("permission_denied")
}
fn ticket() -> String {
    Uuid::new_v4().to_string()
}
fn digest(data: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(data))
}

/// A canonical relative path with normalized separators. No escaping or
/// case-folding by a platform driver is permitted.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Relative(String);
impl Relative {
    pub fn parse(path: &str, directory: bool) -> DriverResult<Self> {
        if path.is_empty() && directory {
            return Ok(Self(String::new()));
        }
        if path.len() > 960
            || path.split('/').count() > 24
            || !path.split('/').all(component)
            || (!directory
                && !path.rsplit_once('.').is_some_and(|(_, e)| {
                    matches!(
                        e.to_ascii_lowercase().as_str(),
                        "md" | "txt" | "markdown" | "csv" | "log"
                    )
                }))
        {
            return Err(invalid());
        }
        privacy::check(path)?;
        Ok(Self(path.to_owned()))
    }
    pub fn as_str(&self) -> &str {
        &self.0
    }
    pub fn child(&self, name: &str, directory: bool) -> DriverResult<Self> {
        if !component(name) {
            return Err(invalid());
        }
        Self::parse(
            &if self.0.is_empty() {
                name.to_owned()
            } else {
                format!("{}/{name}", self.0)
            },
            directory,
        )
    }
}
fn component(name: &str) -> bool {
    if name.is_empty() || name.encode_utf16().count()>180 || name.trim()!=name || name.ends_with('.') ||
        name.starts_with(['.','~']) || name.chars().any(|c|c.is_control() || r#"\:*?"<>|/"#.contains(c) ||
        matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'|'\u{200b}'..='\u{200f}'|'\u{feff}')) {return false}
    let base = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    !matches!(
        base.as_str(),
        "CON"
            | "NUL"
            | "PRN"
            | "AUX"
            | "CONIN$"
            | "CONOUT$"
            | "DESKTOP"
            | "NTUSER"
            | "CREDENTIALS"
            | "PASSWORDS"
            | "ID_RSA"
            | "SECRETS"
            | "ENV"
    ) && !base
        .strip_prefix("COM")
        .or_else(|| base.strip_prefix("LPT"))
        .is_some_and(|suffix| {
            suffix.chars().count() == 1 && suffix.chars().next().is_some_and(|c| c.is_numeric())
        })
}
#[derive(Clone, Debug, Serialize)]
pub struct Entry {
    pub name: String,
    pub directory: bool,
    pub bytes: u64,
}
#[derive(Default, Serialize)]
pub struct Listing {
    pub entries: Vec<Entry>,
    pub skipped: usize,
    pub incomplete: bool,
}

pub trait Driver: Send + Sync {
    fn choose(&self) -> DriverResult<Option<Box<dyn Folder>>>;
}
/// Implementations pin the selected physical root, check every ancestor
/// and reject reparse points, devices, multiply linked and aliased files.
pub trait Folder: Send + Sync {
    /// Stable local physical identity, distinct after a directory replacement.
    fn identity(&self) -> &str;
    fn location(&self) -> &str;
    fn list(&self, dir: &Relative) -> DriverResult<Listing>;
    fn read(&self, path: &Relative) -> DriverResult<Option<Vec<u8>>>;
    /// Recheck the source under exclusive access. Moves/creation must never overwrite.
    fn commit(&self, change: Mutation<'_>) -> DriverResult<()>;
}
pub struct Mutation<'a> {
    pub path: &'a Relative,
    pub destination: Option<&'a Relative>,
    pub before: Option<&'a [u8]>,
    pub after: Option<&'a [u8]>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Edit {
    Create { text: String },
    Replace { text: String },
    Patch { find: String, replace: String },
    Move { destination: String },
    Delete,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Change {
    pub path: String,
    pub edit: Edit,
    #[serde(default)]
    pub digest: Option<String>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Draft {
    pub mount: String,
    pub change: Change,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Diff {
    pub path: String,
    pub destination: Option<String>,
    pub before: Option<String>,
    pub after: Option<String>,
    pub turn: Option<usize>,
    pub reverses: Option<String>,
}
impl Diff {
    fn reverse(mut self, id: String) -> Self {
        std::mem::swap(&mut self.before, &mut self.after);
        if let Some(to) = self.destination.as_mut() {
            std::mem::swap(&mut self.path, to);
        }
        self.reverses = Some(id);
        self
    }
    fn validate(&self, folder: &dyn Folder) -> DriverResult<(Relative, Option<Relative>)> {
        let path = Relative::parse(&self.path, false)?;
        let to = self
            .destination
            .as_ref()
            .map(|d| Relative::parse(d, false))
            .transpose()?;
        if self.before.is_none() && self.after.is_none()
            || self.before == self.after && to.is_none()
            || (to.is_some() && self.before != self.after)
        {
            return Err(invalid());
        }
        for text in self.before.iter().chain(self.after.iter()) {
            validate_text(text)?;
        }
        if folder.read(&path)?.as_deref() != self.before.as_deref().map(str::as_bytes) {
            return Err(changed());
        }
        if let Some(to) = &to {
            if to.0.eq_ignore_ascii_case(&path.0) || folder.read(to)?.is_some() {
                return Err(changed());
            }
        }
        Ok((path, to))
    }
}
fn validate_text(text: &str) -> DriverResult<()> {
    if text.len() > MAX_BYTES || text.contains('\0') {
        return Err(err("agent_workspace_text"));
    }
    privacy::check(text)
}
fn read(folder: &dyn Folder, path: &Relative) -> DriverResult<String> {
    let text = String::from_utf8(folder.read(path)?.ok_or_else(changed)?)
        .map_err(|_| err("agent_workspace_text"))?;
    validate_text(&text)?;
    Ok(text)
}
impl Change {
    fn check(&self) -> DriverResult<Relative> {
        let path = Relative::parse(&self.path, false)?;
        if matches!(self.edit, Edit::Create { .. }) != self.digest.is_none() {
            return Err(changed());
        }
        match &self.edit {
            Edit::Create { text } | Edit::Replace { text } => validate_text(text)?,
            Edit::Patch { find, replace } => {
                if find.trim().is_empty() || find == replace {
                    return Err(invalid());
                }
                validate_text(find)?;
                validate_text(replace)?;
            }
            Edit::Move { destination } => {
                Relative::parse(destination, false)?;
            }
            Edit::Delete => {}
        }
        Ok(path)
    }
    fn plan(self, folder: &dyn Folder, turn: Option<usize>) -> DriverResult<Diff> {
        let path = self.check()?;
        let before = self
            .digest
            .map(|expected| {
                let text = read(folder, &path)?;
                if digest(&text) != expected {
                    return Err(changed());
                }
                Ok(text)
            })
            .transpose()?;
        let (after, destination) = match self.edit {
            Edit::Create { text } | Edit::Replace { text } => (Some(text), None),
            Edit::Move { destination } => (before.clone(), Some(destination)),
            Edit::Patch { find, replace } => {
                let original = before.as_ref().ok_or_else(changed)?;
                if original.find(&find).is_none() || original.find(&find) != original.rfind(&find) {
                    return Err(err("agent_workspace_anchor"));
                }
                (Some(original.replacen(&find, &replace, 1)), None)
            }
            Edit::Delete => (None, None),
        };
        Ok(Diff {
            path: self.path,
            before,
            after,
            destination,
            turn,
            reverses: None,
        })
    }
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Status,
    Choose {
        writable: bool,
        previous: Option<String>,
    },
    Close,
    List {
        path: String,
    },
    Read {
        path: String,
    },
    Preview {
        change: Change,
    },
    Review {
        turn: usize,
        step: usize,
    },
    Dismiss {
        ticket: String,
    },
    Apply {
        ticket: String,
    },
    Changes,
    Inspect {
        id: String,
    },
    Undo {
        id: String,
    },
}
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Reply {
    Closed,
    Cancelled,
    Ready {
        mount: String,
        location: String,
        writable: bool,
    },
    List {
        listing: Listing,
    },
    File {
        text: String,
        digest: String,
    },
    Diff {
        diff: Diff,
        ticket: Option<String>,
    },
    Changes {
        rows: Vec<journal::Summary>,
    },
    Applied {
        id: String,
    },
}
#[derive(Clone, Hash, PartialEq, Eq)]
struct Key {
    owner: String,
    case: String,
    session: String,
}
impl Key {
    fn new(owner: &str, case: &str, session: &str) -> Self {
        Self {
            owner: owner.into(),
            case: case.into(),
            session: session.into(),
        }
    }
    fn verify(&self, db: &Connection) -> DriverResult<()> {
        if self.owner.is_empty() || !db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sessions s JOIN conversation_owners o ON s.id=o.session_id WHERE s.id=? AND s.case_id=? AND o.owner=?)",
        params![self.session,self.case,self.owner],|r|r.get::<_,bool>(0)).map_err(storage)? {return Err(denied())}
        Ok(())
    }
}
struct Mount {
    id: String,
    writable: bool,
    folder: Box<dyn Folder>,
    preview: Option<(String, Diff, std::time::Instant)>,
}
impl Mount {
    fn status(&self) -> Reply {
        Reply::Ready {
            mount: self.id.clone(),
            location: self.folder.location().to_owned(),
            writable: self.writable,
        }
    }
    fn review(&mut self, diff: Diff) -> DriverResult<Reply> {
        if !self.writable {
            return Err(denied());
        }
        diff.validate(self.folder.as_ref())?;
        let id = ticket();
        self.preview = Some((id.clone(), diff.clone(), std::time::Instant::now()));
        Ok(Reply::Diff {
            diff,
            ticket: Some(id),
        })
    }
}
pub(super) struct Workspaces {
    driver: Box<dyn Driver>,
    mounts: Mutex<HashMap<Key, Mount>>,
}
impl ModelChat {
    pub fn with_workspace(mut self, driver: impl Driver + 'static) -> Self {
        let state = Arc::new(Workspaces {
            driver: Box::new(driver),
            mounts: Mutex::default(),
        });
        tools::install(&mut self.extensions, state.clone());
        self.workspaces = Some(state);
        self
    }
    pub fn workspace(
        &self,
        owner: &str,
        case: &str,
        session: &str,
        revision: Option<&str>,
        request: Request,
        verify: impl FnOnce() -> DriverResult<()>,
    ) -> DriverResult<Reply> {
        let state = self
            .workspaces
            .as_ref()
            .ok_or_else(|| err("agent_workspace_unavailable"))?;
        let h = self.history()?;
        h.check_session_owner(session, Some(owner))?;
        let key = Key::new(owner, case, session);
        let db = h.open()?;
        key.verify(&db)?;
        let selected = if matches!(&request, Request::Choose { .. }) {
            match state.driver.choose()? {
                Some(folder) => Some(folder),
                None => return Ok(Reply::Cancelled),
            }
        } else {
            None
        };
        let mut mounts = state.mounts.lock().map_err(|_| changed())?;
        verify()?;
        match request {
            Request::Status => {
                return Ok(mounts.get(&key).map(Mount::status).unwrap_or(Reply::Closed))
            }
            Request::Choose { writable, previous } => {
                if previous.as_deref() != mounts.get(&key).map(|m| m.id.as_str()) {
                    return Err(changed());
                }
                let mounted = Mount {
                    id: ticket(),
                    writable,
                    folder: selected.ok_or_else(denied)?,
                    preview: None,
                };
                let reply = mounted.status();
                mounts.insert(key, mounted);
                return Ok(reply);
            }
            _ => {}
        }
        let mount = mounts
            .get_mut(&key)
            .filter(|m| Some(m.id.as_str()) == revision)
            .ok_or_else(changed)?;
        let folder = mount.folder.as_ref();
        let journal = journal::Log::new(&db, &key, folder);
        match request {
            Request::Status | Request::Choose { .. } => unreachable!(),
            Request::Close => {
                mounts.remove(&key);
                Ok(Reply::Closed)
            }
            Request::List { path } => Ok(Reply::List {
                listing: folder.list(&Relative::parse(&path, true)?)?,
            }),
            Request::Read { path } => {
                let text = read(folder, &Relative::parse(&path, false)?)?;
                Ok(Reply::File {
                    digest: digest(&text),
                    text,
                })
            }
            Request::Preview { change } => mount.review(change.plan(folder, None)?),
            Request::Review { turn, step } => {
                let draft = h
                    .case_step(case, session, turn, step)?
                    .workspace
                    .filter(|d| d.mount == mount.id)
                    .ok_or_else(changed)?;
                mount.review(draft.change.plan(folder, Some(turn))?)
            }
            Request::Changes => journal.list(),
            Request::Inspect { id } => Ok(Reply::Diff {
                diff: journal.get(&id, false)?,
                ticket: None,
            }),
            Request::Undo { id } => mount.review(journal.get(&id, true)?.reverse(id)),
            Request::Dismiss { ticket } => {
                mount.preview.take_if(|(id, _, _)| *id == ticket);
                Ok(Reply::Cancelled)
            }
            Request::Apply { ticket } => {
                if !mount.writable {
                    return Err(denied());
                }
                let (_, diff, issued) = mount
                    .preview
                    .take_if(|(id, _, _)| *id == ticket)
                    .ok_or_else(changed)?;
                if issued.elapsed() > std::time::Duration::from_secs(600) {
                    return Err(changed());
                }
                journal.apply(folder, diff)
            }
        }
    }
}
