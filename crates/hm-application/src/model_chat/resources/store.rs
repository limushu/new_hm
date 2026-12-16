//! A method has zero or more immutable local resources. Membership changes
//! never replace method instructions. All entries are scoped by owner and case.
use super::{
    err, expired, extension, hash, inspect, key, storage, Base, ModelChat, ResultView, Stored,
};
use crate::{errors::core_error, model_chat::documents, workspace::WorkspaceCell};
use hm_runtime::platform::DriverResult;
use rusqlite::{params, OptionalExtension};

pub(super) struct Document {
    pub name: String,
    pub origin: String,
    pub digest: String,
    pub bytes: Vec<u8>,
    pub review: inspect::Review,
}
fn changed() -> hm_runtime::platform::DriverError {
    err("agent_skill_changed")
}
impl ModelChat {
    // Filter only by an explicit title. The result is a local search, never
    // permission to choose a version, write a file, or share a filename.
    pub(in crate::model_chat) fn resource_filter(
        &self,
        owner: &str,
        case: &str,
        base: &Base,
        question: &str,
    ) -> DriverResult<String> {
        let ResultView::Library { rows, .. } = self.browse(owner, case, base, None)? else {
            return Err(changed());
        };
        let question = question.to_lowercase();
        let title = rows
            .iter()
            .filter(|r| r.enabled && r.creatable)
            .filter_map(|r| r.name.rsplit_once('.').map(|(s, _)| s))
            .filter(|stem| stem.chars().count() >= 2 && question.contains(&stem.to_lowercase()))
            .max_by_key(|stem| stem.chars().count());
        Ok(title.unwrap_or_default().to_owned())
    }
    pub(super) fn browse(
        &self,
        owner: &str,
        case: &str,
        base: &Base,
        toggle: Option<(String, bool)>,
    ) -> DriverResult<ResultView> {
        let mut db = self.history()?.open()?;
        let tx = db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(storage)?;
        let valid=tx.query_row("SELECT EXISTS(SELECT 1 FROM assistant_library_access WHERE id=? AND revision=? AND owner=? AND scope IN ('',?))",params![base.id,base.revision,owner,case],|r|r.get::<_,bool>(0)).map_err(storage)?;
        if !valid {
            return Err(changed());
        }
        let mut current = base.clone();
        if let Some((k, enabled)) = toggle {
            let (library, previous): (String, bool) = tx
                .query_row(
                    "SELECT id, enabled FROM assistant_skill_assets WHERE resource_id=? AND id IN
                 (SELECT library FROM assistant_library_access WHERE id=?)",
                    params![k, base.id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(storage)?
                .ok_or_else(changed)?;
            if enabled != previous {
                tx.execute(
                    "UPDATE assistant_skill_assets SET enabled=? WHERE resource_id=?",
                    params![enabled, k],
                )
                .map_err(storage)?;
                tx.execute(
                    "UPDATE assistant_libraries SET revision=?,updated=? WHERE id=?",
                    params![key(), chrono::Utc::now().timestamp_millis(), library],
                )
                .map_err(storage)?;
                super::collections::invalidate_methods(&tx, &library)?;
                current.revision = tx
                    .query_row(
                        "SELECT revision FROM assistant_library_access WHERE id=? AND library=?",
                        params![base.id, library],
                        |r| r.get(0),
                    )
                    .map_err(storage)?;
            }
        }
        let rows = tx
            .prepare(
                "SELECT resource_id,name,origin,category,enabled FROM assistant_skill_assets
             WHERE id IN (SELECT library FROM assistant_library_access WHERE id=?) ORDER BY enabled DESC,name,resource_id",
            )
            .map_err(storage)?
            .query_map([&base.id], |r| {
                let name: String = r.get(1)?;
                Ok(Stored {
                    key: r.get(0)?,
                    creatable: inspect::creatable(&extension(&name)),
                    name,
                    origin: r.get(2)?,
                    category: r.get(3)?,
                    enabled: r.get(4)?,
                })
            })
            .map_err(storage)?
            .collect::<rusqlite::Result<_>>()
            .map_err(storage)?;
        tx.commit().map_err(storage)?;
        Ok(ResultView::Library {
            base: current,
            rows,
        })
    }
    /// A retry in the same case uses the same material id. Verify actual bytes.
    pub fn create_from_resource(
        &self,
        workspace: &WorkspaceCell,
        owner: &str,
        case: &str,
        selection: &Selection,
        request: &str,
        name: &str,
    ) -> DriverResult<String> {
        let Selection { base, key, review } = selection;
        let id = documents::material_id(
            case,
            request,
            &format!(
                "asset/{}/{}/{}/{}{}",
                base.id,
                base.revision,
                key,
                name,
                review.as_deref().unwrap_or_default()
            ),
        )?;
        let workspace = workspace.lock()?;
        let mut db = self.history()?.open()?;
        let tx = db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(storage)?;
        let (original, mut bytes) = original_bytes(&tx, owner, case, base, key)?;
        if let Some(approved) = review {
            let draft = super::drafting::load(&tx, owner, case, request)?;
            if draft.name != name || draft.base != *base || draft.key != *key {
                return Err(changed());
            }
            let plan = draft.render(&original, &bytes)?;
            if hash(&plan.bytes) != *approved {
                return Err(expired());
            }
            bytes = plan.bytes;
        }
        let ext = extension(&original);
        if !inspect::creatable(&ext) {
            return Err(err("agent_source_format"));
        }
        if extension(name) != ext
            || name.trim() != name
            || name.contains(['\\', '/', ':'])
            || name.chars().count() > 180
            || name.chars().any(char::is_control)
            || name.starts_with('.')
        {
            return Err(err("agent_asset_name"));
        }
        workspace
            .import_reader_with_id(&documents::target(case), name, &mut bytes.as_slice(), &id)
            .map_err(core_error)?;
        let path = workspace.material_path(&id).map_err(core_error)?;
        if std::fs::metadata(&path).map_err(storage)?.len() != bytes.len() as u64
            || std::fs::read(path).map_err(storage)? != bytes
        {
            return Err(expired());
        }
        if review.is_some() {
            let changed_rows = tx
                .execute(
                    "UPDATE turns SET receipts=json_set(receipts,'$.composition_receipt',?1)
              WHERE request_id=?2 AND (json_extract(receipts,'$.composition_receipt') IS NULL
              OR json_extract(receipts,'$.composition_receipt')=?1)",
                    params![id, request],
                )
                .map_err(storage)?;
            if changed_rows != 1 {
                return Err(expired());
            }
            tx.commit().map_err(storage)?;
        }
        Ok(id)
    }
}
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    pub base: Base,
    pub key: String,
    pub review: Option<String>,
}
pub(super) fn original_bytes(
    db: &rusqlite::Connection,
    owner: &str,
    case: &str,
    base: &Base,
    key: &str,
) -> DriverResult<(String, Vec<u8>)> {
    let (original,digest,bytes)=db.query_row("SELECT a.name,a.digest,a.content FROM assistant_library_access s JOIN assistant_skill_assets a ON s.library=a.id
          WHERE s.owner=? AND s.scope IN ('',?) AND s.id=? AND s.revision=? AND a.resource_id=? AND a.enabled=1",
          params![owner,case,base.id,base.revision,key],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,Vec<u8>>(2)?))).optional().map_err(storage)?.ok_or_else(changed)?;
    if digest != hash(&bytes) {
        return Err(expired());
    }
    Ok((original, bytes))
}
