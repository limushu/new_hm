//! Retrieval from locally approved library copies. Only user-selected excerpts
//! can become references for further reads and proposed changes in this run.
use super::{expired, hash, key, storage, store::original_bytes, text, Base};
use crate::model_chat::{
    actions::{Effect, Policy},
    agent::extensions::{
        Candidate, Capability, Context, Handle, Inspection, InspectionScope, Offer, Proposal,
    },
    passage, sources, Disclosure,
};
use hm_runtime::platform::DriverResult;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub(super) struct Read;
pub(in crate::model_chat) fn method_handles(base: &Base) -> Vec<Handle> {
    vec![Handle {
        capability: "resource.read",
        key: format!("method/{}", base.id),
        value: json!(base),
    }]
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Query {
    #[serde(default)]
    query: String,
    reference: Option<String>,
    find: Option<String>,
    #[serde(default)]
    offset: usize,
    #[serde(default)]
    skip: u32,
}

#[derive(Serialize, Deserialize)]
pub(super) struct Excerpt {
    pub base: Base,
    pub key: String,
    pub digest: String,
    pub name: String,
    pub text: String,
    pub reference: String,
}
impl Excerpt {
    pub fn get(offer: &Offer, reference: &str) -> DriverResult<Self> {
        serde_json::from_value(offer.private[reference].clone()).map_err(|_| expired())
    }
    fn verify(&self, db: &Connection, scope: &InspectionScope) -> DriverResult<()> {
        let (name, bytes) = original_bytes(db, &scope.owner, &scope.case, &self.base, &self.key)?;
        if name != self.name || hash(&bytes) != self.digest {
            return Err(expired());
        }
        Ok(())
    }
}

impl Query {
    fn parse(input: &Value, offer: &Offer) -> DriverResult<Self> {
        let q: Self = serde_json::from_value(input.clone()).map_err(|_| expired())?;
        if q.query.chars().count() > 120
            || q.query.chars().any(char::is_control)
            || q.skip > 100_000
            || q.offset > 32 * 1024 * 1024
            || q.find
                .as_deref()
                .is_some_and(|v| !passage::valid_query(v) || !sources::safe_text(v))
            || (q.reference.is_some() && (!q.query.is_empty() || q.skip > 0))
            || (q.reference.is_none() && q.offset > 0)
        {
            return Err(expired());
        }
        if let Some(id) = &q.reference {
            Excerpt::get(offer, id)?;
        }
        Ok(q)
    }
    fn candidates(
        &self,
        db: &Connection,
        scope: &InspectionScope,
        offer: &Offer,
    ) -> DriverResult<Vec<(Base, String)>> {
        if let Some(reference) = &self.reference {
            let row = Excerpt::get(offer, reference)?;
            row.verify(db, scope)?;
            return Ok(vec![(row.base, row.key)]);
        }
        // A selected method narrows the search to its actual bindings. Otherwise
        // only independent libraries visible to this case are searchable.
        let methods = offer
            .private
            .as_object()
            .ok_or_else(expired)?
            .iter()
            .filter(|(k, _)| k.starts_with("method/"))
            .map(|(_, v)| v)
            .collect::<Vec<_>>();
        let mut query=db.prepare("SELECT s.id,s.revision,a.resource_id FROM assistant_library_access s
            JOIN assistant_skill_assets a ON s.library=a.id
            JOIN assistant_libraries l ON l.id=a.id
            WHERE s.owner=?1 AND s.scope IN ('',?2) AND a.enabled=1 AND
              ((?3='[]' AND s.id=s.library) OR EXISTS(SELECT 1 FROM json_each(?3) m WHERE
                json_extract(m.value,'$.id')=s.id AND json_extract(m.value,'$.revision')=s.revision))
              AND ((instr(?4,'/')>0 AND a.origin='bundle:'||?4) OR (instr(?4,'/')=0 AND (instr(lower(a.name),lower(?4)) OR instr(lower(l.title),lower(?4)) OR instr(a.category,?4))))
            ORDER BY lower(a.name)<>lower(?4),a.name,a.resource_id,s.id LIMIT 6 OFFSET ?5").map_err(storage)?;
        let rows = query
            .query_map(
                params![
                    scope.owner,
                    scope.case,
                    serde_json::to_string(&methods).map_err(storage)?,
                    self.query.trim(),
                    self.skip
                ],
                |r| {
                    Ok((
                        Base {
                            id: r.get(0)?,
                            revision: r.get(1)?,
                        },
                        r.get(2)?,
                    ))
                },
            )
            .map_err(storage)?;
        rows.collect::<rusqlite::Result<_>>().map_err(storage)
    }
}
pub(super) fn available(ctx: &Context<'_>) -> DriverResult<bool> {
    ctx.history
        .open()?
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM assistant_libraries WHERE owner=? AND scope IN ('',?))",
            params![ctx.owner, ctx.case],
            |r| r.get(0),
        )
        .map_err(storage)
}
impl Capability for Read {
    fn policy(&self) -> Policy {
        Policy::v1("resource.read", Effect::Read)
    }
    fn title(&self) -> &'static str {
        "查阅资料库"
    }
    fn offer(&self, ctx: &Context<'_>) -> DriverResult<Option<Offer>> {
        if !available(ctx)? {
            return Ok(None);
        }
        Ok(Some(Offer{
            guidance:r#"用已收录资料前先输出 {"tool":"extension","name":"resource.read","input":{"query":"技能包相对路径、文件名或库名中的词","skip":0}}。已加载带资料的方法时仅查其关联库。每次先按名查最多六份，留空列全部。可另加 find 在这几份正文中定位原句，PDF 仅查文字层。续读用 input {"reference":"已获准的引用","offset":下一段起点}，继续查找时用 next_offset 和相同 find。未读内容不得推断。"#.into(),
            private:json!({}),..Default::default()
        }))
    }
    fn propose(&self, input: &Value, offer: &Offer) -> DriverResult<Proposal> {
        let q = Query::parse(input, offer)?;
        let target = if let Some(reference) = &q.reference {
            format!(
                "续读《{}》，从第 {} 字开始",
                Excerpt::get(offer, reference)?.name,
                q.offset.saturating_add(1)
            )
        } else {
            let bound = offer
                .private
                .as_object()
                .is_some_and(|v| v.keys().any(|k| k.starts_with("method/")));
            format!(
                "{} · {} · 跳过 {} 份",
                if bound {
                    "所选技能的关联库"
                } else {
                    "当前可用资料库"
                },
                if q.query.trim().is_empty() {
                    "全部文件"
                } else {
                    q.query.trim()
                },
                q.skip
            )
        };
        let target = match q.find {
            Some(find) => format!("{target} · 在正文中查找「{find}」"),
            None => target,
        };
        Ok(Proposal::Inspect {
            target,
            purpose: "在本机预览文件名和正文。仅将你勾选的片段提供给当前模型，底本保持原样。"
                .into(),
        })
    }
    fn inspect(
        &self,
        scope: &InspectionScope,
        input: &Value,
        offer: &Offer,
    ) -> DriverResult<Inspection> {
        let q = Query::parse(input, offer)?;
        let db = scope.history.open()?;
        let targets = q.candidates(&db, scope, offer)?;
        let mut rows = vec![];
        let mut skipped = 0;
        let mut unmatched = 0;
        let mut partial = 0;
        let budget = (12_000 / targets.len().max(1)).min(8600);
        for (base, k) in &targets {
            let (name, bytes) = original_bytes(&db, &scope.owner, &scope.case, base, k)?;
            let doc = match text::document(&name, &bytes) {
                Ok(doc) => doc,
                Err(e) if targets.len() == 1 => return Err(e),
                Err(_) => {
                    skipped += 1;
                    continue;
                }
            };
            partial += usize::from(doc.missing() > 0);
            let Some(part) = passage::select(&doc, q.offset, q.find.as_deref(), usize::MAX, budget)
            else {
                unmatched += 1;
                continue;
            };
            let (at, quote) = part.quote();
            let total = doc.body().chars().count();
            let digest = hash(&bytes);
            let heading = format!(
                "《{}》 · {}第 {}–{} 字，共 {} 字 · {}{} · 留存副本 {}{}",
                name,
                part.position(),
                part.start + 1,
                part.end,
                total,
                part.matches(),
                if part.next {
                    format!("续读 offset={}", part.end)
                } else {
                    "已到末尾".into()
                },
                &digest[..12],
                if doc.page_count() == 0 {
                    String::new()
                } else {
                    format!(" · {}", doc.coverage())
                }
            );
            let evidence = super::super::agent::Source {
                id: format!("{}/{}/{}", base.id, base.revision, k),
                origin: Some("resource.read".into()),
                quote,
                version: digest.clone(),
                offset: at,
                name: name.clone(),
                page: part.page,
            };
            let reference = format!("R{}", &key()[..8]);
            let item = Excerpt {
                base: base.clone(),
                key: k.clone(),
                digest,
                name,
                text: part.excerpt,
                reference,
            };
            rows.push(Candidate {
                history: None,
                evidence: Some(evidence),
                text: format!("{} · {heading}\n{}", item.reference, item.text),
                locator: json!(item),
            });
        }
        let mut summary = format!(
            "资料库匹配 {} 份，可提供 {} 段，未取得正文 {} 份",
            targets.len(),
            rows.len(),
            skipped
        );
        if unmatched > 0 {
            summary.push_str(&format!("，指定位置无正文或未命中 {unmatched} 份"));
        }
        if partial > 0 {
            summary.push_str(&format!(
                "，{partial} 份 PDF 存在未提取到文字的页面，不能排除扫描内容"
            ));
        }
        if targets.len() == 6 {
            summary.push_str(&format!("，可用 skip={} 继续查找", q.skip + 6));
        }
        Ok(Inspection {
            local_scope: None,
            disclosure: Some(Disclosure::Excerpts),
            summary,
            rows,
        })
    }
    fn disclose(&self, scope: &InspectionScope, rows: &[&Candidate]) -> DriverResult<Vec<Handle>> {
        let db = scope.history.open()?;
        rows.iter()
            .map(|r| {
                let item: Excerpt =
                    serde_json::from_value(r.locator.clone()).map_err(|_| expired())?;
                item.verify(&db, scope)?;
                Ok(Handle {
                    capability: "resource.compose",
                    key: item.reference,
                    value: r.locator.clone(),
                })
            })
            .collect()
    }
}
