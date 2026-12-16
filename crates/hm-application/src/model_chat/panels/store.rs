use super::*;
pub(in crate::model_chat) fn initialize(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS assistant_panels(
        owner TEXT NOT NULL,case_id TEXT NOT NULL,id TEXT NOT NULL,revision TEXT NOT NULL,
        mode INTEGER NOT NULL CHECK(mode IN(0,1,2)),digest TEXT NOT NULL,package BLOB NOT NULL,
        PRIMARY KEY(owner,case_id,id))",
    )
}
impl Context<'_> {
    fn find(&self, db: &Connection, id: &str) -> DriverResult<Option<Installed>> {
        let row:Option<(String,i64,String,Vec<u8>)>=db.query_row(
            "SELECT revision,mode,digest,package FROM assistant_panels WHERE owner=? AND case_id=? AND id=?",
            params![self.owner,self.case,id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional().map_err(storage)?;
        let Some((revision, mode, digest, bytes)) = row else {
            return Ok(None);
        };
        let Package { info, code } = Package::parse(&bytes)?;
        if info.id != id || info.digest != digest {
            return Err(stale());
        }
        let key = Key {
            id: id.into(),
            revision,
        };
        let mode = match mode {
            0 => Mode::Disabled,
            1 => Mode::Manual,
            2 => Mode::Assistant,
            _ => return Err(stale()),
        };
        Ok(Some(Installed {
            code,
            entry: Entry { key, mode, info },
        }))
    }
    pub(super) fn load(&self, key: &Key) -> DriverResult<Installed> {
        self.find(&self.history.open()?, &key.id)?
            .filter(|p| p.entry.key == *key)
            .ok_or_else(stale)
    }
    pub(super) fn list(&self, shared: bool) -> DriverResult<Vec<Entry>> {
        let mut db = self.history.open()?;
        let tx = db.transaction().map_err(storage)?;
        let ids=tx.prepare("SELECT id FROM assistant_panels WHERE owner=? AND case_id=? AND mode>=? ORDER BY id LIMIT ?")
          .map_err(storage)?.query_map(params![self.owner,self.case,if shared{2}else{0},(CAP+1)as i64],|r|r.get::<_,String>(0)).map_err(storage)?
          .collect::<rusqlite::Result<Vec<_>>>().map_err(storage)?;
        if ids.len() > CAP {
            return Err(err("panel_count"));
        }
        ids.iter()
            .map(|id| Ok(self.find(&tx, id)?.ok_or_else(stale)?.entry))
            .collect()
    }
    pub(super) fn previous(&self, info: &Info) -> DriverResult<Option<Entry>> {
        let old = self.find(&self.history.open()?, &info.id)?.map(|i| i.entry);
        if old.as_ref().is_some_and(|e| e.info.version >= info.version) {
            return Err(err("panel_version"));
        }
        Ok(old)
    }
    pub(super) fn install(
        &self,
        bytes: &[u8],
        previous: Option<Key>,
        guard: &impl Fn() -> DriverResult<()>,
    ) -> DriverResult<()> {
        let Package { info, code } = Package::parse(bytes)?;
        self.driver.validate(&code)?;
        let mut db = self.history.open()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        let old = self.find(&tx, &info.id)?;
        if previous.as_ref() != old.as_ref().map(|p| &p.entry.key)
            || old
                .as_ref()
                .is_some_and(|p| p.entry.info.version >= info.version)
        {
            return Err(stale());
        }
        if old.is_none() {
            let count: i64 = tx
                .query_row(
                    "SELECT count(*) FROM assistant_panels WHERE owner=? AND case_id=?",
                    params![self.owner, self.case],
                    |r| r.get(0),
                )
                .map_err(storage)?;
            if count >= CAP as i64 {
                return Err(err("panel_count"));
            }
        }
        tx.execute(
            "INSERT INTO assistant_panels(owner,case_id,id,revision,mode,digest,package)
            VALUES(?,?,?,?,0,?,?) ON CONFLICT(owner,case_id,id) DO UPDATE SET
            revision=excluded.revision,mode=0,digest=excluded.digest,package=excluded.package",
            params![self.owner, self.case, info.id, uid(), info.digest, bytes],
        )
        .map_err(storage)?;
        guard()?;
        tx.commit().map_err(storage)
    }
    pub(super) fn update(
        &self,
        key: &Key,
        mode: Option<Mode>,
        guard: &impl Fn() -> DriverResult<()>,
    ) -> DriverResult<()> {
        let mut db = self.history.open()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        let count=if let Some(mode)=mode{
            let current=self.find(&tx,&key.id)?.filter(|p|p.entry.key==*key).ok_or_else(stale)?;
            if mode!=Mode::Disabled{self.driver.validate(&current.code)?;}
            tx.execute("UPDATE assistant_panels SET mode=?,revision=? WHERE owner=? AND case_id=? AND id=? AND revision=?",
                params![mode.code(),uid(),self.owner,self.case,key.id,key.revision])
        }else{
            tx.execute("DELETE FROM assistant_panels WHERE owner=? AND case_id=? AND id=? AND revision=?",
                params![self.owner,self.case,key.id,key.revision])
        }.map_err(storage)?;
        if count != 1 {
            return Err(stale());
        }
        guard()?;
        tx.commit().map_err(storage)
    }
}
