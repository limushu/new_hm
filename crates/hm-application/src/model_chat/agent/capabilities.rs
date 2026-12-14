//! Product knowledge is shared with the in-app guide. It cannot grant tools.
use super::{Run, Tool};
use crate::model_chat::WechatIntent;
use hm_runtime::{Availability, Capability, RuntimeManifest};
use std::sync::LazyLock;

type Entry = [&'static str; 4];
static DIRECTORY: LazyLock<Vec<Entry>> = LazyLock::new(|| {
    serde_json::from_str(include_str!(
        "../../../../../docs/assistant-capabilities.json"
    ))
    .expect("validated assistant capability directory")
});

// Reuse the host's manifest, not a per-provider or per-OS list. A new host
// capability must acquire a user-facing description before this compiles.
fn label(capability: Capability) -> &'static str {
    use Capability::*;
    match capability {
        Tray => "托盘",
        Autostart => "开机启动",
        WindowTheme => "窗口主题",
        SystemBack => "系统返回",
        NativeDrop => "拖放",
        SignedUpdates => "签名更新",
        BackgroundMaintenance => "后台维护",
        DailyTaskDigest => "待办摘要",
        AgentTaskScheduling => "自动化任务",
        PersonalWechat => "本人微信",
        ForegroundMaintenance => "前台维护",
        FilePicker => "选取文件",
        LocalFilePicker => "选取本机文件",
        FileExport => "导出文件",
        ExternalOpen => "外部打开",
        RevealFile => "打开所在目录",
        ChooseApplication => "打开方式",
        RecordAudio => "录音",
        TranscribeAudio => "转录",
        LocalBackup => "本地备份",
        BackupTransfer => "备份迁移",
        BackupFiles => "文件备份",
        SystemNotifications => "系统通知",
        SystemCalendar => "系统日历",
        AccountLogin => "账号登录",
        ModelConversation => "模型对话",
    }
}

pub(in crate::model_chat) fn device_features(manifest: &RuntimeManifest) -> String {
    let mut installed = Vec::new();
    for subsystem in &manifest.subsystems {
        if subsystem.state == Availability::Ready {
            installed.extend(subsystem.capabilities.iter().copied().map(label));
        }
    }
    format!(
        "本机报告的设备能力（仍须核对权限和连接）为「{}」。\n",
        installed.join("、")
    )
}

#[derive(Clone, Copy, Default)]
pub(in crate::model_chat) struct Scope {
    case_read: bool,
    register: bool,
    message_draft: bool,
}

static INDEX: LazyLock<String> = LazyLock::new(|| {
    let mut text = String::from("你是案笺（Anjian）的案件助手。用户问功能时按索引说明入口、操作和条件。未列能力说明待核实。勿虚构数据和操作结果。其他问题直接回答。\n");
    for [_, name, path, note] in DIRECTORY.iter() {
        text.push_str(&format!("{name}|{path}|{note}\n"));
    }
    text
});

impl Scope {
    pub fn new(case_read: bool, register: bool, wechat: WechatIntent) -> Self {
        Self {
            case_read,
            register,
            message_draft: wechat == WechatIntent::Draft,
        }
    }

    // All actions must have an explicit rule, including new Tool variants.
    pub(super) fn permits(self, tool: &Tool) -> bool {
        match tool {
            Tool::CaseRegister { .. } => self.register,
            Tool::DraftWechat { .. } => self.message_draft,
            Tool::Materials { .. } | Tool::Read { .. } | Tool::Overview | Tool::Timeline => {
                self.case_read
            }
        }
    }

    pub(super) fn any(self) -> bool {
        self.register || self.message_draft || self.case_read
    }

