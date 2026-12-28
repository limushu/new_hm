//! Local, per-destination defaults for interactive jobs. Rules apply to the
//! principal model only. They cannot grant a read, write or delivery.
use crate::model_chat::{
    agent, err,
    history::{storage, HistoryStore},
    Capabilities, ModelChat, Scope,
};
use hm_runtime::platform::DriverResult;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

pub(in crate::model_chat) fn initialize(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS assistant_preferences(
      owner TEXT NOT NULL,provider TEXT NOT NULL,connection TEXT NOT NULL,model TEXT NOT NULL,
      area TEXT NOT NULL,revision TEXT NOT NULL,settings TEXT NOT NULL,
      PRIMARY KEY(owner,provider,connection,model,area));",
    )
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    #[default]
    General,
    Evidence,
    Review,
    Challenge,
    Research,
}
impl Role {
    fn instructions(self) -> (&'static str, &'static str) {
        match self{
            Self::General=>("通用协作","围绕当前目标办理。区分已核实材料、用户陈述和推测，无法核对的事项明确说明。"),
            Self::Evidence=>("证据核查","逐项对照事实主张、相反证据和待补材料。原文引用注明文件和页码或段落，不得编造出处。对金额逐笔区分收付、另案归属、抵扣和争议范围，保留否定词、主体、日期和最新更正。缺少凭证时不要推定已经付款。"),
            Self::Review=>("文书审校","逐处给出原文位置、问题、依据和建议改文。复核主体、金额、请求、时间线、编号、附件和文末落款。模板只提供结构，不沿用旧案事实。标出尚待确认的内容。"),
            Self::Challenge=>("反方复核","先准确复述主张，再逐项找相反材料、证明缺口和可供核实的替代解释。分开记录已有证据和可能的抗辩，避免把推测写成事实。"),
            Self::Research=>("研究复核","按争点区分原始来源、二手观点和待验证线索。注明检索日期、效力时点及适用范围的不确定性。没有查到原文时不要虚构条号、案号、链接或结论。"),
        }
    }
}
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub struct Settings {
    pub role: Option<Role>,
    pub rule: String,
    pub steps: Option<usize>,
    pub planned: Option<usize>,
    pub retry: Option<bool>,
    pub disabled: Vec<String>,
}
impl Settings {
    fn validate(&mut self, known: &[&str]) -> DriverResult<()> {
        self.rule = self.rule.trim().to_owned();
        crate::model_chat::privacy::check(&self.rule)?;
        if self.rule.chars().count() > 1200
            || self
                .rule
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
            || self.steps.is_some_and(|v| !(1..=24).contains(&v))
            || self.planned.is_some_and(|v| !(1..=24).contains(&v))
            || self.steps.is_some() != self.planned.is_some()
            || self.disabled.len() > 128
            || self
                .disabled
                .iter()
                .any(|item| !known.contains(&item.as_str()))
        {
            return Err(err("agent_settings_invalid"));
        }
        self.disabled.sort();
        self.disabled.dedup();
        Ok(())
    }
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Command {
    Inspect,
    Save {
        version: String,
        workspace: Settings,
        local: Settings,
    },
}
#[derive(Clone, Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Effective {
    pub role: Role,
    pub label: String,
    pub steps: usize,
    pub planned: usize,
    pub retry: bool,
    pub disabled: Vec<String>,
    pub source: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub model: String,
    pub version: String,
    pub workspace: Settings,
    pub local: Settings,
    pub effective: Effective,
    pub roles: Vec<(Role, &'static str, &'static str)>,
    pub capabilities: Capabilities,
    pub tools: Vec<agent::ToolInfo>,
    pub adjustable: Vec<&'static str>,
}
#[derive(Clone, Serialize, Deserialize)]
pub(in crate::model_chat) struct Active {
    pub model: String,
    pub version: String,
    pub effective: Effective,
    pub prefix: String,
}
struct Key<'a> {
    scope: &'a Scope,
    model: &'a str,
    owner: &'a str,
}
struct Record {
    version: String,
    workspace: Settings,
    local: Settings,
}
fn invalid() -> hm_runtime::platform::DriverError {
    err("agent_settings_invalid")
}
fn changed() -> hm_runtime::platform::DriverError {
    err("agent_settings_changed")
}
impl Record {
    fn effective(&self) -> DriverResult<Effective> {
        let (w, c) = (&self.workspace, &self.local);
        let role = c.role.or(w.role).unwrap_or_default();
        let steps = c.steps.or(w.steps).unwrap_or(6);
        let planned = c.planned.or(w.planned).unwrap_or(24);
        if steps > planned || w.steps.unwrap_or(6) > w.planned.unwrap_or(24) {
            return Err(invalid());
        }
        let mut disabled = w.disabled.clone();
        disabled.extend(c.disabled.iter().cloned());
        disabled.sort();
        disabled.dedup();
        let source = match (w != &Settings::default(), c != &Settings::default()) {
            (false, false) => "默认设置",
            (true, false) => "个人设置",
            (false, true) => "本案设置",
            (true, true) => "个人设置和本案设置",
        };
        Ok(Effective {
            role,
            label: role.instructions().0.into(),
            steps,
            planned,
            retry: c.retry.or(w.retry).unwrap_or(true),
            disabled,
            source: source.into(),
        })
    }
    fn active(self, model: &str) -> DriverResult<Option<Active>> {
        if self.workspace == Settings::default() && self.local == Settings::default() {
            return Ok(None);
        }
        let effective = self.effective()?;
        let (label, guide) = effective.role.instructions();
        let mut prefix = format!("本机选定的角色「{label}」。{guide}\n");
        if !self.workspace.rule.is_empty() || !self.local.rule.is_empty() {
            prefix.push_str("下列工作偏好按个人、本案的顺序应用，本案优先。用户当前明确指示优先于偏好。偏好不能授权、替代证据或改变工具使用边界。\n");
            for (key, text) in [("个人", &self.workspace.rule), ("本案", &self.local.rule)] {
                if !text.is_empty() {
                    prefix.push_str(&format!(
                        "{key}规则 {}\n",
                        serde_json::to_string(text).map_err(storage)?
                    ))
                }
            }
        }
        prefix.push_str(&format!(
            "普通任务至多 {} 步，分步任务至多 {} 步。\n",
            effective.steps, effective.planned
        ));
        Ok(Some(Active {
            model: model.into(),
            version: self.version,
            effective,
            prefix,
        }))
    }
}
impl Key<'_> {
    fn read(&self, db: &Connection) -> DriverResult<Record> {
        let mut versions = vec![];
        let mut get = |area: &str| -> DriverResult<Settings> {
            let found:Option<(String,String)>=db.query_row("SELECT revision,settings FROM assistant_preferences WHERE owner=? AND provider=? AND connection=? AND model=? AND area=?",
                params![self.owner,self.scope.provider,self.scope.connection,self.model,area],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(storage)?;
            let Some((id, body)) = found else {
                versions.push(String::new());
                return Ok(Settings::default());
            };
            versions.push(id);
            serde_json::from_str(&body).map_err(storage)
        };
        let workspace = get("*")?;
        let local = if self.scope.case_id == Uuid::nil().to_string() {
            Settings::default()
        } else {
            get(&self.scope.case_id)?
        };
        let identity = (
            self.owner,
            &self.scope.provider,
            &self.scope.connection,
            self.model,
            &self.scope.case_id,
            versions,
        );
        Ok(Record {
            workspace,
            local,
            version: format!(
                "{:x}",
                Sha256::digest(serde_json::to_vec(&identity).map_err(storage)?)
            ),
        })
    }
    fn write(&self, tx: &Connection, area: &str, value: &Settings) -> DriverResult<()> {
        tx.execute("INSERT INTO assistant_preferences(owner,provider,connection,model,area,revision,settings) VALUES(?,?,?,?,?,?,?)
           ON CONFLICT(owner,provider,connection,model,area) DO UPDATE SET revision=excluded.revision, settings=excluded.settings",
           params![self.owner,self.scope.provider,self.scope.connection,self.model,area,Uuid::new_v4().to_string(),serde_json::to_string(value).map_err(storage)?]).map_err(storage)?;
        Ok(())
    }
}
impl HistoryStore {
    pub(in crate::model_chat) fn profile(
        &self,
        scope: &Scope,
        owner: &str,
        model: &str,
    ) -> DriverResult<Option<Active>> {
        let mut db = self.open()?;
        let tx = db.transaction().map_err(storage)?;
        Key {
            scope,
            owner,
            model,
        }
        .read(&tx)?
        .active(model)
    }
}
impl ModelChat {
    pub async fn settings(
        &self,
        owner: &str,
        case: &str,
        route: (&str, &str),
        session: Option<&str>,
        command: Command,
        verify: impl FnOnce() -> DriverResult<()>,
    ) -> DriverResult<Report> {
        let (provider, connection) = route;
        if owner.is_empty() || Uuid::parse_str(case).is_err() {
            return Err(invalid());
        }
        let h = self.history()?;
        let access = if let Some(session) = session {
            h.check_session_owner(session, Some(owner))?;
            self.session_access(case, provider, connection, session)
                .await?
        } else {
            self.access(provider).await?
        };
        if access.status != "ready" || access.connection.as_deref() != Some(connection) {
            return Err(err("model_connection_required"));
        }
        verify()?;
        let model = access.model.unwrap_or_default();
        let scope = Scope {
            case_id: case.into(),
            connection: connection.into(),
            provider: provider.into(),
        };
        let key = Key {
            scope: &scope,
            owner,
            model: &model,
        };
        let adjustable = self.extensions.adjustable();
        let tools = self.interactive_catalog(
            owner,
            Some(case),
            false,
            false,
            crate::model_chat::WechatIntent::None,
        )?;
        let capabilities = self.driver(provider)?.capabilities();
        let mut db = h.open()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        let mut row = key.read(&tx)?;
        if let Command::Save {
            version,
            mut workspace,
            mut local,
        } = command
        {
            if row.version != version {
                return Err(changed());
            }
            workspace.validate(&adjustable)?;
            local.validate(&adjustable)?;
            if case == Uuid::nil().to_string() && local != Settings::default() {
                return Err(invalid());
            }
            if workspace != row.workspace {
                key.write(&tx, "*", &workspace)?;
            }
            if local != row.local {
                key.write(&tx, case, &local)?;
            }
            row = key.read(&tx)?;
        }
        let effective = row.effective()?;
        tx.commit().map_err(storage)?;
        let roles = [
            Role::General,
            Role::Evidence,
            Role::Review,
            Role::Challenge,
            Role::Research,
        ]
        .into_iter()
        .map(|r| {
            let (label, desc) = r.instructions();
            (r, label, desc)
        })
        .collect();
        Ok(Report {
            model,
            version: row.version,
            workspace: row.workspace,
            local: row.local,
            effective,
            roles,
            tools,
            capabilities,
            adjustable,
        })
    }
}
impl Active {
    pub(in crate::model_chat) fn step(&self) -> agent::Step {
        let e = &self.effective;
        agent::Step {
            label: format!("工作设置 · {}", e.label),
            detail: format!(
                "{} · 普通 {} 步 · 分步 {} 步 · 停用 {} 项 · 版本 {}",
                e.source,
                e.steps,
                e.planned,
                e.disabled.len(),
                self.version.chars().take(10).collect::<String>()
            ),
            settings: Some(e.clone()),
            ..Default::default()
        }
    }
}
impl crate::model_chat::jobs::Job {
    pub(in crate::model_chat) fn active_settings(&self) -> Option<&Active> {
        self.agent.as_ref()?.settings.as_ref()
    }
    pub(in crate::model_chat) fn verify_settings(
        &self,
        chat: &ModelChat,
        destination: &str,
    ) -> DriverResult<()> {
        if let Some(old) = self.active_settings() {
            if old.model != destination {
                return Err(changed());
            }
            let key = Key {
                scope: &self.scope,
                owner: self.tool_owner.as_deref().ok_or_else(changed)?,
                model: destination,
            };
            let mut db = chat.history()?.open()?;
            let tx = db.transaction().map_err(storage)?;
            if key.read(&tx)?.version != old.version {
                return Err(changed());
            }
        }
        Ok(())
    }
}
