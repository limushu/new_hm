//! Versioned, per-workspace and per-case UI extensions. The host owns all
//! rendering and all confirmation. A plugin can only transform a text buffer.
use super::{
    agent::extensions,
    err,
    history::{storage, HistoryStore},
    privacy, sources, ModelChat,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use hm_runtime::platform::{Document, DocumentDriver, DriverError, DriverResult};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{io::Read, sync::Arc, time::Instant};
use uuid::Uuid;

mod store;
#[cfg(test)]
mod tests;
mod tool;
mod wasm;
pub(super) use store::initialize;
pub use wasm::Wasm;

const LIMIT: usize = 96 * 1024;
const PROGRAM: usize = 64 * 1024;
const INPUT: usize = 32 * 1024;
const OUTPUT: usize = 48 * 1024;
const CAP: usize = 12;

pub trait Driver: Send + Sync {
    fn validate(&self, program: &[u8]) -> DriverResult<()>;
    fn run(&self, program: &[u8], input: &str) -> DriverResult<String>;
}

fn invalid() -> DriverError {
    err("panel_invalid")
}
fn stale() -> DriverError {
    err("panel_changed")
}
fn uid() -> String {
    Uuid::new_v4().to_string()
}
fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Place {
    Answer,
    Composer,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Layout {
    Text,
    Lines,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    Disabled,
    Manual,
    Assistant,
}
impl Mode {
    fn code(self) -> i64 {
        match self {
            Self::Disabled => 0,
            Self::Manual => 1,
            Self::Assistant => 2,
        }
    }
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq, Debug)]
#[serde(deny_unknown_fields)]
pub struct Key {
    id: String,
    revision: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    format: u32,
    id: String,
    name: String,
    description: String,
    version: u32,
    places: Vec<Place>,
    layout: Layout,
    module: String,
}
#[derive(Clone, Serialize)]
pub struct Info {
    id: String,
    name: String,
    description: String,
    version: u32,
    places: Vec<Place>,
    layout: Layout,
    digest: String,
    bytes: usize,
}
#[derive(Serialize, Clone)]
pub struct Entry {
    key: Key,
    mode: Mode,
    info: Info,
}
struct Package {
    info: Info,
    code: Vec<u8>,
}
struct Installed {
    entry: Entry,
    code: Vec<u8>,
}

impl Package {
    fn parse(bytes: &[u8]) -> DriverResult<Self> {
        if bytes.len() > LIMIT {
            return Err(err("panel_package_limit"));
        }
        let m: Manifest = serde_json::from_slice(bytes).map_err(|_| invalid())?;
        let field = |s: &str, n: usize| {
            !s.is_empty() && s.trim() == s && s.chars().count() <= n && sources::safe_text(s)
        };
        if m.format != 1
            || m.version == 0
            || m.id.len() > 48
            || !m.id.starts_with(|c: char| c.is_ascii_lowercase())
            || !m
                .id
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '-'))
            || !field(&m.name, 32)
            || !field(&m.description, 160)
            || !(1..=2).contains(&m.places.len())
            || (m.places.len() == 2 && m.places[0] == m.places[1])
        {
            return Err(invalid());
        }
        for value in [&m.id, &m.name, &m.description] {
            privacy::check(value)?;
        }
        let code = STANDARD.decode(m.module).map_err(|_| invalid())?;
        if code.len() > PROGRAM {
            return Err(err("panel_package_limit"));
        }
        if !code.starts_with(b"\0asm\x01\0\0\0") {
            return Err(invalid());
        }
        Ok(Self {
            info: Info {
                id: m.id,
                name: m.name,
                description: m.description,
                version: m.version,
                places: m.places,
                layout: m.layout,
                digest: hash(bytes),
                bytes: bytes.len(),
            },
            code,
        })
    }
}

#[derive(Serialize)]
pub struct Preview {
    ticket: String,
    file: String,
    info: Info,
    previous: Option<Entry>,
}
#[derive(Serialize)]
pub struct ResultView {
    key: Key,
    text: String,
    receipt: String,
}
#[derive(Default, Serialize)]
pub struct Panel {
    rows: Vec<Entry>,
    preview: Option<Preview>,
    output: Option<ResultView>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Example {
    Amounts,
    Lines,
}
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    List,
    Stage {
        example: Option<Example>,
    },
    Discard {
        ticket: String,
    },
    Install {
        ticket: String,
    },
    Change {
        key: Key,
        mode: Mode,
    },
    Remove {
        key: Key,
    },
    Run {
        key: Key,
        input: String,
        place: Place,
        receipt: Option<String>,
    },
}
pub(super) struct Pending {
    owner: String,
    case: String,
    ticket: String,
    at: Instant,
    document: Box<dyn Document>,
    digest: String,
    previous: Option<Key>,
}
impl Pending {
    fn matches(&self, owner: &str, case: &str, ticket: &str) -> bool {
        self.ticket == ticket && self.owner == owner && self.case == case
    }
}
struct Context<'a> {
    history: &'a HistoryStore,
    owner: &'a str,
    case: &'a str,
    driver: &'a dyn Driver,
}
impl Context<'_> {
    fn transform(&self, installed: &Installed, input: &str) -> DriverResult<ResultView> {
        let entry = &installed.entry;
        if entry.mode == Mode::Disabled {
            return Err(stale());
        }
        if input.len() > INPUT {
            return Err(err("panel_input_limit"));
        }
        if input.trim().is_empty() {
            return Err(err("panel_input_empty"));
        }
        privacy::check(input)?;
        let text = self.driver.run(&installed.code, input)?;
        if text.len() > OUTPUT {
            return Err(err("panel_output_limit"));
        }
        if !text.split(['\r', '\n', '\t']).all(sources::safe_text) {
            return Err(err("panel_output_invalid"));
        }
        privacy::check(&text)?;
        let key = entry.key.clone();
        let receipt = hash(
            &serde_json::to_vec(&(
                self.owner,
                self.case,
                &key,
                &entry.info.digest,
                input,
                &text,
            ))
            .map_err(storage)?,
        );
        Ok(ResultView { key, text, receipt })
    }
}

