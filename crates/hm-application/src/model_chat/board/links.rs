//! One device and one approved job per grant. There is deliberately no
//! remote enumeration of sessions, messages, material, or model connections.
use super::*;
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};

const INVITE: Duration = Duration::from_secs(120);
const LEASE: Duration = Duration::from_secs(3600);
fn denied() -> DriverError {
    err("agent_companion_denied")
}
fn limited() -> DriverError {
    err("agent_companion_limit")
}
fn fingerprint(secret: &str) -> [u8; 32] {
    Sha256::digest(secret.as_bytes()).into()
}
fn fresh() -> String {
    Uuid::new_v4().simple().to_string()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Address {
    case_id: String,
    session: String,
    provider: String,
    connection: String,
    run: String,
}
impl Address {
    pub fn case(&self) -> &str {
        &self.case_id
    }
    fn bind(self, owner: &str) -> Work {
        Work {
            owner: owner.into(),
            parent: self.session,
            id: self.run,
            scope: Scope {
                case_id: self.case_id,
                provider: self.provider,
                connection: self.connection,
            },
        }
    }
}
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Host {
    List,
    Open,
    Invite {
        version: String,
    },
    Approve {
        id: String,
        challenge: String,
        control: bool,
    },
    Revoke {
        id: String,
    },
    RevokeAll,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Panel {
    pub devices: Vec<Device>,
    pub total: usize,
    pub code: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    id: String,
    name: Option<String>,
    challenge: Option<String>,
    control: bool,
    state: &'static str,
    online: bool,
    seconds: u64,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Pair {
        code: String,
        name: String,
    },
    Watch {
        token: String,
        after: Option<String>,
    },
    Pause {
        token: String,
        revision: String,
    },
    Stop {
        token: String,
        revision: String,
        index: usize,
    },
    StopAll {
        token: String,
        revision: String,
    },
    Leave {
        token: String,
    },
}
impl Request {
    pub fn watching(&self) -> bool {
        matches!(self, Self::Watch { after: Some(_), .. })
    }
}
#[derive(Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Reply {
    Paired { token: String, challenge: String },
    Pending,
    Progress { snapshot: Snapshot },
    Unchanged,
    Left,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    revision: String,
    phases: Vec<Phase>,
    paused: bool,
    open: bool,
    control: bool,
}
impl Snapshot {
    fn project(run: &Run, control: bool) -> DriverResult<Self> {
        let phases = run.items.iter().map(|v| v.phase).collect::<Vec<_>>();
        // Include receipt-only changes as well as local changes to assignment.
        let version =
            serde_json::to_vec(&(&run.base, &phases, run.paused, control)).map_err(storage)?;
        Ok(Self {
            revision: format!("{:x}", Sha256::digest(version)),
            phases,
            open: run.is_open(),
            paused: run.paused,
            control,
        })
    }
}

#[derive(Default)]
pub(in crate::model_chat) struct Grants {
    entries: HashMap<String, Grant>,
    misses: Vec<Instant>,
}
enum Stage {
    Issued,
    Verifying(String),
    Connected { control: bool },
}
struct Grant {
    work: Work,
    secret: [u8; 32],
    label: Option<String>,
    stage: Stage,
    until: Instant,
    seen: Instant,
}
impl Grant {
    fn matches(&self, work: &Work) -> bool {
        self.work.id == work.id
            && self.work.owner == work.owner
            && self.work.parent == work.parent
            && self.work.scope.provider == work.scope.provider
            && self.work.scope.case_id == work.scope.case_id
            && self.work.scope.connection == work.scope.connection
    }
    fn device(&self, id: &str, t: Instant) -> Device {
        let (state, challenge, control) = match &self.stage {
            Stage::Issued => ("invited", None, false),
            Stage::Verifying(v) => ("waiting", Some(v.clone()), false),
            Stage::Connected { control } => ("paired", None, *control),
        };
        Device {
            id: id.into(),
            name: self.label.clone(),
            state,
            challenge,
            control,
            seconds: self.until.saturating_duration_since(t).as_secs(),
            online: state == "paired"
                && t.saturating_duration_since(self.seen) < Duration::from_secs(20),
        }
    }
}
impl Grants {
    fn expire(&mut self, t: Instant) {
        self.entries.retain(|_, v| v.until > t);
        self.misses
            .retain(|at| t.saturating_duration_since(*at) < Duration::from_secs(60));
    }
    fn pair(
        &mut self,
        code: &str,
        name: &str,
        t: Instant,
        check: &dyn Fn(&str, &str) -> DriverResult<()>,
    ) -> DriverResult<Reply> {
        if self.misses.len() >= 15 {
            return Err(limited());
        }
        let code = code.trim().replace('-', "").to_ascii_lowercase();
        let name = name.trim();
        if code.len() != 12
            || name.is_empty()
            || name.chars().count() > 32
            || !crate::model_chat::sources::safe_text(name)
            || privacy::masked(name).is_some()
        {
            self.misses.push(t);
            return Err(denied());
        }
        let proof = fingerprint(&code);
        let Some(g) = self
            .entries
            .values_mut()
            .find(|g| matches!(g.stage, Stage::Issued) && g.secret == proof)
        else {
            self.misses.push(t);
            return Err(denied());
        };
        check(&g.work.owner, &g.work.scope.case_id)?;
        let challenge = format!("{:06}", Uuid::new_v4().as_u128() % 1_000_000);
        let token = fresh();
        g.stage = Stage::Verifying(challenge.clone());
        g.label = Some(name.into());
        g.secret = fingerprint(&token);
        g.until = t + INVITE;
        g.seen = t;
        Ok(Reply::Paired { token, challenge })
    }
}

impl Work {
    fn project(
        &self,
        chat: &ModelChat,
        control: bool,
        edit: Option<(&str, Change)>,
    ) -> DriverResult<(String, Snapshot)> {
        let mut conn = chat.history()?.open()?;
        let live = chat.board.lock().map_err(storage)?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        store::verify(&tx, &self.owner, &self.scope, &self.parent)?;
        let mut run = self.get(&tx)?;
        self.refresh(&tx, &live, &mut run)?;
        let mut stops = vec![];
        if let Some((expected, change)) = edit {
            if !control {
                return Err(denied());
            }
            let current = Snapshot::project(&run, control)?;
            if !current.open || current.revision != expected {
                return Err(stale());
            }
            if !matches!(
                change,
                Change::Pause | Change::StopAll | Change::Stop { .. }
            ) {
                return Err(denied());
            }
            stops = run.change(change)?;
            self.save(&tx, &run)?;
        }
        let snapshot = Snapshot::project(&run, control)?;
        tx.commit().map_err(storage)?;
        chat.stop_requests(live, stops)?;
        Ok((run.base.version, snapshot))
    }
}

impl ModelChat {
    pub fn companions_active(&self) -> DriverResult<bool> {
        let mut grants = self.companions.lock().map_err(storage)?;
        grants.expire(Instant::now());
        Ok(!grants.entries.is_empty())
    }
    pub fn companion_host(
        &self,
        owner: &str,
        address: Address,
        action: Host,
    ) -> DriverResult<Panel> {
        if owner.is_empty() {
            return Err(denied());
        }
        let work = address.bind(owner);
        let mut grants = self.companions.lock().map_err(storage)?;
        let t = Instant::now();
        grants.expire(t);
        let mut code = None;
        match action {
            Host::List | Host::Open => (),
            Host::Invite { version } => {
                let (current, view) = work.project(self, false, None)?;
                if version != current || !view.open {
                    return Err(stale());
                }
                grants
                    .entries
                    .retain(|_, g| !g.matches(&work) || !matches!(g.stage, Stage::Issued));
                if grants.entries.len() >= 12 {
                    return Err(limited());
                }
                let value = fresh()[..12].to_string();
                grants.entries.insert(
                    key(),
                    Grant {
                        work: work.clone(),
                        secret: fingerprint(&value),
                        label: None,
                        stage: Stage::Issued,
                        until: t + INVITE,
                        seen: t,
                    },
                );
                code = Some(format!("{}-{}-{}", &value[..4], &value[4..8], &value[8..]));
            }
            Host::Approve {
                id,
                challenge,
                control,
            } => {
                let g = grants
                    .entries
                    .get_mut(&id)
                    .filter(|g| g.matches(&work))
                    .ok_or_else(denied)?;
                if !matches!(&g.stage,Stage::Verifying(value) if value==&challenge) {
                    return Err(denied());
                }
                let (_, view) = work.project(self, false, None)?;
                if !view.open {
                    return Err(stale());
                }
                g.stage = Stage::Connected { control };
                g.until = t + LEASE;
            }
            Host::Revoke { id } => {
                if !grants.entries.get(&id).is_some_and(|g| g.matches(&work)) {
                    return Err(denied());
                }
                grants.entries.remove(&id);
            }
            Host::RevokeAll => grants.entries.retain(|_, g| g.work.owner != owner),
        }
        let mut devices = grants
            .entries
            .iter()
            .filter(|(_, g)| g.matches(&work))
            .map(|(id, g)| g.device(id, t))
            .collect::<Vec<_>>();
        devices.sort_by(|a, b| a.id.cmp(&b.id));
        Ok(Panel {
            devices,
            code,
            total: grants
                .entries
                .values()
                .filter(|g| g.work.owner == owner)
                .count(),
        })
    }

    /// Authenticate and authorize at the same boundary as the mutation. No
    /// token lookup can race a successful revocation and then act on the job.
    pub fn companion_request(
        &self,
        request: &Request,
        check: impl Fn(&str, &str) -> DriverResult<()>,
    ) -> DriverResult<Reply> {
        let mut grants = self.companions.lock().map_err(storage)?;
        let t = Instant::now();
        grants.expire(t);
        let (token, edit) = match request {
            Request::Pair { code, name } => return grants.pair(code, name, t, &check),
            Request::Pause { token, revision } => (token, Some((revision.as_str(), Change::Pause))),
            Request::Stop {
                token,
                revision,
                index,
            } => (
                token,
                Some((revision.as_str(), Change::Stop { index: *index })),
            ),
            Request::StopAll { token, revision } => {
                (token, Some((revision.as_str(), Change::StopAll)))
            }
            Request::Leave { token } | Request::Watch { token, .. } => (token, None),
        };
        if token.len() != 32 {
            return Err(denied());
        }
        let proof = fingerprint(token);
        let id = grants
            .entries
            .iter()
            .find(|(_, g)| g.secret == proof && !matches!(g.stage, Stage::Issued))
            .map(|(id, _)| id.clone())
            .ok_or_else(denied)?;
        if matches!(request, Request::Leave { .. }) {
            grants.entries.remove(&id);
            return Ok(Reply::Left);
        }
        let g = grants.entries.get_mut(&id).ok_or_else(denied)?;
        if check(&g.work.owner, &g.work.scope.case_id).is_err() {
            grants.entries.remove(&id);
            return Err(denied());
        }
        g.seen = t;
        let Stage::Connected { control } = g.stage else {
            return if edit.is_some() {
                Err(denied())
            } else {
                Ok(Reply::Pending)
            };
        };
        let (_, snapshot) = g.work.project(self, control, edit)?;
        if check(&g.work.owner, &g.work.scope.case_id).is_err() {
            grants.entries.remove(&id);
            return Err(denied());
        }
        if matches!(request,Request::Watch{after:Some(cursor),..} if cursor==&snapshot.revision) {
            return Ok(Reply::Unchanged);
        }
        Ok(Reply::Progress { snapshot })
    }
}
