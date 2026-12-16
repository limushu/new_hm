use super::*;

pub(in crate::model_chat) fn initialize(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS assistant_connectors(
        owner TEXT NOT NULL,id TEXT NOT NULL,version TEXT NOT NULL,manifest TEXT NOT NULL,
        catalog TEXT,enabled INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(owner,id));
        CREATE TABLE IF NOT EXISTS connector_permits(
        owner TEXT NOT NULL,id TEXT NOT NULL,scope TEXT NOT NULL,permit TEXT NOT NULL,grant_data TEXT NOT NULL,
        PRIMARY KEY(owner,id,scope),FOREIGN KEY(owner,id) REFERENCES assistant_connectors(owner,id) ON DELETE CASCADE);
        CREATE TABLE IF NOT EXISTS connector_attempts(
        token TEXT PRIMARY KEY,owner TEXT NOT NULL,scope TEXT NOT NULL,id TEXT NOT NULL,service TEXT NOT NULL,
        label TEXT NOT NULL,at INTEGER NOT NULL,digest TEXT NOT NULL,state TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS connector_runs_by_scope ON connector_attempts(owner,scope,at);")
}
fn encode(value: &impl Serialize) -> DriverResult<String> {
    serde_json::to_string(value).map_err(storage)
}
fn parse<T: serde::de::DeserializeOwned>(raw: String) -> DriverResult<T> {
    serde_json::from_str(&raw).map_err(storage)
}

pub(super) fn installed(
    db: &Connection,
    owner: &str,
    scope: &str,
    only: Option<&str>,
) -> DriverResult<Vec<Extension>> {
    let mut q=db.prepare("SELECT c.id,c.version,c.manifest,c.enabled,c.catalog,p.permit,p.grant_data,
        (SELECT count(*) FROM connector_permits a WHERE a.owner=c.owner AND a.id=c.id)
        FROM assistant_connectors c LEFT JOIN connector_permits p ON c.owner=p.owner AND c.id=p.id AND p.scope=?1
        WHERE c.owner=?2 AND (?3 IS NULL OR c.id=?3) ORDER BY c.id").map_err(storage)?;
    let mut cursor = q.query(params![scope, owner, only]).map_err(storage)?;
    let mut items = vec![];
    while let Some(r) = cursor.next().map_err(storage)? {
        items.push(Extension {
            base: Base {
                id: r.get(0).map_err(storage)?,
                version: r.get(1).map_err(storage)?,
            },
            manifest: parse(r.get(2).map_err(storage)?)?,
            enabled: r.get(3).map_err(storage)?,
            catalog: r
                .get::<_, Option<String>>(4)
                .map_err(storage)?
                .map(parse)
                .transpose()?,
            permit: r.get(5).map_err(storage)?,
            grant: r
                .get::<_, Option<String>>(6)
                .map_err(storage)?
                .map(parse)
                .transpose()?,
            grants: r.get(7).map_err(storage)?,
        })
    }
    Ok(items)
}
fn current(db: &Connection, owner: &str, scope: &str, base: &Base) -> DriverResult<Extension> {
    installed(db, owner, scope, Some(&base.id))?
        .into_iter()
        .find(|s| s.base == *base)
        .ok_or_else(changed)
}
fn check_indices(ids: &[usize], n: usize) -> bool {
    ids.iter().all(|&i| i < n) && ids.windows(2).all(|v| v[0] < v[1])
}
impl Grant {
    fn check(&self, c: &Catalog) -> DriverResult<()> {
        if !(check_indices(&self.resource, c.resources.len())
            && check_indices(&self.tool, c.tools.len()))
            || (self.resource.is_empty() && self.tool.is_empty())
        {
            return Err(denied());
        }
        Ok(())
    }
}
impl Extension {
    pub(super) fn allowed(&self, binding: &Binding) -> DriverResult<(&Catalog, &Grant)> {
        if !self.enabled
            || binding.base != self.base
            || self.permit.as_ref() != Some(&binding.permit)
        {
            return Err(denied());
        }
        let c = self.catalog.as_ref().ok_or_else(denied)?;
        let g = self.grant.as_ref().ok_or_else(denied)?;
        g.check(c)?;
        Ok((c, g))
    }
    fn label(&self, request: &Request) -> DriverResult<String> {
        let (catalog, grant) = self.allowed(&request.binding)?;
        match &request.op {
            Operation::Read { uri } => {
                let it = grant
                    .resource
                    .iter()
                    .map(|&k| &catalog.resources[k])
                    .find(|r| r.uri == *uri)
                    .ok_or_else(denied)?;
                Ok(format!("读取 · {}", it.name))
            }
            Operation::Call { name, arguments } => {
                let it = grant
                    .tool
                    .iter()
                    .map(|&k| &catalog.tools[k])
                    .find(|t| t.name == *name)
                    .ok_or_else(denied)?;
                validate_args(arguments, &it.schema)?;
                Ok(format!("调用 · {name}"))
            }
        }
    }
}
fn validate_args(v: &Value, schema: &Value) -> DriverResult<()> {
    let raw = encode(v)?;
    if raw.len() > 16 * 1024 {
        return Err(large());
    }
    privacy::check(&raw)?;
    let bad = || err("agent_connector_arguments");
    let obj = v.as_object().ok_or_else(bad)?;
    if let Some(required) = schema["required"].as_array() {
        for name in required {
            if !obj.contains_key(name.as_str().ok_or_else(bad)?) {
                return Err(bad());
            }
        }
    }
    for (name, value) in obj {
        if !checked(name, 160) {
            return Err(bad());
        }
        let spec = &schema["properties"][name];
        if spec.is_null() && schema["additionalProperties"] == false {
            return Err(bad());
        }
        if let Some(allowed) = spec["enum"].as_array() {
            if !allowed.contains(value) {
                return Err(bad());
            }
        }
        let ok = match spec["type"].as_str() {
            Some("integer") => value.is_i64() || value.is_u64(),
            Some("number") => value.is_number(),
            Some("string") => value.is_string(),
            Some("array") => value.is_array(),
            Some("object") => value.is_object(),
            Some("boolean") => value.is_boolean(),
            Some("null") => value.is_null(),
            _ => true,
        };
        if !ok {
            return Err(bad());
        }
    }
    Ok(())
}

fn candidates(text: &str, items: &[Extension]) -> DriverResult<Vec<Candidate>> {
    if text.len() > 128 * 1024 {
        return Err(large());
    }
    let list: Vec<Manifest> = if text.trim_start().starts_with('[') {
        serde_json::from_str(text).map_err(|_| invalid())?
    } else {
        vec![serde_json::from_str(text).map_err(|_| invalid())?]
    };
    if list.is_empty() || list.len() > 48 {
        return Err(large());
    }
    let mut seen = HashSet::new();
    list.into_iter()
        .map(|manifest| {
            manifest.validate()?;
            if !seen.insert(manifest.id.clone()) {
                return Err(invalid());
            }
            let old = items.iter().find(|v| v.base.id == manifest.id);
            let available = old.is_none_or(|v| manifest.version > v.manifest.version);
            Ok(Candidate {
                digest: hash(&manifest)?,
                previous: old.map(|v| v.base.clone()),
                old_version: old.map(|v| v.manifest.version),
                old_endpoint: old.map(|v| v.manifest.endpoint.clone()),
                manifest,
                available,
            })
        })
        .collect()
}
fn install(
    db: &Connection,
    owner: &str,
    manifest: &Manifest,
    digest: &str,
    previous: Option<Base>,
) -> DriverResult<()> {
    manifest.validate()?;
    if hash(manifest)? != digest {
        return Err(changed());
    }
    let list = installed(db, owner, "", None)?;
    let old = list.iter().find(|v| v.base.id == manifest.id);
    if old.map(|v| &v.base) != previous.as_ref()
        || old.is_some_and(|v| v.manifest.version >= manifest.version)
    {
        return Err(changed());
    }
    if old.is_none() && list.len() >= 24 {
        return Err(large());
    }
    db.execute(
        "DELETE FROM connector_permits WHERE owner=? AND id=?",
        params![owner, manifest.id],
    )
    .map_err(storage)?;
    db.execute("INSERT INTO assistant_connectors(owner,id,version,manifest) VALUES(?,?,?,?)
        ON CONFLICT(owner,id) DO UPDATE SET version=excluded.version,manifest=excluded.manifest,catalog=NULL,enabled=0",
        params![owner,manifest.id,uuid(),encode(manifest)?]).map_err(storage)?;
    Ok(())
}
fn recent(db: &Connection, owner: &str, scope: &str) -> DriverResult<Vec<Entry>> {
    let mut stmt=db.prepare("SELECT label,service,at,state FROM connector_attempts WHERE owner=? AND scope=? ORDER BY at DESC,rowid DESC LIMIT 20").map_err(storage)?;
    let rows = stmt
        .query_map(params![owner, scope], |r| {
            Ok(Entry {
                name: r.get(0)?,
                service: r.get(1)?,
                at: r.get(2)?,
                state: r.get(3)?,
            })
        })
        .map_err(storage)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(storage)
}
impl HistoryStore {
    pub(super) fn resolve_connector(
        &self,
        owner: &str,
        scope: &str,
        request: &Request,
    ) -> DriverResult<Extension> {
        let service = current(&self.open()?, owner, scope, &request.binding.base)?;
        service.label(request)?;
        Ok(service)
    }
    pub(super) fn review_connector(
        &self,
        owner: &str,
        scope: &str,
        request: Request,
    ) -> DriverResult<Review> {
        if Uuid::parse_str(&request.token).is_err() {
            return Err(invalid());
        }
        let db = self.open()?;
        if db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM connector_attempts WHERE token=?)",
                [&request.token],
                |r| r.get::<_, bool>(0),
            )
            .map_err(storage)?
        {
            return Err(err("agent_connector_repeated"));
        }
        let service = current(&db, owner, scope, &request.binding.base)?;
        let title = service.label(&request)?;
        let endpoint = service.manifest.endpoint;
        let digest = hash(&(&request, &endpoint, &title))?;
        Ok(Review {
            request,
            digest,
            endpoint,
            title,
        })
    }
    pub(super) fn run_connector(
        &self,
        driver: &dyn Driver,
        owner: &str,
        scope: &str,
        review: &Review,
        identity: &dyn Fn() -> DriverResult<()>,
    ) -> DriverResult<String> {
        let request = &review.request;
        let service = self.resolve_connector(owner, scope, request)?;
        if Uuid::parse_str(&request.token).is_err()
            || review.title != service.label(request)?
            || review.endpoint != service.manifest.endpoint
            || hash(&(request, &review.endpoint, &review.title))? != review.digest
        {
            return Err(changed());
        }
        let catalog = service.catalog.as_ref().ok_or_else(denied)?;
        let verify = || {
            identity()?;
            self.resolve_connector(owner, scope, request).map(|_| ())
        };
        verify()?;
        let db = self.open()?;
        let created = db
            .execute(
                "INSERT INTO connector_attempts(token,owner,scope,id,service,label,at,digest,state)
            VALUES(?,?,?,?,?,?,?,?,'unknown') ON CONFLICT(token) DO NOTHING",
                params![
                    request.token,
                    owner,
                    scope,
                    service.base.id,
                    service.manifest.name,
                    review.title,
                    chrono::Utc::now().timestamp_millis(),
                    review.digest
                ],
            )
            .map_err(storage)?;
        if created != 1 {
            return Err(err("agent_connector_repeated"));
        }
        // A rejected handshake is distinct from an uncertain response after dispatch.
        let dispatched = std::cell::Cell::new(false);
        let value = driver.invoke(&service.manifest, catalog, &request.op, &|| {
            verify()?;
            dispatched.set(true);
            Ok(())
        });
        let state = match &value {
            _ if !dispatched.get() => "blocked",
            Ok(_) => "complete",
            Err(e) if e.code == "agent_connector_remote" => "error",
            _ => "unknown",
        };
        db.execute(
            "UPDATE connector_attempts SET state=? WHERE token=?",
            params![state, request.token],
        )
        .map_err(storage)?;
        verify()?;
        let text = value?;
        if !dispatched.get() {
            return Err(denied());
        }
        if text.len() > 1024 * 1024 {
            return Err(large());
        }
        Ok(privacy::display(text))
    }
}