struct Sample(&'static str, &'static [u8]);
impl Document for Sample {
    fn name(&self) -> &str {
        self.0
    }
    fn open(&mut self) -> DriverResult<Box<dyn Read + '_>> {
        Ok(Box::new(self.1))
    }
}
impl Example {
    fn file(self) -> Box<dyn Document> {
        Box::new(match self {
            Self::Amounts => Sample(
                "内置示例 · amounts.json",
                include_bytes!("../../../../../docs/examples/panels/amounts.json"),
            ),
            Self::Lines => Sample(
                "内置示例 · lines.json",
                include_bytes!("../../../../../docs/examples/panels/lines.json"),
            ),
        })
    }
}
fn read(file: &mut dyn Document) -> DriverResult<Vec<u8>> {
    let mut bytes = vec![];
    file.open()?
        .take((LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| err("document_read_failed"))?;
    if bytes.len() > LIMIT {
        return Err(err("panel_package_limit"));
    }
    Ok(bytes)
}

impl ModelChat {
    pub fn with_panels(mut self, driver: impl Driver + 'static) -> Self {
        let driver = Arc::new(driver);
        self.extensions.install(tool::Run(driver.clone()));
        self.panels = Some(driver);
        self
    }

    pub fn panels(
        &self,
        owner: &str,
        case: &str,
        action: Action,
        documents: &dyn DocumentDriver,
        guard: impl Fn() -> DriverResult<()>,
    ) -> DriverResult<Panel> {
        if owner.trim().is_empty() || Uuid::parse_str(case).is_err() {
            return Err(stale());
        }
        let driver = self
            .panels
            .as_deref()
            .ok_or_else(|| err("panel_unavailable"))?;
        let ctx = Context {
            history: self.history()?,
            owner,
            case,
            driver,
        };
        guard()?;
        let mut panel = Panel::default();
        match action {
            Action::List => {}
            Action::Stage { example } => {
                let mut document = if let Some(example) = example {
                    example.file()
                } else {
                    let Some(mut files) = documents.pick("选择案笺本机组件 JSON", false)?
                    else {
                        return Ok(panel);
                    };
                    if files.len() != 1 {
                        return Err(invalid());
                    }
                    files.pop().ok_or_else(invalid)?
                };
                let file = document
                    .name()
                    .rsplit(['/', '\\'])
                    .next()
                    .unwrap_or_default()
                    .to_owned();
                if !sources::safe_text(&file) || !file.to_lowercase().ends_with(".json") {
                    return Err(invalid());
                }
                privacy::check(&file)?;
                let Package { info, code } = Package::parse(&read(document.as_mut())?)?;
                driver.validate(&code)?;
                let previous = ctx.previous(&info)?;
                let ticket = uid();
                guard()?;
                *self.staged_panel.lock().map_err(storage)? = Some(Pending {
                    owner: owner.into(),
                    case: case.into(),
                    ticket: ticket.clone(),
                    at: Instant::now(),
                    document,
                    digest: info.digest.clone(),
                    previous: previous.as_ref().map(|e| e.key.clone()),
                });
                panel.preview = Some(Preview {
                    ticket,
                    file,
                    info,
                    previous,
                });
            }
            Action::Discard { ticket } => {
                let mut stage = self.staged_panel.lock().map_err(storage)?;
                if stage
                    .as_ref()
                    .is_some_and(|v| v.matches(owner, case, &ticket))
                {
                    *stage = None;
                }
            }
            Action::Install { ticket } => {
                let mut pending = {
                    let mut stage = self.staged_panel.lock().map_err(storage)?;
                    if !stage
                        .as_ref()
                        .is_some_and(|v| v.matches(owner, case, &ticket))
                    {
                        return Err(stale());
                    }
                    stage.take().ok_or_else(stale)?
                };
                if pending.at.elapsed().as_secs() >= 600 {
                    return Err(stale());
                }
                let bytes = read(pending.document.as_mut())?;
                if hash(&bytes) != pending.digest {
                    return Err(stale());
                }
                guard()?;
                ctx.install(&bytes, pending.previous, &guard)?;
            }
            Action::Change { key, mode } => ctx.update(&key, Some(mode), &guard)?,
            Action::Remove { key } => ctx.update(&key, None, &guard)?,
            Action::Run {
                key,
                input,
                place,
                receipt,
            } => {
                let current = ctx.load(&key)?;
                if !current.entry.info.places.contains(&place) {
                    return Err(stale());
                }
                let output = ctx.transform(&current, &input)?;
                if receipt.is_some_and(|v| v != output.receipt) {
                    return Err(stale());
                }
                ctx.load(&key)?;
                panel.output = Some(output);
            }
        }
        panel.rows = ctx.list(false)?;
        guard()?;
        Ok(panel)
    }
}
