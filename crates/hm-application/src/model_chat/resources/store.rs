//! A method has zero or more immutable local resources. Membership changes
//! never replace method instructions. All entries are scoped by owner and case.
use super::{
    err, expired, extension, hash, inspect, key, storage, Base, ModelChat, ResultView, Stored,
};
use crate::{
    errors::core_error,
    model_chat::{
        documents,
        skills::{Action, Draft},
    },
    workspace::WorkspaceCell,
};
use hm_runtime::platform::DriverResult;
use rusqlite::{params, Connection, OptionalExtension};
use std::cell::Cell;

pub(super) struct Document {
    pub name: String,
    pub origin: String,
    pub digest: String,
    pub bytes: Vec<u8>,
    pub review: inspect::Review,
}
pub(in crate::model_chat) struct Bundle {
    pub id: String,
    docs: Vec<Document>,
    added: Cell<usize>,
    existing: Cell<Option<String>>,
    request: Option<String>,
    case: String,
}
impl Bundle {
    pub(in crate::model_chat) fn current(
        &self,
        db: &Connection,
        owner: &str,
        scope: &str,
    ) -> DriverResult<Option<String>> {
        let active = db
            .query_row(
                "SELECT s.id,s.enabled FROM assistant_skills s WHERE s.owner=? AND s.scope=?
             AND EXISTS(SELECT 1 FROM assistant_skill_assets a WHERE a.id=s.id)",
                params![owner, scope],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?)),
            )
            .optional()
            .map_err(storage)?;
        let row = match active {
            Some((_, false)) => return Err(err("agent_library_disabled")),
            Some((id, true)) => Some(id),
            None => None,
        };
        self.existing.set(row.clone());
        Ok(row)
    }
    pub(in crate::model_chat) fn append(&self, db: &Connection, id: &str) -> DriverResult<()> {
        let mut insert=db.prepare("INSERT INTO assistant_skill_assets(id,resource_id,name,origin,category,digest,content,enabled) VALUES(?,?,?,?,?,?,?,1) ON CONFLICT(id,digest) DO NOTHING").map_err(storage)?;
        for doc in &self.docs {
            let n = insert
                .execute(params![
                    id,
                    key(),
                    doc.name,
                    doc.origin,
                    doc.review.category,
                    doc.digest,
                    doc.bytes
                ])
                .map_err(storage)?;
            self.added.set(self.added.get() + n);
        }
        if let Some(request) = &self.request {
            // Pin the receipt to an existing, completed collection turn. Store it
            // in the same transaction as the assets, never in model history.
            let (revision, personal, count): (String, bool, i64)=db.query_row(
                "SELECT revision,scope='',(SELECT count(*) FROM assistant_skill_assets WHERE id=s.id)
                 FROM assistant_skills s WHERE s.id=? AND s.enabled=1",
                [id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))
            ).map_err(storage)?;
            let receipt =
                serde_json::json!({"id":id,"revision":revision,"personal":personal,"count":count})
                    .to_string();
            let updated=db.execute(
                "UPDATE turns SET receipts=json_set(receipts,'$.library_receipt',?4)
                 WHERE request_id=?2 AND state='complete'
                  AND session_id IN (SELECT id FROM sessions WHERE case_id=?3)
                  AND EXISTS(SELECT 1 FROM assistant_attempts a JOIN assistant_skills s ON s.owner=a.owner
                    WHERE a.request_id=turns.request_id AND a.session_id=turns.session_id AND s.id=?1)
                  AND EXISTS(SELECT 1 FROM turn_agent_steps a,json_each(a.steps) step
                    WHERE a.seq=turns.seq AND json_extract(step.value,'$.resource.action')='collect'
                    AND json_extract(step.value,'$.resource.inventory')=0)",
                params![id,request,self.case,receipt]
            ).map_err(storage)?;
            if updated != 1 {
                return Err(changed());
            }
        }
        Ok(())
    }
}
fn changed() -> hm_runtime::platform::DriverError {
    err("agent_skill_changed")
}
impl ModelChat {
    pub(super) fn save_collection(
        &self,
        owner: &str,
        case: &str,
        personal: bool,
        docs: Vec<Document>,
        request: Option<String>,
    ) -> DriverResult<ResultView> {
        let bundle = Bundle {
            id: key(),
            docs,
            request,
            case: case.into(),
            added: Cell::new(0),
            existing: Cell::default(),
        };
        let draft=Draft{
            name:"按模板创建文件".into(),
            description:"从资料库检索底本，按核对过的版本新建案件材料。".into(),
            manual_only:false,
            instructions:"根据用途和文书类型查询资料库。遇到多个版本先请用户选择。核对目标案件和文件名后创建副本，原件保持不变。旧案信息不能作为新案事实。".into(),
            inputs:"用途、目标案件、文件名".into(),outcome:"校验生成的原始副本，内容改写单独审阅。".into(),
            dependencies:vec!["resource.create".into()],
        };
        let rows = self.history()?.save_bundle(
            owner,
            case,
            Action::Save {
                base: None,
                personal,
                enabled: true,
                draft: Box::new(draft),
                source: None,
            },
            Some(&bundle),
        )?;
        let id = bundle.existing.take().unwrap_or(bundle.id);
        let entry = rows
            .into_iter()
            .find(|r| r.base.id == id)
            .ok_or_else(changed)?;
        Ok(ResultView::Saved {
            base: entry.base,
            count: entry.resources.unwrap_or_default(),
            personal,
            added: bundle.added.get(),
        })
    }
    // Filter only by an explicit title. The result is a local search, never
    // permission to choose a version, write a file, or share a filename.
    pub(in crate::model_chat) fn resource_filter(
        &self,
        owner: &str,
        case: &str,
        base: &Base,
        question: &str,
    ) -> DriverResult<String> {
        let ResultView::Library { rows } = self.browse(owner, case, base, None)? else {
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
        let valid=tx.query_row("SELECT EXISTS(SELECT 1 FROM assistant_skills WHERE id=? AND revision=? AND owner=? AND scope IN ('',?) AND enabled=1)",params![base.id,base.revision,owner,case],|r|r.get::<_,bool>(0)).map_err(storage)?;
        if !valid {
            return Err(changed());
        }
        if let Some((k, enabled)) = toggle {
            if tx
                .execute(
                    "UPDATE assistant_skill_assets SET enabled=? WHERE id=? AND resource_id=?",
                    params![enabled, base.id, k],
                )
                .map_err(storage)?
                != 1
            {
                return Err(changed());
            }
        }
        let rows = tx
            .prepare(
                "SELECT resource_id,name,origin,category,enabled FROM assistant_skill_assets
             WHERE id=? ORDER BY enabled DESC,name,resource_id",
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
        Ok(ResultView::Library { rows })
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
        let Selection { base, key } = selection;
        let id = documents::material_id(
            case,
            request,
            &format!("asset/{}/{}/{}/{}", base.id, base.revision, key, name),
        )?;
        let workspace = workspace.lock()?;
        let mut db = self.history()?.open()?;
        let tx = db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(storage)?;
        let (original,digest,bytes)=tx.query_row("SELECT a.name,a.digest,a.content FROM assistant_skills s JOIN assistant_skill_assets a ON s.id=a.id
          WHERE s.owner=? AND s.scope IN ('',?) AND s.enabled=1 AND s.id=? AND s.revision=? AND a.resource_id=? AND a.enabled=1",
          params![owner,case,base.id,base.revision,key],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,Vec<u8>>(2)?))).optional().map_err(storage)?.ok_or_else(changed)?;
        if digest != hash(&bytes) {
            return Err(expired());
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
        Ok(id)
    }
}
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    pub base: Base,
    pub key: String,
}
