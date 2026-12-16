//! Model-facing capabilities describe goals, never paths or permissions.
use super::{Intent, Library};
use crate::model_chat::{
    actions::{Effect, Policy},
    agent::{
        extensions::{Capability, Context, InspectionScope, LocalTask, Offer, Proposal, Registry},
        Step,
    },
    err,
    skills::{Base, Summary},
};
use hm_runtime::platform::DriverResult;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::{atomic::AtomicBool, Arc};
use uuid::Uuid;

struct Discover(Arc<Library>, bool);
struct Use;
pub(super) fn register(registry: &mut Registry, lib: Arc<Library>) {
    registry.install(Discover(lib.clone(), false));
    registry.install(Discover(lib, true));
    registry.install(Use);
}

fn propose(intent: Intent, title: &str, detail: &str) -> Proposal {
    Proposal::Draft(Box::new(Step {
        label: title.into(),
        detail: detail.into(),
        resource: Some(intent),
        ..Default::default()
    }))
}
struct Prepare {
    library: Arc<Library>,
    location: String,
}
impl LocalTask for Prepare {
    fn execute(
        self: Box<Self>,
        scope: &InspectionScope,
        stop: Arc<AtomicBool>,
        step: &mut Step,
        progress: &dyn Fn(&str),
    ) -> DriverResult<()> {
        let Some(Intent::Collect {
            session, inventory, ..
        }) = &mut step.resource
        else {
            return Err(err("agent_skill_invalid"));
        };
        let id = Uuid::new_v4().to_string();
        let result = self.library.scan(
            &scope.owner,
            &scope.case,
            &id,
            Some(&self.location),
            stop,
            progress,
        )?;
        if let super::ResultView::List {
            ref rows,
            duplicates,
            incomplete,
            skipped,
            ..
        } = result
        {
            let suggested = rows.iter().filter(|r| r.recommended).count();
            let unreadable = rows.iter().filter(|r| !r.available).count();
            let total = rows.len() + duplicates;
            let mut detail = format!("查到 {total} 份候选文件，合并 {duplicates} 份重复内容。");
            if !*inventory {
                detail.push_str(&format!("其中 {suggested} 份有复用线索。"));
            }
            if unreadable > 0 {
                detail.push_str(&format!("有 {unreadable} 份待核实或转换。"));
            }
            if skipped > 0 {
                detail.push_str(&format!("跳过 {skipped} 项。"));
            }
            if incomplete {
                detail.push_str("未覆盖全部内容，请缩小范围继续。");
            }
            detail.push_str(if rows.is_empty() {
                "未保存文件。"
            } else if *inventory {
                "原件未改动。"
            } else {
                "请核对后一起入库。"
            });
            step.detail = detail;
            *session = Some(id);
        }
        Ok(())
    }
}
impl Capability for Discover {
    fn policy(&self) -> Policy {
        Policy::v1(
            if self.1 {
                "resource.inventory"
            } else {
                "resource.collect"
            },
            Effect::Propose,
        )
    }
    fn title(&self) -> &'static str {
        if self.1 {
            "盘点文件"
        } else {
            "整理可复用资料"
        }
    }
    fn offer(&self, ctx: &Context<'_>) -> DriverResult<Option<Offer>> {
        let location = self.0.driver.location(ctx.query);
        let guidance = if self.1 {
            r#"只需在本机清点文件、查重、查看分类时输出 {"tool":"extension","name":"resource.inventory","input":{}}。结果直接在本机展示。"#
        } else {
            r#"当任务要求依据真实文件建立库、归集资源、生成可反复使用这些文件的技能时，首先输出 {"tool":"extension","name":"resource.collect","input":{}}。此工具已包含查找、检查内容、查重和批量入库审核，无需先申请逐个阅读。提供方法文本不能代替实际入库。用户确认后才保存。"#
        };
        Ok(Some(Offer {
            guidance: guidance.into(),
            private: json!({"location":location}),
            ..Default::default()
        }))
    }
    fn local_task(&self, offer: &Offer) -> Option<Box<dyn LocalTask>> {
        Some(Box::new(Prepare {
            library: self.0.clone(),
            location: offer.private["location"].as_str()?.to_owned(),
        }))
    }
    fn propose(&self, input: &Value, offer: &Offer) -> DriverResult<Proposal> {
        if input != &json!({}) {
            return Err(err("agent_skill_invalid"));
        }
        let location = offer.private["location"].as_str().map(str::to_owned);
        let detail = if location.is_some() {
            "可以在本机查找文件、核对内容并去重。原件会保留。"
        } else {
            "请指定要查找的文件夹。原件会保留。"
        };
        Ok(propose(
            Intent::Collect {
                location,
                session: None,
                inventory: self.1,
            },
            self.title(),
            detail,
        ))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Choice {
    index: usize,
    #[serde(default)]
    query: String,
}
impl Capability for Use {
    fn policy(&self) -> Policy {
        Policy::v1("resource.create", Effect::Propose)
    }
    fn title(&self) -> &'static str {
        "从资料库新建"
    }
    fn offer(&self, ctx: &Context<'_>) -> DriverResult<Option<Offer>> {
        let rows = ctx
            .history
            .skill_index(ctx.owner, ctx.case)?
            .into_iter()
            .filter(|s| s.resources.is_some())
            .take(32)
            .collect::<Vec<_>>();
        let names = rows.iter().map(|s| s.name.as_str()).collect::<Vec<_>>();
        let guidance = if rows.is_empty() {
            "可从技能库或 / 手动调用带资料的技能。".into()
        } else {
            format!(
                r#"按已保存底本新建时只输出 {{"tool":"extension","name":"resource.create","input":{{"index":1,"query":"用户指定的文书类型或名称"}}}}。按下列顺序从 1 编号，查询和生成均在本机完成。{}"#,
                json!(names)
            )
        };
        Ok(Some(Offer {
            guidance,
            private: json!({"rows":rows}),
            ..Default::default()
        }))
    }
    fn propose(&self, input: &Value, offer: &Offer) -> DriverResult<Proposal> {
        let invalid = || err("agent_skill_invalid");
        let Choice { index, query } =
            serde_json::from_value(input.clone()).map_err(|_| invalid())?;
        if !(1..=32).contains(&index) || query.len() > 200 || query.chars().any(char::is_control) {
            return Err(invalid());
        }
        let row: Summary = serde_json::from_value(offer.private["rows"][index - 1].clone())
            .map_err(|_| invalid())?;
        Ok(propose(
            Intent::Browse {
                base: Base {
                    id: row.id,
                    revision: row.revision,
                },
                query,
            },
            self.title(),
            "请核对底本和目标案件，确认后新建副本。",
        ))
    }
}