impl ModelChat {
    pub fn connectors(
        &self,
        owner: &str,
        scope: &str,
        action: Action,
        identity: &dyn Fn() -> DriverResult<()>,
    ) -> DriverResult<Panel> {
        let Some(driver) = &self.connectors else {
            return if matches!(action, Action::List) {
                Ok(Panel::default())
            } else {
                Err(err("agent_connector_unavailable"))
            };
        };
        identity()?;
        let store = self.history()?;
        let mut conn = store.open()?;
        let mut panel = Panel {
            supported: true,
            ..Default::default()
        };
        // No write transaction is held while waiting on the network.
        let discovered = if let Action::Connect { base } = &action {
            let found = current(&conn, owner, scope, base)?;
            let catalog = driver.discover(&found.manifest)?;
            catalog.check()?;
            identity()?;
            Some(catalog)
        } else {
            None
        };
        match action {
            Action::List => {}
            Action::Discover { bundle } => {
                panel.candidates = candidates(&bundle, &installed(&conn, owner, scope, None)?)?
            }
            Action::Preview { binding, op } => {
                panel.review = Some(store.review_connector(
                    owner,
                    scope,
                    Request {
                        binding,
                        op,
                        token: uuid(),
                    },
                )?)
            }
            Action::Review { request } => {
                panel.review = Some(store.review_connector(owner, scope, request)?)
            }
            Action::Execute { review } => {
                panel.result =
                    Some(store.run_connector(driver.as_ref(), owner, scope, &review, identity)?)
            }
            write => {
                let db = conn
                    .transaction_with_behavior(TransactionBehavior::Immediate)
                    .map_err(storage)?;
                match write{
                    Action::Install{manifest,digest,previous}=>install(&db,owner,&manifest,&digest,previous)?,
                    Action::Connect{base}=>{
                        let stored=current(&db,owner,scope,&base)?;
                        let catalog=discovered.ok_or_else(protocol)?;
                        if stored.catalog.as_ref()!=Some(&catalog)||!stored.enabled{
                            db.execute("DELETE FROM connector_permits WHERE owner=? AND id=?",params![owner,base.id]).map_err(storage)?;
                            db.execute("UPDATE assistant_connectors SET version=?,enabled=1,catalog=? WHERE owner=? AND id=?",
                                params![uuid(),encode(&catalog)?,owner,base.id]).map_err(storage)?;
                        }
                    }
                    Action::Disable{base}=>{
                        current(&db,owner,scope,&base)?;
                        db.execute("DELETE FROM connector_permits WHERE owner=? AND id=?",params![owner,base.id]).map_err(storage)?;
                        db.execute("UPDATE assistant_connectors SET version=?,enabled=0,catalog=NULL WHERE owner=? AND id=?",
                            params![uuid(),owner,base.id]).map_err(storage)?;
                    }
                    Action::Remove{base}=>{
                        current(&db,owner,scope,&base)?;
                        db.execute("DELETE FROM connector_permits WHERE owner=? AND id=?",params![owner,base.id]).map_err(storage)?;
                        db.execute("DELETE FROM assistant_connectors WHERE owner=? AND id=?",params![owner,base.id]).map_err(storage)?;
                    }
                    Action::Permit{base,grant,previous}=>{
                        let item=current(&db,owner,scope,&base)?;
                        if !item.enabled || item.permit!=previous {return Err(changed())}
                        grant.check(item.catalog.as_ref().ok_or_else(changed)?)?;
                        db.execute("INSERT INTO connector_permits(owner,id,scope,permit,grant_data) VALUES(?,?,?,?,?)
                            ON CONFLICT(owner,id,scope) DO UPDATE SET permit=excluded.permit,grant_data=excluded.grant_data",
                            params![owner,base.id,scope,uuid(),encode(&grant)?]).map_err(storage)?;
                    }
                    Action::Revoke{binding}=>{
                        if db.execute("DELETE FROM connector_permits WHERE owner=? AND id=? AND scope=? AND permit=?",
                            params![owner,binding.base.id,scope,binding.permit]).map_err(storage)?!=1{return Err(changed())}
                    }
                    _=>return Err(invalid()),
                }
                db.commit().map_err(storage)?;
            }
        }
        panel.installed = installed(&conn, owner, scope, None)?;
        panel.recent = recent(&conn, owner, scope)?;
        identity()?;
        Ok(panel)
    }
}
