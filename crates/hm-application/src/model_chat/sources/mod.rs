//! Tool identity, discovery, budgets and receipts are independent of the model
//! transport. Only an installed source driver knows its picker, URL or locator.
use super::{
    actions::{Effect, Policy},
    agent::extensions::{Candidate, Capability, Context, Inspection, Offer, Proposal},
    err, Disclosure, ModelChat,
};
use hm_runtime::platform::DriverResult;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::sync::Arc;
pub mod wikisource;

pub const MAX_ROWS: usize = 32;
// This is the standalone extraction budget, not an upload or archive limit.
pub const EXTRACTION_BYTES: u64 = hm_core::word_comments::MAX_WORD_BYTES;
pub fn can_extract(ext: &str) -> bool {
    matches!(ext, "txt" | "md" | "csv" | "docx")
}
pub fn extract(ext: &str, bytes: Vec<u8>) -> DriverResult<String> {
    if bytes.len() as u64 > EXTRACTION_BYTES {
        return Err(err("agent_source_budget"));
    }
    match ext {
        "docx" => hm_core::Store::word_review_text(&bytes).map_err(|e| {
            if matches!(e,hm_core::Error::Validation(ref code) if code=="word_review_xml_large") {
                err("agent_source_budget")
            } else {
                err("agent_source_format")
            }
        }),
        "txt" | "md" | "csv" if !bytes.contains(&0) => {
            String::from_utf8(bytes).map_err(|_| err("agent_source_format"))
        }
        _ => Err(err("agent_source_format")),
    }
}
const EXCERPT_CHARS: usize = 2200;
pub struct Description {
    pub id: &'static str,
    pub name: &'static str,
    pub guidance: &'static str,
    pub search_notice: &'static str,
    pub read_notice: &'static str,
    pub query_required: bool,
}

/// A result has separate public display data and a private, driver-issued
/// locator. Only the latter can be used to fetch the original version.
#[derive(Clone)]
pub struct Hit {
    pub title: String,
    pub version: String,
    pub locator: Value,
    pub readable: bool,
}
pub struct Results {
    pub hits: Vec<Hit>,
    pub incomplete: bool,
    pub skipped: usize,
}

pub trait SourceDriver: Send + Sync {
    fn description(&self) -> Description;
    fn location(&self, _user_question: &str) -> Option<String> {
        None
    }
    fn search_in(&self, query: &str, location: Option<&str>) -> DriverResult<Option<Results>> {
        if location.is_some() {
            return Err(err("agent_source_location"));
        }
        self.search(query)
    }
    fn allow_selected_reads(&self) -> bool {
        false
    }
    /// None represents user cancellation, never an empty search result.
    fn search(&self, query: &str) -> DriverResult<Option<Results>>;
    fn read(&self, locator: &Value, version: &str) -> DriverResult<String>;
}

impl ModelChat {
    pub fn with_source(mut self, driver: impl SourceDriver + 'static) -> Self {
        self.extensions.install(Source(Arc::new(driver)));
        self
    }
}

struct Source(Arc<dyn SourceDriver>);

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum Operation {
    Search {
        query: String,
    },
    Read {
        reference: String,
        #[serde(default)]
        offset: usize,
    },
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Reference {
    reference: String,
    title: String,
    version: String,
    locator: Value,
}
fn parse(input: &Value) -> DriverResult<Operation> {
    serde_json::from_value(input.clone()).map_err(|_| err("permission_denied"))
}
pub(super) fn safe_text(text: &str) -> bool {
    !text.chars().any(|c| c.is_control() || matches!(c,'\u{061c}'|'\u{200b}'..='\u{200f}'|'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'|'\u{feff}'))
}
fn resolve(offer: &Offer, id: &str) -> DriverResult<Reference> {
    offer
        .private
        .get(id)
        .cloned()
        .and_then(|v| serde_json::from_value::<Reference>(v).ok())
        .filter(|r| r.reference == id)
        .ok_or_else(|| err("agent_source_changed"))
}

impl Capability for Source {
    fn policy(&self) -> Policy {
        Policy::v1(self.0.description().id, Effect::Read)
    }
    fn title(&self) -> &'static str {
        self.0.description().name
    }
    fn offer(&self, ctx: &Context<'_>) -> DriverResult<Option<Offer>> {
        let d = self.0.description();
        let example = json!({"tool":"extension","name":d.id,"input":{"query":"关键词"}});
        Ok(Some(Offer {
            guidance: format!(
                r#"{}。{}。申请检索只输出 {}。用户选定后，申请正文改用 input 为 {{"reference":"返回的编号","offset":0}}，offset 为字符起点。不得传路径或 URL，不猜编号，未读正文不得当作已核实。"#,
                d.name, d.guidance, example
            ),
            private: json!({"location":self.0.location(ctx.query),"selectedReads":self.0.allow_selected_reads()}),
            ..Default::default()
        }))
    }
    fn propose(&self, input: &Value, offer: &Offer) -> DriverResult<Proposal> {
        let d = self.0.description();
        let (target, purpose) = match parse(input)? {
            Operation::Search { query } => {
                if query.len() > 240
                    || !safe_text(&query)
                    || query.trim() != query
                    || (query.is_empty() && d.query_required)
                    || query.contains(['/', '\\', ':'])
                {
                    return Err(err("permission_denied"));
                }
                let q = if query.is_empty() {
                    "全部可见文件名"
                } else {
                    &query
                };
                (
                    match offer.private["location"].as_str() {
                        Some(root) => format!("在 {root} 查找 · {q}"),
                        None => format!("检索词「{q}」"),
                    },
                    d.search_notice,
                )
            }
            Operation::Read { reference, offset } => {
                if offset > 32 * 1024 * 1024 {
                    return Err(err("permission_denied"));
                }
                let row = resolve(offer, &reference)?;
                (
                    format!(
                        "{} · 从第 {} 字起，最多 {} 字",
                        row.title,
                        offset + 1,
                        EXCERPT_CHARS
                    ),
                    d.read_notice,
                )
            }
        };
        Ok(Proposal::Inspect {
            target,
            purpose: purpose.into(),
        })
    }
    fn inspect(
        &self,
        _: &super::agent::extensions::InspectionScope,
        input: &Value,
        offer: &Offer,
    ) -> DriverResult<Inspection> {
        self.propose(input, offer)?;
        match parse(input)? {
            Operation::Search { query } => self.search(&query, offer.private["location"].as_str()),
            Operation::Read { reference, offset } => {
                self.excerpt(resolve(offer, &reference)?, offset)
            }
        }
    }
}

