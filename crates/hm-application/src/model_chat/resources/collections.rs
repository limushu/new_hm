//! A library is independently owned. Methods have references, never copies or grants.
use super::{err, hash, key, storage, store::Document, Base, ModelChat, ResultView};
use crate::model_chat::skills::{self, Draft};
use hm_runtime::platform::DriverResult;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Serialize;
use std::collections::HashSet;

const ASSETS: &str = "CREATE TABLE IF NOT EXISTS assistant_skill_assets(
    id TEXT NOT NULL REFERENCES assistant_libraries ON DELETE CASCADE,
    resource_id TEXT PRIMARY KEY,name TEXT NOT NULL,origin TEXT NOT NULL,category TEXT NOT NULL,
    digest TEXT NOT NULL,content BLOB NOT NULL,enabled INTEGER NOT NULL,UNIQUE(id,digest));";

pub(in crate::model_chat) fn initialize(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS assistant_libraries(
        id TEXT PRIMARY KEY,owner TEXT NOT NULL,scope TEXT NOT NULL,revision TEXT NOT NULL,
        title TEXT NOT NULL,updated INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS assistant_libraries_owner ON assistant_libraries(owner,scope);
        CREATE TABLE IF NOT EXISTS assistant_skill_libraries(
        skill TEXT NOT NULL REFERENCES assistant_skills ON DELETE CASCADE,
        library TEXT NOT NULL REFERENCES assistant_libraries ON DELETE CASCADE,
        PRIMARY KEY(skill,library));
        CREATE VIEW IF NOT EXISTS assistant_library_access AS
         SELECT id,owner,scope,revision,id AS library FROM assistant_libraries
         UNION ALL
         SELECT s.id,s.owner,s.scope,s.revision,l.id FROM assistant_skills s
          JOIN assistant_skill_libraries b ON b.skill=s.id JOIN assistant_libraries l ON b.library=l.id
          WHERE s.enabled=1 AND l.owner=s.owner AND l.scope IN ('',s.scope);")?;
    // Development builds once keyed every file directly to a method. Preserve
    // the old method, bytes, immutable keys and provenance on the first open.
    let legacy = |c: &Connection| {
        c.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_foreign_key_list('assistant_skill_assets') WHERE [table]='assistant_skills')",[],
        |r|r.get::<_,bool>(0))
    };
    if !legacy(db)? {
        return db.execute_batch(ASSETS);
    }
    let tx = rusqlite::Transaction::new_unchecked(db, TransactionBehavior::Immediate)?;
    if legacy(&tx)? {
        tx.execute_batch("ALTER TABLE assistant_skill_assets RENAME TO legacy_skill_assets;")?;
        tx.execute_batch(ASSETS)?;
        let old=tx.prepare("SELECT DISTINCT s.id,s.owner,s.scope,json_extract(v.body,'$.name'),s.updated FROM legacy_skill_assets a
          JOIN assistant_skills s ON a.id=s.id JOIN assistant_skill_versions v ON v.id=s.id AND v.version=s.current")?
          .query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?,r.get::<_,i64>(4)?)))?
          .collect::<rusqlite::Result<Vec<_>>>()?;
        for (method, owner, scope, title, updated) in old {
            let id = key();
            tx.execute(
                "INSERT INTO assistant_libraries VALUES(?,?,?,?,?,?)",
                params![id, owner, scope, key(), title, updated],
            )?;
            tx.execute(
                "INSERT INTO assistant_skill_libraries VALUES(?,?)",
                params![method, id],
            )?;
            tx.execute("INSERT INTO assistant_skill_assets SELECT ?,resource_id,name,origin,category,digest,content,enabled
                FROM legacy_skill_assets WHERE id=?",params![id,method])?;
        }
        let complete=tx.query_row("SELECT NOT EXISTS(SELECT resource_id,name,origin,category,digest,content,enabled FROM legacy_skill_assets
                EXCEPT SELECT resource_id,name,origin,category,digest,content,enabled FROM assistant_skill_assets)",[],|r|r.get::<_,bool>(0))?;
        if !complete {
            return Err(rusqlite::Error::InvalidQuery);
        }
        tx.execute_batch("DROP TABLE legacy_skill_assets;")?;
    }
    tx.commit()
}

#[derive(Clone, Serialize)]
pub struct Collection {
    pub base: Base,
    pub title: String,
    pub personal: bool,
    pub count: u32,
    pub skills: Vec<String>,
}

pub(super) struct Save<'a> {
    pub session: &'a str,
    pub personal: bool,
    pub docs: Vec<Document>,
    pub request: Option<String>,
    pub title: String,
    pub library: Option<Base>,
    pub draft: Option<Box<Draft>>,
    pub source: Option<skills::exchange::Source>,
}

fn changed() -> hm_runtime::platform::DriverError {
    err("agent_skill_changed")
}

