//! Keep only annotations, bound to immutable local step receipts.
use super::*;

pub(in crate::model_chat) fn initialize(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS evidence_marks(
        id TEXT PRIMARY KEY, owner TEXT NOT NULL,
        seq INTEGER NOT NULL REFERENCES turn_agent_steps(seq) ON DELETE CASCADE,
        entry INTEGER NOT NULL, seal TEXT NOT NULL, version TEXT NOT NULL,
        body TEXT NOT NULL, updated INTEGER NOT NULL);
        CREATE UNIQUE INDEX IF NOT EXISTS evidence_issue ON evidence_marks(owner,seq,entry,json_extract(body,'$.issue'));
        CREATE INDEX IF NOT EXISTS evidence_seq ON evidence_marks(seq);")
}

const SCOPE:&str=" FROM evidence_marks m JOIN turns t ON t.seq=m.seq
    JOIN sessions s ON s.id=t.session_id JOIN turn_agent_steps a ON a.seq=m.seq
    WHERE m.owner=?1 AND s.case_id=?2 AND t.state='complete'
    AND NOT EXISTS(SELECT 1 FROM imported_turns i WHERE i.seq=t.seq)
    AND NOT EXISTS(SELECT 1 FROM conversation_owners c WHERE c.session_id=s.id AND c.owner IS NOT ?1)";