impl Source {
    fn search(&self, query: &str, location: Option<&str>) -> DriverResult<Inspection> {
        let Some(result) = self.0.search_in(query, location)? else {
            return Ok(Inspection {
                disclosure: None,
                summary: "已取消选取，未读取资料。".into(),
                rows: vec![],
            });
        };
        let mut incomplete = result.incomplete;
        let mut skipped = result.skipped;
        let mut rows = Vec::new();
        let mut bytes = 0;
        for hit in result.hits {
            if hit.title.trim().is_empty()
                || !safe_text(&hit.title)
                || hit.title.len() > 800
                || hit.version.is_empty()
                || hit.version.len() > 128
                || !safe_text(&hit.version)
            {
                skipped += 1;
                continue;
            }
            let reference = format!("R{}", &uuid::Uuid::new_v4().simple().to_string()[..12]);
            let text = if hit.readable {
                format!("{reference} · {}", hit.title)
            } else {
                format!("{} · 仅名称", hit.title)
            };
            bytes += text.len();
            if rows.len() >= MAX_ROWS || bytes > 10_000 {
                incomplete = true;
                break;
            }
            let locator = if hit.readable {
                serde_json::to_value(Reference {
                    reference,
                    title: hit.title,
                    version: hit.version,
                    locator: hit.locator,
                })
                .map_err(|_| err("agent_source_changed"))?
            } else {
                Value::Null
            };
            rows.push(Candidate {
                history: None,
                text,
                locator,
                evidence: None,
            });
        }
        let mut summary = format!("本次列出 {} 项，未读取正文", rows.len());
        if incomplete {
            summary.push_str("，未覆盖全部结果，请缩小范围");
        }
        if skipped > 0 {
            summary.push_str(&format!("，跳过 {skipped} 项"));
        }
        Ok(Inspection {
            disclosure: Some(Disclosure::Names),
            summary,
            rows,
        })
    }
    fn excerpt(&self, row: Reference, offset: usize) -> DriverResult<Inspection> {
        let text = self.0.read(&row.locator, &row.version)?;
        let version = format!("{:x}", Sha256::digest(text.as_bytes()));
        let mut it = text.chars().skip(offset);
        let excerpt: String = it.by_ref().take(EXCERPT_CHARS).collect();
        if excerpt.trim().is_empty() {
            return Ok(Inspection {
                disclosure: None,
                summary: "该位置没有可读正文。".into(),
                rows: vec![],
            });
        }
        let end = offset + excerpt.chars().count();
        let coverage = if it.next().is_some() {
            format!("其后还有内容，继续时 offset={end}")
        } else {
            "已至末尾".into()
        };
        let description = format!(
            "{} · {} · 正文摘要值 {} · 第 {}–{} 字 · {coverage}",
            row.reference,
            row.title,
            &version[..12],
            offset + 1,
            end
        );
        Ok(Inspection {
            disclosure: Some(Disclosure::Excerpts),
            summary: format!("第 {}–{} 字 · {coverage}", offset + 1, end),
            rows: vec![Candidate {
                history: None,
                evidence: Some(super::agent::Source {
                    page: None,
                    id: row.reference,
                    origin: Some(self.0.description().id.into()),
                    name: row.title,
                    version,
                    offset,
                    quote: excerpt.chars().take(100).collect(),
                }),
                text: format!("{description}\n{excerpt}"),
                locator: Value::Null,
            }],
        })
    }
}