    pub fn instructions(self, device: &str) -> String {
        let mut text = INDEX.clone();
        text.push_str(device);
        text.push_str("本轮可申请的案笺工具仅限");
        let mut tools = Vec::new();
        if self.case_read {
            tools.push("查阅本案");
        }
        if self.register {
            tools.push("在办台账");
        }
        if self.message_draft {
            tools.push("本人微信草稿");
        }
        if tools.is_empty() {
            text.push_str("普通问答，不可调用本机工具");
        } else {
            text.push_str(&tools.join("、"));
        }
        text.push_str(
            "。缺少授权时说明如何开启。目录不代表已连接、已授权或已执行。\n以下为本轮请求\n",
        );
        text
    }
}

impl Run {
    // Read the original persisted flags when resuming a submitted request.
    pub(super) fn grants(&self) -> Scope {
        Scope {
            case_read: self.allow_case_reads,
            register: self.workspace_read,
            message_draft: self.wechat_draft,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn directory_is_bounded_unique_and_separate_from_grants() {
        let mut ids = std::collections::HashSet::new();
        for row in DIRECTORY.iter() {
            assert!(ids.insert(row[0]));
            assert!(row.iter().all(|s| !s.trim().is_empty()));
        }
        for id in [
            "today",
            "cases",
            "materials",
            "word",
            "wechat",
            "models",
            "tasks",
            "account",
            "backup",
            "fees",
            "people",
            "context",
        ] {
            assert!(ids.contains(id), "missing capability {id}");
        }
        let mut desktop = RuntimeManifest::desktop();
        desktop.subsystems.push(hm_runtime::SubsystemDescriptor {
            id: hm_runtime::SubsystemId::Maintenance,
            state: Availability::Ready,
            capabilities: vec![
                Capability::PersonalWechat,
                Capability::SystemCalendar,
                Capability::TranscribeAudio,
                Capability::ChooseApplication,
                Capability::AccountLogin,
            ],
        });
        let plain = Scope::default().instructions(&device_features(&desktop));
        assert!(plain.len() < 5 * 1024);
        assert!(plain.contains("不可调用本机工具"));
        assert!(plain.contains("ClawBot"));
        let authorized = Scope {
            register: true,
            ..Default::default()
        }
        .instructions("");
        assert!(authorized.contains("仅限在办台账。"));
        assert!(!authorized.contains("本人微信草稿"));
    }

    #[test]
    fn declarations_and_execution_have_the_same_scope() {
        let tools = [
            (Tool::Overview, "查阅本案"),
            (Tool::CaseRegister { offset: 0 }, "在办台账"),
            (
                Tool::DraftWechat {
                    text: "测试".into(),
                },
                "本人微信草稿",
            ),
        ];
        for bits in 0..8 {
            let scope = Scope::new(
                bits & 1 != 0,
                bits & 2 != 0,
                if bits & 4 != 0 {
                    WechatIntent::Draft
                } else {
                    WechatIntent::Describe
                },
            );
            let guidance = scope.instructions("");
            let grants = guidance.split_once("本轮可申请的案笺工具仅限").unwrap().1;
            for (i, (tool, label)) in tools.iter().enumerate() {
                assert_eq!(scope.permits(tool), bits & (1 << i) != 0);
                assert_eq!(scope.permits(tool), grants.contains(label));
            }
        }
    }

    #[test]
    fn installed_capabilities_do_not_grant_actions() {
        let mut host = RuntimeManifest::mobile();
        let mut subsystem = hm_runtime::SubsystemDescriptor {
            id: hm_runtime::SubsystemId::Maintenance,
            state: Availability::Unsupported,
            capabilities: vec![Capability::PersonalWechat],
        };
        host.subsystems.push(subsystem.clone());
        assert!(!device_features(&host).contains("本人微信"));
        subsystem.state = Availability::Ready;
        host.subsystems.push(subsystem);
        let guidance = Scope::default().instructions(&device_features(&host));
        assert!(guidance.contains("本人微信"));
        assert!(guidance.contains("不可调用本机工具"));
        assert!(guidance.len() < 5 * 1024);
    }
}
