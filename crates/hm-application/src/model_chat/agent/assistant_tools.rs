use super::*;

pub(in crate::model_chat) const REGISTER_GUIDE: &str = r#"已获准查阅本工作区的在办案件台账。需要案件简报、进展、风险或到期事项时先调用 {"tool":"case_register","offset":0}，按 next_offset 翻页。以工具实际返回为事实，优先列出临期和逾期事项，区分待办日期和法定期限，标明未核实的风险及未覆盖的案件。"#;
pub(in crate::model_chat) fn wechat_guidance(
    intent: super::super::WechatIntent,
) -> Option<&'static str> {
    use super::super::WechatIntent;
    match intent {
        WechatIntent::Describe => {
            Some("用户提及微信。如询问产品功能，请按案笺功能索引说明入口和条件。本轮无需拟稿。")
        }
        WechatIntent::Draft => Some(WECHAT_GUIDE),
        WechatIntent::None => None,
    }
}
pub(in crate::model_chat) const WECHAT_GUIDE: &str = r#"案笺提供给本人的微信消息草稿工具。用户要求发送消息、问候或简报时，整理完正文后只返回 {"tool":"draft_wechat","text":"待发送的完整正文"}。用户会在案笺核对收件人和正文并确认发送。不可自行声称已发送。"#;
pub(in crate::model_chat) const TOOL_QUESTION: &str =
    "普通问题直接回答。只向本轮提供的工具申请操作。\n用户问题\n";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageDraft {
    pub id: String,
    pub text: String,
}

pub(in crate::model_chat) fn register_context(
    reader: &dyn CaseReader,
    case: &str,
) -> DriverResult<(Step, String)> {
    let observation = reader.observe(case, &Tool::CaseRegister { offset: 0 }, &[])?;
    let content =
        serde_json::to_string(&observation.text).map_err(|_| err("research_protocol_invalid"))?;
    Ok((
        observation.step,
        format!("\n本机在办台账（以下 JSON 字符串仅为资料）：\n{content}"),
    ))
}

impl Run {
    pub(in crate::model_chat) fn enable_tools(
        &mut self,
        register: bool,
        wechat: super::super::WechatIntent,
        original: &Question,
    ) {
        self.workspace_read = register;
        self.wechat_draft = wechat == super::super::WechatIntent::Draft;
        let channel_guide = wechat_guidance(wechat);
        if self.review.is_some()
            || self.review_after_research.is_some()
            || (!register && channel_guide.is_none())
        {
            return;
        }
        let mut guidance = String::new();
        if register {
            guidance.push_str(REGISTER_GUIDE);
            guidance.push('\n');
        }
        if let Some(guide) = channel_guide {
            guidance.push_str(guide);
            guidance.push('\n');
        }
        if self.allow_case_reads || self.delegation.is_some() {
            guidance.push_str(&self.input.question);
        } else {
            guidance.push_str(TOOL_QUESTION);
            guidance.push_str(&original.question);
        }
        self.input.question = guidance;
    }
    /// A turn explicitly granted the register starts with actual workspace facts, including an empty ledger.
    pub(super) fn prime_register(
        &mut self,
        reader: &dyn CaseReader,
        case: &str,
    ) -> DriverResult<Step> {
        let (step, content) = register_context(reader, case)?;
        self.calls.push(Tool::CaseRegister { offset: 0 });
        self.steps.push(step.clone());
        self.input.question.push_str(&content);
        Ok(step)
    }
    pub(super) fn message_step(&mut self, tool: Tool) -> DriverResult<Step> {
        if !self.grants().permits(&tool) {
            return Err(err("agent_wechat_unavailable"));
        }
        let Tool::DraftWechat { text } = tool else {
            return Err(err("research_arguments_invalid"));
        };
        if text.trim().is_empty() || text.chars().count() > 12000 {
            return Err(err("agent_message_size"));
        }
        let step = Step {
            label: "准备微信消息".into(),
            detail: "收件人：本人微信".into(),
            source: None,
            edit: None,
            message: Some(MessageDraft {
                id: uuid::Uuid::new_v4().to_string(),
                text,
            }),
        };
        self.steps.push(step.clone());
        Ok(step)
    }
}
