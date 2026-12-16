//! Interchange for a single instruction file. The provider cannot invoke these
//! entry points. The host picker conveys one document, never a directory grant.
//! File names, local ids, approvals and transcripts are not part of the format.
use super::{changed, err, Base, Draft, Entry, HistoryStore};
use hm_runtime::platform::{DocumentDriver, DriverError, DriverResult};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, io::Read};

const MAX_BYTES: u64 = 64 * 1024;
fn invalid() -> DriverError {
    err("agent_skill_format")
}

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
struct Header {
    name: String,
    description: String,
    #[serde(default)]
    metadata: BTreeMap<String, String>,
    #[serde(default)]
    license: String,
    #[serde(default)]
    compatibility: String,
    // This field is display-only. Never translate it to a grant or a command.
    #[serde(default)]
    allowed_tools: String,
    #[serde(default)]
    disable_model_invocation: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Source {
    pub digest: String,
    pub license: String,
    pub compatibility: String,
}
impl Source {
    pub(in crate::model_chat) fn validate(&self) -> DriverResult<()> {
        if self.digest.len() != 64
            || !self.digest.bytes().all(|b| b.is_ascii_hexdigit())
            || self.license.chars().count() > 512
            || self.compatibility.chars().count() > 500
            || !printable(&self.license)
            || !printable(&self.compatibility)
        {
            return Err(invalid());
        }
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub draft: Draft,
    pub source: Source,
    pub declared_tools: String,
    pub original_name: String,
}

fn printable(s: &str) -> bool {
    !s.chars().any(|c| {
        (c.is_control() && !matches!(c, '\r' | '\n' | '\t'))
            || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
    })
}

pub(in crate::model_chat) fn decode(raw: &[u8]) -> DriverResult<Preview> {
    let text = std::str::from_utf8(raw).map_err(|_| invalid())?;
    let text = text
        .strip_prefix('\u{feff}')
        .unwrap_or(text)
        .replace("\r\n", "\n");
    let rest = text.strip_prefix("---\n").ok_or_else(invalid)?;
    let (header, instructions) = rest.split_once("\n---\n").ok_or_else(invalid)?;
    if !printable(&text) || header.len() > 32 * 1024 {
        return Err(invalid());
    }
    // Only a flat header and a string-to-string metadata mapping. The include,
    // filesystem and interpolation features are not compiled into the parser.
    let options = serde_saphyr::options! {
        budget: serde_saphyr::budget! {
            max_documents: 1, max_depth: 4, max_events: 256,
            max_aliases: 0, max_anchors: 0, max_merge_keys: 0, max_total_scalar_bytes: 32768,
        },
    };
    let header: Header =
        serde_saphyr::from_str_with_options(header, options).map_err(|_| invalid())?;
    let custom = |key: &str| header.metadata.get(key).cloned().unwrap_or_default();
    let title = custom("anjian-title");
    let draft = Draft {
        name: if title.is_empty() {
            header.name.clone()
        } else {
            title
        },
        description: header.description.trim().to_owned(),
        manual_only: header.disable_model_invocation,
        inputs: custom("anjian-inputs"),
        outcome: custom("anjian-outcome"),
        instructions: instructions
            .strip_suffix('\n')
            .unwrap_or(instructions)
            .to_owned(),
        dependencies: custom("anjian-dependencies")
            .split_whitespace()
            .map(str::to_owned)
            .collect(),
    };
    if header.name.trim().is_empty()
        || header.name.chars().count() > 64
        || header.name.contains(['/', '\\', '\r', '\n'])
        || header.allowed_tools.chars().count() > 1024
        || [
            &draft.name,
            &draft.description,
            &draft.inputs,
            &draft.outcome,
            &header.name,
            &header.allowed_tools,
        ]
        .iter()
        .any(|value| !printable(value))
    {
        return Err(invalid());
    }
    draft.validate().map_err(|_| err("agent_skill_bounds"))?;
    let source = Source {
        digest: format!("{:x}", Sha256::digest(raw)),
        license: header.license,
        compatibility: header.compatibility,
    };
    source.validate()?;
    Ok(Preview {
        draft,
        source,
        declared_tools: header.allowed_tools,
        original_name: header.name,
    })
}

pub fn pick(driver: &dyn DocumentDriver) -> DriverResult<Option<Preview>> {
    let Some(mut docs) = driver.pick("选择一份 SKILL.md", false)? else {
        return Ok(None);
    };
    let [doc] = docs.as_mut_slice() else {
        return Err(invalid());
    };
    if !doc.name().to_ascii_lowercase().ends_with(".md") {
        return Err(invalid());
    }
    let mut raw = Vec::new();
    doc.open()?.take(MAX_BYTES + 1).read_to_end(&mut raw)?;
    if raw.len() as u64 > MAX_BYTES {
        return Err(err("agent_skill_file_size"));
    }
    decode(&raw).map(Some)
}

pub(in crate::model_chat) fn encode(entry: &Entry) -> DriverResult<String> {
    let body = &entry.draft;
    body.validate()?;
    let quoted = |s: &str| serde_json::to_string(s).map_err(|_| invalid());
    let slug = body.name.to_ascii_lowercase();
    let name = if slug
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !slug.starts_with('-')
        && !slug.ends_with('-')
        && !slug.contains("--")
    {
        slug
    } else {
        format!("anjian-{}", &entry.digest[..12])
    };
    let mut text = format!(
        "---\nname: {}\ndescription: {}\n",
        quoted(&name)?,
        quoted(&body.description)?
    );
    if body.manual_only {
        text.push_str("disable-model-invocation: true\n");
    }
    if let Some(source) = &entry.source {
        for (key, value) in [
            ("license", &source.license),
            ("compatibility", &source.compatibility),
        ] {
            if !value.is_empty() {
                text.push_str(&format!("{key}: {}\n", quoted(value)?));
            }
        }
    }
    text.push_str("metadata:\n");
    for (key, value) in [
        ("title", body.name.as_str()),
        ("inputs", &body.inputs),
        ("outcome", &body.outcome),
        ("dependencies", &body.dependencies.join(" ")),
    ] {
        if !value.is_empty() {
            text.push_str(&format!("  anjian-{key}: {}\n", quoted(value)?));
        }
    }
    text.push_str("---\n");
    text.push_str(&body.instructions);
    text.push('\n');
    crate::model_chat::privacy::check(&text)?;
    if decode(text.as_bytes())?.draft != *body {
        return Err(invalid());
    }
    Ok(text)
}

impl HistoryStore {
    /// Resolve a saved version owned by this user. No path or executable bytes
    /// can be supplied by an assistant, a third-party package or the renderer.
    pub fn export_skill(
        &self,
        owner: &str,
        case: &str,
        base: Base,
        driver: &dyn DocumentDriver,
    ) -> DriverResult<bool> {
        let entries = self.skills(owner, case, super::Action::Versions { base: base.clone() })?;
        let entry = entries
            .first()
            .filter(|e| e.base == base && e.resources.is_none())
            .ok_or_else(changed)?;
        let text = encode(entry)?;
        let size = driver.export("导出当前版本的技能说明", "SKILL.md", &mut text.as_bytes())?;
        match size {
            None => Ok(false),
            Some(n) if n == text.len() as u64 => Ok(true),
            _ => Err(err("agent_skill_partial_export")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model_chat::skills::Action;
    use hm_runtime::platform::Document;
    use std::sync::Mutex;

    struct File(Vec<u8>);
    impl Document for File {
        fn name(&self) -> &str {
            "SKILL.md"
        }
        fn open(&mut self) -> DriverResult<Box<dyn Read + '_>> {
            Ok(Box::new(&self.0[..]))
        }
    }

    #[derive(Default)]
    struct Picker {
        input: Option<Vec<u8>>,
        cancel: bool,
        incomplete: bool,
        saved: Mutex<Vec<u8>>,
    }
    impl DocumentDriver for Picker {
        fn pick(&self, _: &str, multiple: bool) -> DriverResult<Option<Vec<Box<dyn Document>>>> {
            assert!(!multiple);
            Ok(self
                .input
                .clone()
                .map(|bytes| vec![Box::new(File(bytes)) as Box<dyn Document>]))
        }
        fn export(&self, _: &str, name: &str, source: &mut dyn Read) -> DriverResult<Option<u64>> {
            assert_eq!(name, "SKILL.md");
            if self.cancel {
                return Ok(None);
            }
            let bytes = source.read_to_end(&mut self.saved.lock().unwrap())?;
            Ok(Some((bytes - usize::from(self.incomplete)) as u64))
        }
    }
    fn load(input: &str) -> DriverResult<Option<Preview>> {
        pick(&Picker {
            input: Some(input.as_bytes().to_vec()),
            ..Default::default()
        })
    }

    #[test]
    fn inert_utf8_import_review_scope_version_and_export_roundtrip() {
        let temp = tempfile::tempdir().unwrap();
        let db = HistoryStore::new(temp.path().join("history.db"));
        let case = uuid::Uuid::new_v4().to_string();
        let other = uuid::Uuid::new_v4().to_string();
        let raw = "\u{feff}---\r\nname: proof-check\r\ndescription: >-\r\n  检查证据来源\r\nlicense: MIT\r\ncompatibility: Anjian\r\nmetadata:\r\n  author: Author\r\nallowed-tools: delete read.send\r\ndisable-model-invocation: true\r\n---\r\n# 核对\r\n\r\n不要推测末段事实\r\n";
        let preview = load(raw).unwrap().unwrap();
        assert_eq!(preview.draft.description, "检查证据来源");
        assert_eq!(preview.original_name, "proof-check");
        assert_eq!(preview.declared_tools, "delete read.send");
        assert!(preview.draft.dependencies.is_empty());
        assert_eq!(
            preview.source.digest,
            format!("{:x}", Sha256::digest(raw.as_bytes()))
        );
        assert!(db.skills("user", &case, Action::List).unwrap().is_empty());
        let mut draft = preview.draft;
        draft.name = "证据核对：\"汇总\"".into();
        draft.instructions.push_str("\n---\n列明争点\n");
        draft.inputs = "合同、凭证 #1\n明细".into();
        draft.outcome = "交付\"清单\"".into();
        draft.dependencies = vec!["case.read".into(), "case.find".into()];
        let save = |base| Action::Save {
            base,
            draft: Box::new(draft.clone()),
            enabled: false,
            personal: false,
            source: Some(preview.source.clone()),
        };
        let original = db.skills("user", &case, save(None)).unwrap().remove(0);
        assert!(db.skill_index("user", &case).unwrap().is_empty());
        let current = db
            .skills("user", &case, save(Some(original.base.clone())))
            .unwrap()
            .remove(0);
        assert_eq!(current.version, 2);
        assert_eq!(current.source.unwrap().digest, preview.source.digest);
        let driver = Picker::default();
        let export = |driver: &Picker| db.export_skill("user", &case, current.base.clone(), driver);
        for (owner, scope, base) in [
            ("user", &case, original.base),
            ("user", &other, current.base.clone()),
            ("other", &case, current.base.clone()),
        ] {
            assert!(db.export_skill(owner, scope, base, &driver).is_err());
        }
        assert!(driver.saved.lock().unwrap().is_empty());
        assert!(!export(&Picker {
            cancel: true,
            ..Default::default()
        })
        .unwrap());
        assert!(export(&Picker {
            incomplete: true,
            ..Default::default()
        })
        .is_err());
        assert!(export(&driver).unwrap());
        let bytes = driver.saved.lock().unwrap();
        let checked = decode(&bytes).unwrap();
        assert_eq!(checked.draft, draft);
        assert!(checked.draft.manual_only);
        assert_eq!(checked.source.license, "MIT");
        assert_eq!(checked.source.compatibility, "Anjian");
        let text = std::str::from_utf8(&bytes).unwrap();
        for secret in [
            &case,
            &current.base.id,
            &current.base.revision,
            &preview.source.digest,
            "read.send",
            "allowed-tools",
        ] {
            assert!(!text.contains(secret));
        }
        db.skills("user", &case, Action::Delete { base: current.base })
            .unwrap();
        assert_eq!(
            db.open()
                .unwrap()
                .query_row("SELECT count(*) FROM assistant_skill_sources", [], |r| r
                    .get::<_, u32>(0))
                .unwrap(),
            0
        );
    }
    #[test]
    fn no_import_on_cancel_oversize_or_unsupported_manifests() {
        assert!(pick(&Picker::default()).unwrap().is_none());
        for text in [
            "plain text",
            "---\nname: test\n---\nbody",
            "---\nname: one\nname: two\ndescription: abc\n---\nx",
            "---\nname: test\ndescription: abc\nhooks: x\n---\nx",
            "---\nname: test\ndescription: a\ndisable-model-invocation: invalid\n---\nx",
            "---\nname: test\ndescription: a\nmetadata:\n  a: &one foo\n  b: *one\n---\nx",
            "---\nname: test\ndescription: a\n---\nq\u{202e}exe",
            "---\nname: test\ndescription: a\n---\n",
            "---\nname: test\ndescription: a\n---\n\u{0}x",
        ] {
            assert!(load(text).is_err(), "unexpected import of {text}");
        }
        assert!(load(&"1".repeat(MAX_BYTES as usize + 1)).is_err());
        assert!(load(&format!(
            "---\nname: test\ndescription: a\n---\n{}",
            "a".repeat(4001)
        ))
        .is_err());
        assert!(decode(&[0xff, 0xfe]).is_err());
    }
}