fn check_library(
    db: &Connection,
    owner: &str,
    scope: &str,
    base: &Base,
    accept_personal: bool,
) -> DriverResult<()> {
    let ok = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM assistant_libraries
        WHERE id=? AND revision=? AND owner=? AND (scope=? OR (? AND scope='')))",
            params![base.id, base.revision, owner, scope, accept_personal],
            |r| r.get::<_, bool>(0),
        )
        .map_err(storage)?;
    if !ok {
        return Err(changed());
    }
    Ok(())
}

pub(super) fn invalidate_methods(db: &Connection, id: &str) -> DriverResult<()> {
    db.execute(
        "UPDATE assistant_skills SET revision=? WHERE id IN
       (SELECT skill FROM assistant_skill_libraries WHERE library=?)",
        params![key(), id],
    )
    .map_err(storage)?;
    Ok(())
}
impl ModelChat {
    pub(super) fn collections(&self, owner: &str, case: &str) -> DriverResult<ResultView> {
        let db = self.history()?.open()?;
        let rows=db.prepare("SELECT l.id,l.revision,l.title,l.scope='',
            (SELECT count(*) FROM assistant_skill_assets a WHERE a.id=l.id),
            (SELECT json_group_array(s.id) FROM assistant_skill_libraries b JOIN assistant_skills s ON b.skill=s.id
             WHERE b.library=l.id AND s.owner=l.owner AND s.scope IN ('',?2))
            FROM assistant_libraries l WHERE l.owner=?1 AND l.scope IN ('',?2) ORDER BY l.updated DESC,l.id")
            .map_err(storage)?.query_map(params![owner,skills::personal_scope(case)],|r|{
                let ids:String=r.get(5)?;
                Ok(Collection{base:Base{id:r.get(0)?,revision:r.get(1)?},title:r.get(2)?,personal:r.get(3)?,count:r.get(4)?,skills:serde_json::from_str(&ids).map_err(|_|rusqlite::Error::InvalidQuery)?})
            }).map_err(storage)?.collect::<rusqlite::Result<Vec<_>>>().map_err(storage)?;
        Ok(ResultView::Collections { rows })
    }
    pub(super) fn bind(
        &self,
        owner: &str,
        case: &str,
        skill: &Base,
        libraries: &[Base],
    ) -> DriverResult<ResultView> {
        if libraries.len() > 64
            || libraries
                .iter()
                .map(|l| &l.id)
                .collect::<HashSet<_>>()
                .len()
                != libraries.len()
        {
            return Err(changed());
        }
        let mut db = self.history()?.open()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        let scope=tx.query_row("SELECT scope FROM assistant_skills WHERE id=? AND revision=? AND owner=? AND scope IN ('',?)",
            params![skill.id,skill.revision,owner,skills::personal_scope(case)],|r|r.get::<_,String>(0))
            .optional().map_err(storage)?.ok_or_else(changed)?;
        for base in libraries {
            check_library(&tx, owner, &scope, base, true)?;
        }
        tx.execute(
            "DELETE FROM assistant_skill_libraries WHERE skill=?",
            [&skill.id],
        )
        .map_err(storage)?;
        for base in libraries {
            tx.execute(
                "INSERT INTO assistant_skill_libraries VALUES(?,?)",
                params![skill.id, base.id],
            )
            .map_err(storage)?;
        }
        let base = Base {
            id: skill.id.clone(),
            revision: key(),
        };
        tx.execute(
            "UPDATE assistant_skills SET revision=?,updated=? WHERE id=?",
            params![
                base.revision,
                chrono::Utc::now().timestamp_millis(),
                base.id
            ],
        )
        .map_err(storage)?;
        tx.commit().map_err(storage)?;
        Ok(ResultView::Bound { base })
    }
    pub(super) fn remove_collection(
        &self,
        owner: &str,
        case: &str,
        base: &Base,
    ) -> DriverResult<ResultView> {
        let mut db = self.history()?.open()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        check_library(&tx, owner, skills::personal_scope(case), base, true)?;
        invalidate_methods(&tx, &base.id)?;
        tx.execute("DELETE FROM assistant_libraries WHERE id=?", [&base.id])
            .map_err(storage)?;
        tx.commit().map_err(storage)?;
        Ok(ResultView::Closed)
    }

    pub(super) fn save_collection(
        &self,
        owner: &str,
        case: &str,
        save: Save<'_>,
    ) -> DriverResult<ResultView> {
        let Save {
            session,
            personal,
            docs,
            request,
            title,
            library,
            draft,
            source,
        } = save;
        let scope = if personal {
            ""
        } else {
            skills::personal_scope(case)
        };
        if !personal && scope.is_empty() {
            return Err(changed());
        }
        let mut db = self.history()?.open()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        let stamp = hash(
            &serde_json::to_vec(&(
                session,
                personal,
                &title,
                &library,
                &draft,
                docs.iter()
                    .map(|d| (&d.origin, &d.digest))
                    .collect::<Vec<_>>(),
            ))
            .map_err(storage)?,
        );
        if let Some(request) = &request {
            // A receipt is anchored to this owner, case, attempt and exact scan.
            let saved:Option<String>=tx.query_row("SELECT json_extract(t.receipts,'$.library_receipt')
             FROM turns t JOIN sessions s ON s.id=t.session_id JOIN turn_agent_steps a ON a.seq=t.seq
             WHERE t.request_id=?1 AND t.state='complete' AND s.case_id=?2
             AND EXISTS(SELECT 1 FROM assistant_attempts x WHERE x.owner=?3 AND x.request_id=t.request_id AND x.session_id=s.id)
             AND EXISTS(SELECT 1 FROM json_each(a.steps) z WHERE json_extract(z.value,'$.resource.action')='collect'
                 AND json_extract(z.value,'$.resource.session')=?4)",
             params![request,case,owner,session],|r|r.get(0)).optional().map_err(storage)?.ok_or_else(changed)?;
            if let Some(data) = saved {
                let r: serde_json::Value = serde_json::from_str(&data).map_err(storage)?;
                if r["stamp"] != stamp {
                    return Err(changed());
                }
                let base: Base = serde_json::from_value(
                    serde_json::json!({"id":r["id"],"revision":r["revision"]}),
                )
                .map_err(storage)?;
                check_library(&tx, owner, scope, &base, false)?;
                let skill: Option<Base> =
                    serde_json::from_value(r["skill"].clone()).map_err(storage)?;
                if let Some(skill) = &skill {
                    let valid=tx.query_row("SELECT EXISTS(SELECT 1 FROM assistant_skills WHERE id=? AND revision=? AND owner=? AND scope=?)",params![skill.id,skill.revision,owner,scope],|row|row.get::<_,bool>(0)).map_err(storage)?;
                    if !valid {
                        return Err(changed());
                    }
                }
                return Ok(ResultView::Saved {
                    base,
                    personal,
                    skill,
                    count: serde_json::from_value(r["count"].clone()).map_err(storage)?,
                    added: 0,
                });
            }
        }
        let now = chrono::Utc::now().timestamp_millis();
        let mut base = if let Some(base) = library {
            check_library(&tx, owner, scope, &base, false)?;
            base
        } else {
            let title = title.trim();
            if title.is_empty() || title.chars().count() > 80 || title.chars().any(char::is_control)
            {
                return Err(err("agent_skill_invalid"));
            }
            let base = Base {
                id: key(),
                revision: key(),
            };
            tx.execute(
                "INSERT INTO assistant_libraries VALUES(?,?,?,?,?,?)",
                params![base.id, owner, scope, base.revision, title, now],
            )
            .map_err(storage)?;
            base
        };
        let mut added = 0;
        for doc in docs {
            added+=tx.execute("INSERT INTO assistant_skill_assets VALUES(?,?,?,?,?,?,?,1) ON CONFLICT(id,digest) DO NOTHING",
                params![base.id,key(),doc.name,doc.origin,doc.review.category,doc.digest,doc.bytes]).map_err(storage)?;
        }
        if added > 0 {
            base.revision = key();
            tx.execute(
                "UPDATE assistant_libraries SET revision=?,updated=? WHERE id=?",
                params![base.revision, now, base.id],
            )
            .map_err(storage)?;
            invalidate_methods(&tx, &base.id)?;
        }
        let skill = if let Some(draft) = draft {
            let method = skills::insert_method(&tx, owner, scope, source.is_none(), &draft)?;
            if let Some(source) = source {
                source.validate()?;
                tx.execute(
                    "INSERT INTO assistant_skill_sources VALUES(?,1,?)",
                    params![method.id, serde_json::to_string(&source).map_err(storage)?],
                )
                .map_err(storage)?;
            }
            tx.execute(
                "INSERT INTO assistant_skill_libraries VALUES(?,?)",
                params![method.id, base.id],
            )
            .map_err(storage)?;
            Some(method)
        } else {
            None
        };
        let count = tx
            .query_row(
                "SELECT count(*) FROM assistant_skill_assets WHERE id=?",
                [&base.id],
                |r| r.get::<_, u32>(0),
            )
            .map_err(storage)?;
        if let Some(request) = request {
            let data=serde_json::json!({"id":base.id,"revision":base.revision,"personal":personal,"count":count,"stamp":stamp,"skill":skill}).to_string();
            if tx.execute("UPDATE turns SET receipts=json_set(receipts,'$.library_receipt',?) WHERE request_id=?",params![data,request]).map_err(storage)?!=1 {return Err(changed());}
        }
        tx.commit().map_err(storage)?;
        Ok(ResultView::Saved {
            base,
            personal,
            skill,
            count,
            added,
        })
    }
}
