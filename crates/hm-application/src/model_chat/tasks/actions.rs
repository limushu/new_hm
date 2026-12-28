//! Effects are authorized here. Model output can request a read or a proposal,
//! never construct a confirmation. Each effect owner commits its decision and
//! its existing execution lease in the same transaction, even after restart.
use hm_core::{Error, Result};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use sha2::{Digest, Sha256};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Effect {
    Read,
    Ask,
    Progress,
    Propose,
    Write,
    Deliver,
}

/// Bounded projection, not a second business log. Never forward edited
/// text, dates, signatures, paths, rejected bodies or driver identifiers.
/// Only the same conversation and connection receive these status flags.
impl crate::model_chat::history::HistoryStore {
    pub(in crate::model_chat) fn action_status(
        &self,
        owner: &str,
        scope: &crate::model_chat::Scope,
        session: &str,
    ) -> hm_runtime::platform::DriverResult<String> {
        use crate::model_chat::history::storage;
        let db = self.open()?;
        Self::check_owner_on(&db, session, Some(owner))?;
        let mut statement=db.prepare(
            "SELECT json_extract(t.receipts,'$.task'), json_extract(t.receipts,'$.record'), json_extract(t.receipts,'$.event'),
            json_type(t.receipts,'$.word_edit') IS NOT NULL, json_type(t.receipts,'$.word_rejected') IS NOT NULL
            FROM turns t JOIN sessions s ON s.id=t.session_id
            LEFT JOIN turn_routes r ON r.seq=t.seq
            WHERE s.id=? AND s.case_id=? AND s.provider=? AND s.connection=? AND r.seq IS NULL
            ORDER BY t.seq DESC LIMIT 6"
        ).map_err(storage)?;
        let rows = statement
            .query_map(
                params![session, scope.case_id, scope.provider, scope.connection],
                |r| {
                    Ok((
                        r.get::<_, Option<String>>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, Option<String>>(2)?,
                        r.get::<_, bool>(3)?,
                        r.get::<_, bool>(4)?,
                    ))
                },
            )
            .map_err(storage)?;
        let mut lines = Vec::new();
        for (idx, row) in rows.enumerate() {
            let (task, record, event, written, rejected) = row.map_err(storage)?;
            let mut statuses = Vec::new();
            match task.as_deref() {
                Some("已拒绝，未保存") => statuses.push("已拒绝待办"),
                Some("已添加到本案待办") => statuses.push("已保存待办"),
                Some("已更新本案待办") => statuses.push("已更新待办"),
                Some("已完成本案待办") => statuses.push("已标记待办完成"),
                _ => {}
            }
            match record.as_deref() {
                Some("已拒绝，未保存") => statuses.push("已拒绝记录"),
                Some("已存为工作记录") => statuses.push("已保存工作记录"),
                _ => {}
            }
            match event.as_deref() {
                Some("已拒绝，未保存") => statuses.push("已拒绝日程"),
                Some("已添加到本案日程") => statuses.push("已保存日程"),
                _ => {}
            }
            if written {
                statuses.push("已写入所选原件修改或批注")
            } else if rejected {
                statuses.push("已拒绝原件修改或批注")
            }
            if !statuses.is_empty() {
                lines.push(format!("前{}轮　{}", idx + 1, statuses.join("、")))
            }
        }
        if lines.is_empty() {
            return Ok(String::new());
        }
        Ok(format!("案笺在本会话记录的操作结果（按当时状态，已编辑正文未提供，不代表当前状态或未来授权）。如需核对现况请申请读取，勿自动重做。\n{}\n",lines.join("\n")))
    }
}

#[derive(Clone, Copy)]
pub(crate) struct Policy {
    pub name: &'static str,
    pub version: u16,
    pub effect: Effect,
}

impl Policy {
    pub const fn v1(name: &'static str, effect: Effect) -> Self {
        Self {
            name,
            version: 1,
            effect,
        }
    }
    pub fn model_callable(self) -> bool {
        matches!(
            self.effect,
            Effect::Read | Effect::Ask | Effect::Propose | Effect::Progress
        )
    }
}
pub(crate) const WORD: Policy = Policy::v1("word.apply", Effect::Write);
pub(crate) const INBOX: Policy = Policy::v1("inbox.deliver", Effect::Deliver);

pub(crate) fn initialize(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS action_decisions(
        capability TEXT NOT NULL, action_id TEXT NOT NULL, version INTEGER NOT NULL,
        decision TEXT NOT NULL, fingerprint TEXT NOT NULL, decided_at INTEGER NOT NULL,
        PRIMARY KEY(capability,action_id));",
    )
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Consent {
    Confirm,
    Reject,
    Scheduled,
}

/// `scope` contains the verified account/case, target and reviewed payload.
/// The ledger never copies the original content. Terminal decisions cannot
/// be changed by another window, a retry, or a later version of a tool.
pub(crate) fn decide(
    tx: &Transaction<'_>,
    policy: Policy,
    id: &str,
    scope: &[&str],
    consent: Consent,
) -> Result<()> {
    let invalid = || Error::Validation("agent_action_changed".into());
    if policy.model_callable()
        || (consent == Consent::Scheduled && policy.effect != Effect::Deliver)
        || id.is_empty()
        || scope.is_empty()
        || scope[0].is_empty()
    {
        return Err(invalid());
    }
    let decision = match consent {
        Consent::Confirm => "confirmed",
        Consent::Reject => "rejected",
        Consent::Scheduled => "scheduled",
    };
    let mut hash = Sha256::new();
    for field in scope {
        hash.update((field.len() as u64).to_be_bytes());
        hash.update(field.as_bytes());
    }
    let fingerprint = format!("{:x}", hash.finalize());
    let args = params![policy.name, id, policy.version, decision, fingerprint];
    tx.execute(
        "INSERT INTO action_decisions VALUES(?1,?2,?3,?4,?5,unixepoch())
                ON CONFLICT(capability,action_id) DO NOTHING",
        args,
    )?;
    tx.query_row(
        "SELECT 1 FROM action_decisions WHERE capability=?1 AND action_id=?2
                  AND version=?3 AND decision=?4 AND fingerprint=?5",
        args,
        |_| Ok(()),
    )
    .optional()?
    .ok_or_else(invalid)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn decision_binds_version_target_payload_and_cannot_escalate() {
        let mut db = Connection::open_in_memory().unwrap();
        initialize(&db).unwrap();
        let tx = db.transaction().unwrap();
        let args = ["owner", "case", "target", "sha"];
        assert!(decide(&tx, WORD, "id", &args, Consent::Scheduled).is_err());
        for policy in [WORD, INBOX] {
            decide(&tx, policy, "id", &args, Consent::Confirm).unwrap();
            decide(&tx, policy, "id", &args, Consent::Confirm).unwrap();
            for i in 0..args.len() {
                let mut stale = args;
                stale[i] = "changed";
                assert!(decide(&tx, policy, "id", &stale, Consent::Confirm).is_err());
            }
            assert!(decide(
                &tx,
                Policy {
                    version: 2,
                    ..policy
                },
                "id",
                &args,
                Consent::Confirm
            )
            .is_err());
            assert!(decide(&tx, policy, "id", &args, Consent::Reject).is_err());
            decide(&tx, policy, "denied", &args, Consent::Reject).unwrap();
            assert!(decide(&tx, policy, "denied", &args, Consent::Confirm).is_err());
        }
    }
}
