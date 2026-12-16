use super::*;
use sha2::{Digest, Sha256};

pub(super) fn verify(
    db: &Connection,
    owner: &str,
    scope: &Scope,
    parent: &str,
) -> DriverResult<()> {
    HistoryStore::check_owner_on(db, parent, Some(owner))?;
    let matches:bool=db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sessions WHERE id=? AND case_id=? AND provider=? AND connection=?)",
        params![parent,scope.case_id,scope.provider,scope.connection],|r|r.get(0)).map_err(storage)?;
    if !matches {
        return Err(stale());
    }
    Ok(())
}

/// Fork only displayed, completed text from the reviewed route. Never include
/// provider cursors, the submitted file projection, grants, or later messages.
pub(super) fn preview(
    db: &Connection,
    parent: &str,
    scope: &Scope,
    request: &str,
) -> DriverResult<Preview> {
    let point: i64 = db
        .query_row(
            "SELECT seq FROM turns WHERE session_id=? AND request_id=? AND state='complete'",
            params![parent, request],
            |r| r.get(0),
        )
        .optional()
        .map_err(storage)?
        .ok_or_else(stale)?;
    let total: i64 = db
        .query_row(
            "SELECT count(*) FROM turns WHERE session_id=? AND seq<=?",
            params![parent, point],
            |r| r.get(0),
        )
        .map_err(storage)?;
    let mut stmt = db
        .prepare(
            "SELECT question,answer,t.state,r.provider,r.connection FROM turns t
        LEFT JOIN turn_routes r ON r.seq=t.seq
        WHERE session_id=? AND t.seq<=? ORDER BY t.seq DESC LIMIT 6",
        )
        .map_err(storage)?;
    let mut rows = stmt.query(params![parent, point]).map_err(storage)?;
    let mut blocks = vec![];
    let mut size = 0;
    while let Some(r) = rows.next().map_err(storage)? {
        let provider: Option<String> = r.get(3).map_err(storage)?;
        let connection: Option<String> = r.get(4).map_err(storage)?;
        let state: String = r.get(2).map_err(storage)?;
        if provider.as_ref().is_some_and(|p| p != &scope.provider)
            || connection.as_ref().is_some_and(|v| v != &scope.connection)
            || state != "complete"
        {
            break;
        }
        let question: String = r.get(0).map_err(storage)?;
        let answer: String = r.get(1).map_err(storage)?;
        let block = format!("提问\n{question}\n答复\n{answer}");
        size += block.len() + 2;
        if size > 48 * 1024 {
            break;
        }
        blocks.push(block);
    }
    if blocks.is_empty() {
        return Err(err("agent_board_checkpoint"));
    }
    blocks.reverse();
    let body = blocks.join("\n\n");
    privacy::check(&body)?;
    let digest = format!("{:x}", Sha256::digest(body.as_bytes()));
    Ok(Preview {
        selection: Selection {
            request: request.into(),
            token: key(),
            digest,
        },
        body,
        count: blocks.len(),
        earlier: total as usize - blocks.len(),
    })
}

pub(super) fn plans(db: &Connection, owner: &str, case: &str) -> DriverResult<Vec<Saved>> {
    let mut stmt=db.prepare("SELECT id,version,plan FROM work_plans WHERE owner=? AND case_id=? ORDER BY updated DESC,rowid DESC").map_err(storage)?;
    let mut rows = stmt.query(params![owner, case]).map_err(storage)?;
    let mut list = vec![];
    while let Some(row) = rows.next().map_err(storage)? {
        let raw: String = row.get(2).map_err(storage)?;
        list.push(Saved {
            base: Version {
                id: row.get(0).map_err(storage)?,
                version: row.get(1).map_err(storage)?,
            },
            plan: serde_json::from_str(&raw).map_err(storage)?,
        });
    }
    Ok(list)
}
pub(super) fn save(
    db: &Connection,
    owner: &str,
    case: &str,
    base: Option<Version>,
    plan: Plan,
) -> DriverResult<()> {
    plan.validate(false)?;
    let raw = serde_json::to_string(&plan).map_err(storage)?;
    if let Some(v) = base {
        if db.execute("UPDATE work_plans SET version=?,plan=?,updated=? WHERE owner=? AND case_id=? AND id=? AND version=?",
            params![key(),raw,now(),owner,case,v.id,v.version]).map_err(storage)?!=1 {return Err(stale())}
    } else {
        let count: i64 = db
            .query_row(
                "SELECT count(*) FROM work_plans WHERE owner=? AND case_id=?",
                params![owner, case],
                |r| r.get(0),
            )
            .map_err(storage)?;
        if count >= 32 {
            return Err(err("agent_board_limit"));
        }
        db.execute(
            "INSERT INTO work_plans(id,owner,case_id,version,updated,plan) VALUES(?,?,?,?,?,?)",
            params![key(), owner, case, key(), now(), raw],
        )
        .map_err(storage)?;
    }
    Ok(())
}
pub(super) fn remove(db: &Connection, owner: &str, case: &str, v: Version) -> DriverResult<()> {
    if db
        .execute(
            "DELETE FROM work_plans WHERE owner=? AND case_id=? AND id=? AND version=?",
            params![owner, case, v.id, v.version],
        )
        .map_err(storage)?
        != 1
    {
        return Err(stale());
    }
    Ok(())
}
impl Work {
    pub(super) fn get(&self, db: &Connection) -> DriverResult<Run> {
        let raw: String = db
            .query_row(
                "SELECT body FROM work_runs WHERE id=? AND parent=? AND owner=?",
                params![self.id, self.parent, self.owner],
                |r| r.get(0),
            )
            .optional()
            .map_err(storage)?
            .ok_or_else(stale)?;
        let run: Run = serde_json::from_str(&raw).map_err(storage)?;
        if !self.matched(&run) || run.source != self.parent {
            return Err(stale());
        }
        Ok(run)
    }
    pub(super) fn save(&self, db: &Connection, run: &Run) -> DriverResult<()> {
        let raw = serde_json::to_string(&run).map_err(storage)?;
        if db
            .execute(
                "INSERT INTO work_runs(id,owner,parent,updated,body) VALUES(?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET body=excluded.body,updated=excluded.updated
            WHERE owner=excluded.owner AND parent=excluded.parent",
                params![self.id, self.owner, self.parent, now(), raw],
            )
            .map_err(storage)?
            != 1
        {
            return Err(stale());
        }
        Ok(())
    }
}