pub(super) fn available(history: &HistoryStore, owner: &str, case: &str) -> DriverResult<bool> {
    history
        .open()?
        .query_row(
            &format!("SELECT EXISTS(SELECT 1 {SCOPE})"),
            params![owner, case],
            |r| r.get(0),
        )
        .map_err(storage)
}
fn receipt(
    db: &Connection,
    owner: &str,
    case: &str,
    at: &Address,
) -> DriverResult<(i64, Vec<Step>)> {
    HistoryStore::check_owner_on(db, &at.session, Some(owner))?;
    // Imported turns retain their ordinal, but never confer an original.
    // A later local tool read in the same conversation is independently valid.
    let (seq,raw): (i64,Option<String>)=db.query_row("SELECT t.seq, CASE WHEN t.state='complete'
        AND NOT EXISTS(SELECT 1 FROM imported_turns i WHERE i.seq=t.seq) THEN a.steps END
        FROM turns t JOIN sessions s ON s.id=t.session_id LEFT JOIN turn_agent_steps a ON a.seq=t.seq
        WHERE s.id=? AND s.case_id=?
        ORDER BY t.seq LIMIT 1 OFFSET ?",params![at.session,case,i64::try_from(at.turn).map_err(|_|invalid())?],
        |r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(storage)?.ok_or_else(stale)?;
    Ok((
        seq,
        serde_json::from_str(&raw.ok_or_else(stale)?).map_err(storage)?,
    ))
}
fn empty() -> Annotation {
    Annotation {
        issue: String::new(),
        date: None,
        reason: String::new(),
        gap: String::new(),
        review: Review::Pending,
        relation: Relation::Unclear,
    }
}
fn row(
    db: &Connection,
    seq: i64,
    owner: &str,
    entry: usize,
    issue: &str,
) -> DriverResult<Option<Key>> {
    db.query_row("SELECT id,version FROM evidence_marks WHERE owner=? AND seq=? AND entry=? AND json_extract(body,'$.issue')=?",
       params![owner,seq,i64::try_from(entry).map_err(storage)?,issue],|r|Ok(Key{id:r.get(0)?,version:r.get(1)?})).optional().map_err(storage)
}
fn bounded(keys: &[Key]) -> DriverResult<()> {
    if !(1..=8).contains(&keys.len())
        || keys.iter().map(|k| &k.id).collect::<HashSet<_>>().len() != keys.len()
    {
        return Err(invalid());
    }
    Ok(())
}
impl<F: CaseFiles> Access<'_, F> {
    fn bind(&self, at: &Address, seq: i64, source: &Source) -> DriverResult<String> {
        if source.quote.trim().is_empty()
            || source.quote.chars().count() > 4096
            || source.name.trim().is_empty()
            || source.offset.checked_add(source.quote.len()).is_none()
        {
            return Err(invalid());
        }
        privacy::check(&source.quote)?;
        privacy::check(&source.name)?;
        digest(&(self.owner, self.case, seq, &at.session, at.step, source))
    }
    fn load(&self, db: &Connection, key: &Key) -> DriverResult<Entry> {
        let (seq,at,seal,body,raw,updated):(i64,Address,String,String,Option<String>,i64)=db.query_row(
            &format!("SELECT m.seq,s.id,(SELECT count(*) FROM turns prev WHERE prev.session_id=s.id AND prev.seq<t.seq),
             m.entry,m.seal,m.body,json_extract(a.steps,'$['||m.entry||'].source'),m.updated {SCOPE} AND m.id=?3 AND m.version=?4"),
            params![self.owner,self.case,key.id,key.version],|r|Ok((r.get(0)?,Address{session:r.get(1)?,turn:r.get::<_,u32>(2)? as usize,step:r.get::<_,u32>(3)? as usize},r.get(4)?,r.get(5)?,r.get(6)?,r.get(7)?)))
            .optional().map_err(storage)?.ok_or_else(stale)?;
        let source: Source = serde_json::from_str(&raw.ok_or_else(stale)?).map_err(storage)?;
        if self.bind(&at, seq, &source)? != seal {
            return Err(stale());
        }
        let form: Annotation = serde_json::from_str(&body).map_err(storage)?;
        form.validate()?;
        Ok(Entry {
            target: Target {
                at,
                seal,
                key: Some(key.clone()),
            },
            source,
            form,
            updated,
            proof: Proof::Unchecked,
        })
    }
    pub(super) fn search(&self, s: &Search, max: usize) -> DriverResult<Panel> {
        s.validate()?;
        let mut db = self.history.open()?;
        let db = db.transaction().map_err(storage)?;
        let order = if s.timeline {
            "json_extract(m.body,'$.date') IS NULL, json_extract(m.body,'$.date'),"
        } else {
            ""
        };
        let sql=format!("SELECT m.id,m.version {SCOPE}
            AND (?3 IS NULL OR json_extract(m.body,'$.review')=?3)
            AND (?4='' OR instr(lower(json_extract(m.body,'$.issue') || char(10) ||
              json_extract(m.body,'$.reason') || char(10) || json_extract(m.body,'$.gap') || char(10) ||
              coalesce(json_extract(m.body,'$.date'),'') || char(10) ||
              json_extract(a.steps,'$['||m.entry||'].source.name') || char(10) ||
              json_extract(a.steps,'$['||m.entry||'].source.quote')),lower(?4))>0)
            ORDER BY {order} m.updated DESC, m.seq DESC, m.entry, m.id LIMIT ?5 OFFSET ?6");
        let mut q = db.prepare(&sql).map_err(storage)?;
        let status = s.review.map(|x| match x {
            Review::Pending => "pending",
            Review::Checked => "checked",
            Review::Disputed => "disputed",
        });
        let mut keys = q
            .query_map(
                params![
                    self.owner,
                    self.case,
                    status,
                    s.query,
                    (max + 1) as i64,
                    s.offset as i64
                ],
                |r| {
                    Ok(Key {
                        id: r.get(0)?,
                        version: r.get(1)?,
                    })
                },
            )
            .map_err(storage)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(storage)?;
        let more = keys.len() > max;
        keys.truncate(max);
        Ok(Panel {
            rows: keys
                .iter()
                .map(|k| self.load(&db, k))
                .collect::<DriverResult<_>>()?,
            more,
            excerpt: None,
        })
    }
    fn prepare(&self, at: Address) -> DriverResult<Vec<Entry>> {
        let db = self.history.open()?;
        let (seq, steps) = receipt(&db, self.owner, self.case, &at)?;
        let step = steps.get(at.step).ok_or_else(stale)?;
        let mut items = vec![];
        if let Some(comparison) = &step.comparison {
            if steps[at.step + 1..]
                .iter()
                .any(|s| s.direction.is_some() || s.comparison.is_some())
                || !(2..=8).contains(&comparison.lines.len())
            {
                return Err(stale());
            }
            for line in &comparison.lines {
                let index = line
                    .reference
                    .strip_prefix('E')
                    .and_then(|s| s.parse::<usize>().ok())
                    .and_then(|i| i.checked_sub(1))
                    .filter(|i| *i < at.step)
                    .ok_or_else(stale)?;
                items.push((
                    index,
                    Annotation {
                        issue: comparison.issue.trim().into(),
                        reason: line.reason.trim().into(),
                        relation: line.relation,
                        gap: comparison.gap.trim().into(),
                        ..empty()
                    },
                ));
            }
        } else {
            items.push((at.step, empty()));
        }
        let mut results = vec![];
        for (step, form) in items {
            let at = Address { step, ..at.clone() };
            let mut entry = if let Some(key) = row(&db, seq, self.owner, step, &form.issue)? {
                self.load(&db, &key)?
            } else {
                let source = steps[step].source.clone().ok_or_else(stale)?;
                let seal = self.bind(&at, seq, &source)?;
                Entry {
                    source,
                    target: Target {
                        at,
                        seal,
                        key: None,
                    },
                    form,
                    proof: Proof::Unchecked,
                    updated: 0,
                }
            };
            entry.proof = self.proof(&entry.source);
            results.push(entry);
        }
        Ok(results)
    }
    pub(super) fn check(&self, keys: &[Key]) -> DriverResult<Vec<Entry>> {
        bounded(keys)?;
        let db = self.history.open()?;
        let mut out = vec![];
        for key in keys {
            let mut entry = self.load(&db, key)?;
            entry.proof = self.proof(&entry.source);
            out.push(entry);
        }
        for key in keys {
            self.load(&db, key)?;
        }
        Ok(out)
    }
}

impl<F: CaseFiles> Access<'_, F> {
    fn resolve(&self, db: &Connection, t: &Target) -> DriverResult<(i64, Source)> {
        let (seq, steps) = receipt(db, self.owner, self.case, &t.at)?;
        let source = steps
            .get(t.at.step)
            .and_then(|s| s.source.as_ref())
            .ok_or_else(stale)?;
        if self.bind(&t.at, seq, source)? != t.seal {
            return Err(stale());
        }
        if let Some(k) = &t.key {
            let entry = self.load(db, k)?;
            if entry.target.seal != t.seal {
                return Err(stale());
            }
        }
        Ok((seq, source.clone()))
    }
    fn save(
        &self,
        items: Vec<Change>,
        guard: &impl Fn() -> DriverResult<()>,
    ) -> DriverResult<Vec<Entry>> {
        let mut db = self.history.open()?;
        let mut seen = HashSet::new();
        if !(1..=8).contains(&items.len()) {
            return Err(invalid());
        }
        let mut proofs = vec![];
        for change in &items {
            change.form.validate()?;
            if !seen.insert(change.target.at.clone()) {
                return Err(invalid());
            }
            let (_, source) = self.resolve(&db, &change.target)?;
            let proof = self.proof(&source);
            if change.form.review == Review::Checked && !proof.confirmed() {
                return Err(err("agent_evidence_unverified"));
            }
            proofs.push(proof);
        }
        // No file IO while holding a SQLite write transaction. All receipts
        // and optimistic keys are resolved again under the write lock.
        guard()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        let updated = chrono::Utc::now().timestamp_millis();
        let mut entries = vec![];
        for (Change { target, form }, proof) in items.into_iter().zip(proofs) {
            let (seq, _) = self.resolve(&tx, &target)?;
            if let Some(found) = row(&tx, seq, self.owner, target.at.step, &form.issue)? {
                if Some(found) != target.key {
                    return Err(err("agent_evidence_duplicate"));
                }
            }
            let body = serde_json::to_string(&form).map_err(storage)?;
            let version = uid();
            let id = if let Some(key) = target.key {
                let n=tx.execute("UPDATE evidence_marks SET body=?,updated=?,version=? WHERE owner=? AND id=? AND version=? AND seal=?",
                    params![body,updated,version,self.owner,key.id,key.version,target.seal]).map_err(storage)?;
                if n != 1 {
                    return Err(stale());
                }
                key.id
            } else {
                let id = uid();
                tx.execute("INSERT INTO evidence_marks(id,owner,seq,entry,seal,version,body,updated) VALUES(?,?,?,?,?,?,?,?)",
                    params![id,self.owner,seq,i64::try_from(target.at.step).map_err(storage)?,target.seal,version,body,updated]).map_err(storage)?;
                id
            };
            let mut entry = self.load(&tx, &Key { id, version })?;
            entry.proof = proof;
            entries.push(entry);
        }
        guard()?;
        tx.commit().map_err(storage)?;
        Ok(entries)
    }
    fn remove(&self, key: Key, guard: &impl Fn() -> DriverResult<()>) -> DriverResult<()> {
        let mut db = self.history.open()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        self.load(&tx, &key)?;
        if tx
            .execute(
                "DELETE FROM evidence_marks WHERE id=? AND version=? AND owner=?",
                params![key.id, key.version, self.owner],
            )
            .map_err(storage)?
            != 1
        {
            return Err(stale());
        }
        guard()?;
        tx.commit().map_err(storage)
    }
}
impl ModelChat {
    pub fn with_evidence_ledger(mut self, files: impl CaseFiles + Send + Sync + 'static) -> Self {
        self.extensions.install(tool::Lookup(files));
        self
    }
    pub fn evidence_ledger(
        &self,
        files: &impl CaseFiles,
        owner: &str,
        case: &str,
        action: Action,
        guard: impl Fn() -> DriverResult<()>,
    ) -> DriverResult<Panel> {
        guard()?;
        if owner.trim().is_empty() || !Uuid::parse_str(case).is_ok_and(|id| !id.is_nil()) {
            return Err(invalid());
        }
        let ctx = Access {
            history: self.history()?,
            files,
            owner,
            case,
        };
        let panel = match action {
            Action::List { search } => ctx.search(&search, 24)?,
            Action::Prepare { at } => Panel {
                rows: ctx.prepare(at)?,
                ..Panel::default()
            },
            Action::Save { items } => Panel {
                rows: ctx.save(items, &guard)?,
                ..Panel::default()
            },
            Action::Remove { key } => {
                ctx.remove(key, &guard)?;
                Panel::default()
            }
            Action::Check { keys } => Panel {
                rows: ctx.check(&keys)?,
                ..Panel::default()
            },
            Action::Excerpt { keys } => {
                let rows = ctx.check(&keys)?;
                let mut text =
                    String::from("本案证据摘录（仅供核对，区分引文、人工判断和待补事项）");
                for row in &rows {
                    text.push_str("\n\n");
                    text.push_str(&row.excerpt()?);
                }
                if text.chars().count() > 16000 {
                    return Err(err("agent_evidence_long"));
                }
                privacy::check(&text)?;
                Panel {
                    rows,
                    excerpt: Some(text),
                    more: false,
                }
            }
        };
        guard()?;
        Ok(panel)
    }
}
