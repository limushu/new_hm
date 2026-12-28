use super::*;
mod activity;
mod case_work;
mod clarification;
mod compaction_flow;
mod controls;
mod goal;
mod goal_rounds;
mod history_recall;
mod import;
mod library_drafting;
mod memory_scope;
mod organize;
mod permissions;
mod privacy_text;
mod profile;
mod progress;
mod retained;
mod retrieval;
mod retry;
mod selected_files;
pub(super) use selected_files::pdf_pages;
mod skills;
mod source_access;
mod switching;
mod task_runtime;
mod web_access;
mod word_styles;
mod work_runs;
mod workspace_files;
use std::sync::atomic::{AtomicBool, Ordering};
const CASE: &str = "11111111-1111-4111-8111-111111111111";

#[tokio::test]
async fn scheduling_respects_driver_consent_and_case_scope_independently_of_history_mode() {
    use crate::automations::agent_tasks::{Calendar, Definition, Repeat};
    let directory = tempfile::tempdir().unwrap();
    let mut store = hm_core::Store::open(&directory.path().join("cases.db")).unwrap();
    store.seed_example(CASE).unwrap();
    let workspace = crate::workspace::WorkspaceCell::new(store, || {});
    let service = ModelChat::new([
        Arc::new(Fake::new("foreground-only", HistoryMode::Messages)) as Arc<dyn ModelDriver>,
        Arc::new(Fake::new("headless", HistoryMode::ProviderSession)),
    ]);
    assert_eq!(service.scheduled_providers(), ["headless"]);
    assert!(service.digest_providers().is_empty());
    let mut def = Definition {
        wechat_binding: None,
        workspace_read: false,
        model: None,
        name: "摘要".into(),
        prompt: "整理待办".into(),
        case_id: CASE.parse().unwrap(),
        provider: "headless".into(),
        connection: "p".into(),
        reuse: true,
        calendar: Calendar {
            repeat: Repeat::Daily,
            date: "2026-12-14".parse().unwrap(),
            time: "08:00:00".parse().unwrap(),
            zone: "system".into(),
        },
    };
    service
        .validate_scheduled_task(&def, &workspace)
        .await
        .unwrap();
    let claim = crate::automations::agent_tasks::Claim {
        id: Uuid::new_v4().to_string(),
        task: Uuid::new_v4().to_string(),
        session: None,
        spec: def.clone(),
    };
    let reply = service
        .run_scheduled(&claim, "owner", &workspace, &sink)
        .await
        .unwrap();
    assert_eq!(reply.state, Finish::Complete);
    service.disconnect("headless").await.unwrap();
    assert!(
        matches!(service.run_scheduled(&claim,"owner",&workspace,&sink).await,Err(e) if e.code=="model_connection_required")
    );
    service.connect("headless").await.unwrap();
    def.provider = "foreground-only".into();
    assert_eq!(
        service
            .validate_scheduled_task(&def, &workspace)
            .await
            .unwrap_err()
            .code,
        "automation_model_unsupported"
    );
    def.provider = "headless".into();
    def.connection = "another-account".into();
    assert_eq!(
        service
            .validate_scheduled_task(&def, &workspace)
            .await
            .unwrap_err()
            .code,
        "model_connection_required"
    );
    def.connection = "p".into();
    def.case_id = uuid::Uuid::new_v4();
    assert!(service
        .validate_scheduled_task(&def, &workspace)
        .await
        .is_err());
}
struct Fake {
    id: &'static str,
    mode: HistoryMode,
    configured: AtomicBool,
    checkpoints: AtomicBool,
    seen: Mutex<Vec<(Option<String>, usize)>>,
    questions: Mutex<Vec<String>>,
    prior: Mutex<Vec<Vec<Past>>>,
    request_ids: Mutex<Vec<String>>,
    replies: Mutex<std::collections::VecDeque<String>>,
}
impl Fake {
    fn new(id: &'static str, mode: HistoryMode) -> Self {
        Self {
            id,
            mode,
            configured: true.into(),
            checkpoints: false.into(),
            seen: Default::default(),
            questions: Default::default(),
            prior: Default::default(),
            request_ids: Default::default(),
            replies: Default::default(),
        }
    }
}
impl ModelDriver for Fake {
    fn retry_before_delivery(&self, failure: &hm_runtime::platform::DriverError) -> bool {
        self.id == "retry" && failure.code == "model_connect_failed"
    }
    fn id(&self) -> &'static str {
        self.id
    }
    fn committed_choice(&self, checkpoint: &str) -> Option<String> {
        (self.id == "interactive" && checkpoint == "choice-committed").then(|| "form".into())
    }
    fn capabilities(&self) -> Capabilities {
        Capabilities {
            research_expert: matches!(self.id, "review-test" | "interactive" | "expert")
                .then_some("测试研究服务"),
            installed: true,
            history: self.mode,
            background_tasks: self.id != "foreground-only",
            text_files: false,
            originals: false,
            original_limit_bytes: 0,
            original_extensions: &[],
            streaming: self.mode == HistoryMode::Messages,
            collect_reply: matches!(self.id, "interactive" | "agent-forms" | "expert"),
        }
    }
    fn access(&self) -> Async<'_, Access> {
        Box::pin(async move {
            Ok(if self.configured.load(Ordering::SeqCst) {
                Access {
                    status: "ready",
                    connection: Some("p".into()),
                    model: (self.id == "policy-test").then(|| "local-policy-model".into()),
                    reasoning_efforts: Vec::new(),
                    window_tokens: None,
                }
            } else {
                Access::state("login")
            })
        })
    }
    fn connect(&self) -> Async<'_, ()> {
        Box::pin(async move {
            self.configured.store(true, Ordering::SeqCst);
            Ok(())
        })
    }
    fn disconnect(&self) -> Async<'_, ()> {
        Box::pin(async move {
            self.configured.store(false, Ordering::SeqCst);
            Ok(())
        })
    }
    fn document<'a>(&'a self, source: &'a documents::Source) -> Async<'a, Vec<u8>> {
        Box::pin(async move {
            assert_eq!(source.case_id, CASE);
            if self.id == "expert" {
                assert_eq!(source.question, "公开检索验收单签署要求");
                assert_eq!(source.cursor, "expert-delivery");
                assert!(source.pinned);
            } else if self.id == "review-test" {
                assert!(source.question.contains("先执行用户要求的远端检索"));
                assert_eq!(source.cursor, "research-delivery");
            } else {
                assert!(source.question.ends_with("请交付示例"));
                if source.name == "损坏.docx" {
                    assert!(source.question.contains("案笺（Anjian）"));
                } else {
                    // Without turn_outputs only the original display question survives.
                    assert_eq!(source.question, "请交付示例");
                }
                assert_eq!(source.cursor, "provider-private-cursor");
            }
            assert_eq!(source.ordinal, 0);
            if !self.configured.load(Ordering::SeqCst) {
                return Err(err("model_login_required"));
            }
            if source.name == "损坏.docx" {
                Ok(b"<html>login</html>".to_vec())
            } else {
                Ok(
                    include_bytes!("../../../../../tests/native/fixtures/sample-report.docx")
                        .to_vec(),
                )
            }
        })
    }
    fn run<'a>(
        &'a self,
        t: Exchange<'a>,
        mut cancel: watch::Receiver<bool>,
        emit: &'a Sink<'a>,
    ) -> Async<'a, Outcome> {
        Box::pin(async move {
            self.seen
                .lock()
                .unwrap()
                .push((t.cursor.map(str::to_string), t.past.len()));
            self.questions
                .lock()
                .unwrap()
                .push(t.input.question.clone());
            self.prior.lock().unwrap().push(t.past.to_vec());
            if self.checkpoints.load(Ordering::SeqCst) {
                (t.record)(t.request_id, CheckpointAction::Progress)?;
            }
            self.request_ids
                .lock()
                .unwrap()
                .push(t.request_id.to_owned());
            if self.id == "retry" {
                let count = self.seen.lock().unwrap().len();
                if t.input.question.ends_with("已有内容") {
                    emit(Event::Delta("已读".into()))?;
                }
                if t.input.question.ends_with("结果未知") {
                    return Err(err("research_interrupted"));
                }
                if count == 1 || !t.input.question.ends_with("恢复成功") {
                    return Err(err("model_connect_failed"));
                }
            }
            if self.id == "headless" {
                assert!(t.input.question.contains("仅限查阅本案。"));
                assert!(t.input.question.contains("自动化任务 → 微信提醒"));
            }
            if self.id == "planner" || self.id == "expert" {
                let mut out = Outcome {
                    usage: None,
                    state: Finish::Complete,
                    answer: String::new(),
                    documents: vec![],
                    cursor: None,
                    interaction: None,
                    suggestions: vec![],
                };
                if self.id == "planner" && t.input.question.contains("已为本次任务启用远端研究")
                {
                    assert!(t.input.question.contains("Sample for local archive test."));
                    out.answer = r#"{"tool":"research","query":"公开检索验收单签署要求"}"#.into();
                } else if self.id == "planner" {
                    assert!(
                        t.input.question.contains("专家引据 Q7")
                            && t.input.question.contains("本机读取")
                    );
                    assert!(t.cursor.is_none() && t.checkpoint.is_none() && t.decision.is_none());
                    if self.seen.lock().unwrap().len() == 2 {
                        return Err(err("research_interrupted"));
                    }
                    out.answer = r#"{"comments":[{"quote":"Sample for local archive test.","comment":"依 Q7 核对。"}]}"#.into();
                } else {
                    assert_eq!(t.input.question, "公开检索验收单签署要求");
                    assert!(t.input.files.is_empty() && t.past.is_empty() && t.cursor.is_none());
                    if t.checkpoint.is_none() {
                        (t.record)("expert-form", CheckpointAction::Progress)?;
                        out.state = Finish::Waiting;
                        out.cursor = Some("expert-form".into());
                        out.interaction = Some(Interaction {
                            clarification: false,
                            permission: None,
                            id: "er".into(),
                            prompt: "研究范围".into(),
                            options: vec!["合同".into(), "签收".into()],
                            multiple: true,
                            groups: vec![],
                        });
                    } else {
                        assert_eq!(t.checkpoint, Some("expert-form"));
                        assert_eq!(t.decision.unwrap().selected, [0, 1]);
                        (t.record)("expert-commit", CheckpointAction::CommitChoice)?;
                        out.answer = "专家引据 Q7".into();
                        out.cursor = Some("expert-delivery".into());
                        out.documents = vec!["研究交付.docx".into()];
                    }
                }
                return Ok(out);
            }
            if self.id == "agent-forms" {
                let complete = |answer: &str, cursor: &str| Outcome {
                    usage: None,
                    state: Finish::Complete,
                    answer: answer.into(),
                    cursor: Some(cursor.into()),
                    documents: vec![],
                    interaction: None,
                    suggestions: vec![],
                };
                if t.cursor.is_none() {
                    assert!(t.input.question.contains("用户问题"));
                    (t.record)("delivery-zero", CheckpointAction::Progress)?;
                    return Ok(complete(
                        r#"{"tool":"materials","query":"测试依据"}"#,
                        "turn-zero",
                    ));
                }
                if t.cursor == Some("turn-zero") {
                    assert!(t.input.question.contains("M1  测试依据.md"));
                    assert!(!t.input.question.contains("不属于本案"));
                    if t.decision.is_none() {
                        (t.record)("delivery-one", CheckpointAction::Progress)?;
                        return Ok(Outcome {
                            usage: None,
                            state: Finish::Waiting,
                            answer: String::new(),
                            cursor: Some("delivery-one".into()),
                            documents: vec![],
                            suggestions: vec![],
                            interaction: Some(Interaction {
                                clarification: false,
                                permission: None,
                                id: "ask".into(),
                                prompt: "查正文吗？".into(),
                                options: vec!["查阅".into()],
                                multiple: false,
                                groups: vec![],
                            }),
                        });
                    }
                    assert_eq!(t.checkpoint, Some("delivery-one"));
                    (t.record)("research-choice", CheckpointAction::CommitChoice)?;
                    return Ok(complete(r#"{"tool":"read","material":"M1"}"#, "turn-one"));
                }
                assert_eq!(t.cursor, Some("turn-one"));
                assert!(t.input.question.contains("本案回执是青竹"));
                return Ok(complete("已核对，回执是青竹。", "turn-two"));
            }
            if self.id == "interactive" && t.input.question.ends_with("choose") {
                if t.checkpoint.is_none() {
                    (t.record)("original delivery", CheckpointAction::Progress)?;
                }
                if t.checkpoint == Some("choice-committed") {
                    assert!(
                        t.decision.is_none(),
                        "a submitted choice must only be collected"
                    );
                } else if t.decision.is_none() {
                    return Ok(Outcome {
                        usage: None,
                        state: Finish::Waiting,
                        answer: String::new(),
                        cursor: Some("original delivery".into()),
                        documents: vec![],
                        suggestions: vec![],
                        interaction: Some(Interaction {
                            clarification: false,
                            permission: None,
                            id: "form".into(),
                            prompt: "选择顺序".into(),
                            options: vec!["时间".into(), "类别".into()],
                            multiple: false,
                            groups: vec![],
                        }),
                    });
                } else {
                    assert_eq!(t.checkpoint, Some("original delivery"));
                    assert_eq!(t.decision.unwrap().selected, vec![1]);
                    (t.record)("choice-committed", CheckpointAction::CommitChoice)?;
                    return Err(err("main_chat_window"));
                }
            }
            if t.input.question.ends_with("fail") {
                return Err(err("research_interrupted"));
            }
            if self.id == "review-test" {
                assert!(t.input.files.is_empty());
                let research = t.input.question.contains("先执行用户要求的远端检索");
                return Ok(Outcome {
                    answer: if research {
                        "研究结果：样案来源已经列入报告。".into()
                    } else if t.input.question.contains("无法匹配的原句") {
                        r#"{"comments":[{"quote":"这一句不在样案中","comment":"核实。"}]}"#.into()
                    } else if t.input.question.contains("调整混排") {
                        assert!(t.input.question.contains("不要指定字体"));
                        r#"{"changes":[{"before":"金额为18万元","after":"金额为15万元"},{"before":"收到货款","after":"核对金额与凭证"}]}"#.into()
                    } else if t.input.question.contains("替换原句") {
                        r#"{"changes":[{"before":"local archive","after":"updated archive"}]}"#
                            .into()
                    } else if t.input.question.contains("逐条核对") {
                        r#"{"comments":[{"quote":"Sample for local archive test.","comment":"核实签收日期。"}]}"#.into()
                    } else {
                        "另交付一份意见书。".into()
                    },
                    documents: vec![if research {
                        "样案报告.docx"
                    } else {
                        "另存意见书.docx"
                    }
                    .into()],
                    usage: None,
                    interaction: None,
                    suggestions: vec![],
                    state: Finish::Complete,
                    cursor: (self.mode == HistoryMode::ProviderSession).then(|| {
                        if research {
                            "research-delivery".into()
                        } else {
                            "local-review-round".into()
                        }
                    }),
                });
            }
            if t.input.question.ends_with("wait") {
                let _ = cancel.wait_for(|v| *v).await;
                return Ok(Outcome {
                    usage: None,
                    interaction: None,
                    suggestions: vec![],
                    documents: vec![],
                    state: Finish::Stopped,
                    answer: "partial".into(),
                    cursor: None,
                });
            }
            let staged = self
                .replies
                .lock()
                .unwrap()
                .pop_front()
                .or_else(|| source_access::script(self.id, &t.input.question))
                .or_else(|| case_work::script(self.id, &t.input.question));
            let answer = if let Some(action) = staged.as_deref() {
                action
            } else if self.id == "policy-test" && t.input.question.contains("计划样案") {
                progress::reply(&t.input.question)
            } else if self.id == "policy-test" && t.input.question.ends_with("请先问我核对方向")
            {
                assert!(t.input.question.contains("user.ask"));
                r#"{"tool":"extension","name":"user.ask","input":{"prompt":"核对哪些项目？","options":["付款","签收","当事人"],"multiple":true}}"#
            } else if self.id == "policy-test"
                && t.input.question.contains("用户补充（仅供本任务参考")
            {
                assert!(t.decision.is_none() && t.checkpoint.is_none());
                if t.input.question.contains("请勿再问") {
                    r#"{"tool":"extension","name":"user.ask","input":{"prompt":" 核对哪些项目？ ","options":["甲","乙"]}}"#
                } else if t.input.question.contains("继续核对身份") {
                    r#"{"tool":"parties","offset":0}"#
                } else {
                    "不推定缺失事实"
                }
            } else if self.id == "policy-test" && t.input.question.contains("这个问题已答复或跳过")
            {
                "不推定缺失事实"
            } else if self.id == "policy-test" && t.input.question.ends_with("找回上次的金额")
            {
                r#"{"tool":"extension","name":"case.history.search","input":{"query":"预付款"}}"#
            } else if self.id == "policy-test" && t.input.question.ends_with("追加待办") {
                r#"{"tool":"extension","name":"case.task.draft","input":{"body":"复核银行流水","due":"2026-12-18"}}"#
            } else if self.id == "policy-test" && t.input.question.ends_with("拟定核对日程") {
                r#"{"tool":"extension","name":"case.event.draft","input":{"body":"签章核对","schedule":{"startDate":"2026-12-19","endDate":"2026-12-19","startTime":"10:00","endTime":"11:00","location":"现场"}}}"#
            } else if self.id == "policy-test" && t.input.question.ends_with("写入工作记录") {
                r#"{"tool":"extension","name":"case.record.draft","input":{"body":"已收对账单"}}"#
            } else if self.id == "policy-test" && t.input.question.ends_with("查文末原句") {
                r#"{"tool":"find","query":"末尾验收","material":"M1","offset":0}"#
            } else if self.id == "policy-test" && t.input.question.ends_with("总结对照方法") {
                r#"{"tool":"extension","name":"skill.draft","input":{"name":"对照方法","description":"比较差异","instructions":"步骤机密7921","outcome":"列出两份依据"}}"#
            } else if self.id == "policy-test" && t.input.question.ends_with("比较差异") {
                r#"{"tool":"extension","name":"skill.load","input":{"index":1}}"#
            } else if self.id == "policy-test" && t.input.question.ends_with("检索测试来源") {
                r#"{"tool":"extension","name":"test.source","input":{"query":"证据"}}"#
            } else if self.id == "policy-test" && t.input.question.ends_with("查阅所有在办") {
                r#"{"tool":"case_register","offset":0}"#
            } else if self.id == "policy-test" && t.input.question.ends_with("查阅本案当事人")
            {
                r#"{"tool":"parties","offset":0}"#
            } else if self.id == "policy-test" && t.input.question.ends_with("越权拟稿") {
                r#"{"tool":"draft_wechat","text":"test"}"#
            } else {
                "yes"
            };
            emit(Event::Delta(answer.into()))?;
            Ok(Outcome {
                usage: (self.id == "metered").then_some(context::ModelUsage {
                    input_tokens: 400,
                    output_tokens: Some(80),
                    total_tokens: Some(480),
                    window_tokens: Some(8000),
                }),
                interaction: None,
                suggestions: vec![],
                documents: if t.input.question.ends_with("请交付示例") {
                    vec!["样例.docx".into(), "损坏.docx".into()]
                } else {
                    vec![]
                },
                state: Finish::Complete,
                answer: answer.into(),
                cursor: (self.mode == HistoryMode::ProviderSession)
                    .then(|| "provider-private-cursor".into()),
            })
        })
    }
}

#[tokio::test]
async fn native_comments_are_previewed_and_applied_once_to_the_selected_case_file() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = hm_core::Store::open(&temp.path().join("workspace.sqlite3")).unwrap();
    store.seed_example(CASE).unwrap();
    let target = hm_core::MaterialTarget {
        case_id: CASE.into(),
        proceeding_id: None,
        parent_id: None,
        stage_id: None,
        record_id: None,
    };
    let bytes = include_bytes!("../../../../../tests/native/fixtures/sample-report.docx");
    let id = store
        .import_reader(&target, "原件.docx", &mut &bytes[..])
        .unwrap();
    let old_path = store.material_path(&id).unwrap();
    let workspace = crate::workspace::WorkspaceCell::new(store, || {});
    let chat = ModelChat::new([
        Arc::new(Fake::new("review-test", HistoryMode::Messages)) as Arc<dyn ModelDriver>
    ])
    .with_history(temp.path().join("history.db"));
    for (q, ok) in [
        ("在原件上写批注", false),
        ("无法匹配的原句", false),
        ("逐条核对并放弃", true),
        ("逐条核对", true),
    ] {
        let mut r = req("review-test", None, q);
        r.display = Some(history::DisplayQuestion {
            question: q.into(),
            refs: vec!["原件.docx".into()],
        });
        r.annotate_material = Some(id.clone());
        let reply = chat
            .send_with_reader(r, &sink, Some(&workspace))
            .await
            .unwrap();
        assert!(reply.documents.is_empty());
        if q == "无法匹配的原句" {
            assert!(reply
                .answer
                .contains("第 1 条批注的引文「这一句不在样案中」"));
        }
        assert_eq!(reply.steps.iter().any(|s| s.edit.is_some()), ok);
        let store = workspace.lock().unwrap();
        assert_eq!(store.material_path(&id).unwrap(), old_path);
        if ok {
            let session = reply.conversation_id.unwrap();
            let restarted = ModelChat::default().with_history(temp.path().join("history.db"));
            if q.ends_with("放弃") {
                chat.history()
                    .unwrap()
                    .reject_word_edit(CASE, &session, 0)
                    .unwrap();
                assert!(restarted
                    .apply_word_edit(&store, CASE, &session, 0, &[0], None)
                    .is_err());
                assert_eq!(store.case_word_bytes(CASE, &id).unwrap(), &bytes[..]);
                assert_eq!(
                    restarted.history().unwrap().turns(&session).unwrap()[0].receipts
                        ["word_rejected"],
                    "rejected"
                );
                continue;
            }
            assert_eq!(
                restarted
                    .apply_word_edit(&store, CASE, &session, 0, &[0], Some("陈 & 吴"))
                    .unwrap(),
                id
            );
            let revised = store.case_word_bytes(CASE, &id).unwrap();
            assert_eq!(
                hm_core::word_comments::read_comments(&revised).unwrap()[0].author,
                "陈 & 吴"
            );
            assert!(restarted
                .apply_word_edit(&store, CASE, &session, 0, &[0], Some("其他署名"))
                .is_err());
            assert_ne!(&revised, &bytes[..]);
            assert!(
                !restarted.history().unwrap().turns(&session).unwrap()[0].receipts["word_edit"]
                    .is_empty()
            );
            assert_eq!(
                restarted
                    .apply_word_edit(&store, CASE, &session, 0, &[0], None)
                    .unwrap(),
                id
            );
            assert_eq!(store.case_word_bytes(CASE, &id).unwrap(), revised);
        }
    }
}
#[tokio::test]
async fn same_case_research_report_and_local_review_keep_their_own_receipts() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = hm_core::Store::open(&temp.path().join("case.db")).unwrap();
    store.seed_example(CASE).unwrap();
    let target = hm_core::MaterialTarget {
        case_id: CASE.into(),
        proceeding_id: None,
        parent_id: None,
        stage_id: None,
        record_id: None,
    };
    let bytes = include_bytes!("../../../../../tests/native/fixtures/sample-report.docx");
    let id = store
        .import_reader(&target, "原件.docx", &mut &bytes[..])
        .unwrap();
    let workspace = crate::workspace::WorkspaceCell::new(store, || {});
    let make = || {
        ModelChat::new([
            Arc::new(Fake::new("review-test", HistoryMode::ProviderSession))
                as Arc<dyn ModelDriver>,
        ])
        .with_history(temp.path().join("task.db"))
    };
    let app = make();
    let question = "请在本案引用的原件逐条核对并加批注";
    let mut input = req("review-test", None, question);
    input.annotate_material = Some(id.clone());
    input.research_first = true;
    input.display = Some(history::DisplayQuestion {
        question: question.into(),
        refs: vec!["原件.docx".into()],
    });
    let reply = app
        .send_with_reader(input, &sink, Some(&workspace))
        .await
        .unwrap();
    assert!(reply.answer.contains("研究结果") && reply.answer.contains("1 条批注待确认"));
    assert_eq!(reply.documents, ["样案报告.docx"]);
    let session = reply.conversation_id.unwrap();
    let app = make();
    let report = app
        .archive_document(&workspace, CASE, &session, 0, "样案报告.docx")
        .await
        .unwrap();
    assert_ne!(report, id);
    let store = workspace.lock().unwrap();
    assert_eq!(store.case_word_bytes(CASE, &id).unwrap(), &bytes[..]);
    assert_eq!(
        app.apply_word_edit(&store, CASE, &session, 0, &[0], None)
            .unwrap(),
        id
    );
    assert_ne!(store.case_word_bytes(CASE, &id).unwrap(), &bytes[..]);
    assert_eq!(store.case_word_bytes(CASE, &report).unwrap(), &bytes[..]);
}
#[tokio::test]
async fn delegated_research_resumes_choices_and_local_review_without_rerunning_the_expert() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = hm_core::Store::open(&dir.path().join("case.db")).unwrap();
    store.seed_example(CASE).unwrap();
    let target = hm_core::MaterialTarget {
        case_id: CASE.into(),
        proceeding_id: None,
        parent_id: None,
        stage_id: None,
        record_id: None,
    };
    let original = include_bytes!("../../../../../tests/native/fixtures/sample-report.docx");
    let material = store
        .import_reader(&target, "原件.docx", &mut &original[..])
        .unwrap();
    let workspace = crate::workspace::WorkspaceCell::new(store, || {});
    let planner = Arc::new(Fake::new("planner", HistoryMode::Messages));
    let expert = Arc::new(Fake::new("expert", HistoryMode::ProviderSession));
    let open = || {
        ModelChat::new([planner.clone() as Arc<dyn ModelDriver>, expert.clone()])
            .with_history(dir.path().join("sessions.db"))
    };
    let display = || history::DisplayQuestion {
        question: "先研究，再批注原件".into(),
        refs: vec!["原件.docx".into()],
    };
    let mut request = req("planner", None, "先研究，再批注原件");
    request.research_provider = Some("expert".into());
    request.annotate_material = Some(material.clone());
    request.display = Some(display());
    let rid = request.request_id.clone();
    expert.configured.store(false, Ordering::SeqCst);
    assert!(
        matches!(open().send_with_reader(request.clone(), &sink, Some(&workspace)).await,
        Err(e) if e.code == "model_research_connection")
    );
    assert!(planner.seen.lock().unwrap().is_empty());
    expert.configured.store(true, Ordering::SeqCst);
    let waiting = open()
        .send_with_reader(request, &sink, Some(&workspace))
        .await
        .unwrap();
    assert_eq!(waiting.state, Finish::Waiting);
    let id = waiting.conversation_id.unwrap();
    let collect = || {
        let mut r = req("planner", Some(id.clone()), "继续");
        r.collect_request_id = Some(rid.clone());
        r.display = Some(display());
        r
    };
    let mut chosen = collect();
    chosen.decision = Some(Decision {
        answer: None,
        id: "er".into(),
        selected: vec![0, 1],
    });
    assert!(
        matches!(open().send_with_reader(chosen, &sink, Some(&workspace)).await,
        Err(e) if e.code == "research_interrupted")
    );
    expert.configured.store(false, Ordering::SeqCst);
    let app = open();
    let wrong_case = Uuid::new_v4().to_string();
    let mut wrong = collect();
    wrong.case_id = wrong_case.clone();
    assert!(app
        .send_with_reader(wrong, &sink, Some(&workspace))
        .await
        .is_err());
    let completed = app
        .send_with_reader(collect(), &sink, Some(&workspace))
        .await
        .unwrap();
    assert_eq!(completed.documents, ["研究交付.docx"]);
    assert!(
        completed.answer.contains("专家引据 Q7") && completed.answer.contains("1 条批注待确认")
    );
    assert_eq!(expert.seen.lock().unwrap().len(), 2);
    let h = app.history().unwrap();
    assert_eq!(h.list_for_owner("local").unwrap()[0].provider, "planner");
    assert!(h.source(&wrong_case, &id, 0, "研究交付.docx").is_err());
    assert!(app
        .archive_document(&workspace, CASE, &id, 0, "研究交付.docx")
        .await
        .is_err());
    expert.configured.store(true, Ordering::SeqCst);
    let report = app
        .archive_document(&workspace, CASE, &id, 0, "研究交付.docx")
        .await
        .unwrap();
    assert_ne!(material, report);
    let store = workspace.lock().unwrap();
    assert_eq!(store.case_word_bytes(CASE, &material).unwrap(), original);
    app.apply_word_edit(&store, CASE, &id, 0, &[0], Some("经办律师"))
        .unwrap();
    let notes =
        hm_core::word_comments::read_comments(&store.case_word_bytes(CASE, &material).unwrap())
            .unwrap();
    assert_eq!(notes[0].text, "依 Q7 核对。");
    assert_eq!(notes[0].author, "经办律师");
    assert_eq!(store.case_word_bytes(CASE, &report).unwrap(), original);
}
#[tokio::test]
async fn agent_edit_is_scoped_persisted_and_only_applied_after_confirmation() {
    use sha2::{Digest, Sha256};
    let temp = tempfile::tempdir().unwrap();
    let mut store = hm_core::Store::open(&temp.path().join("case.db")).unwrap();
    store.seed_example(CASE).unwrap();
    let target = hm_core::MaterialTarget {
        case_id: CASE.into(),
        proceeding_id: None,
        parent_id: None,
        stage_id: None,
        record_id: None,
    };
    let bytes = include_bytes!("../../../../../tests/native/fixtures/sample-report.docx");
    let id = store
        .import_reader(&target, "工作原件.docx", &mut &bytes[..])
        .unwrap();
    let workspace = crate::workspace::WorkspaceCell::new(store, || {});
    let chat = ModelChat::new([
        Arc::new(Fake::new("review-test", HistoryMode::Messages)) as Arc<dyn ModelDriver>
    ])
    .with_history(temp.path().join("history.db"));
    let mut request = req("review-test", None, "替换原句");
    request.edit_material = Some(id.clone());
    request.display = Some(history::DisplayQuestion {
        question: "替换原句".into(),
        refs: vec!["工作原件.docx".into()],
    });
    let result = chat
        .send_with_reader(request, &sink, Some(&workspace))
        .await
        .unwrap();
    let session = result.conversation_id.unwrap();
    assert!(result.documents.is_empty());
    assert!(result.steps.iter().any(|s| s.edit.is_some()));
    let store = workspace.lock().unwrap();
    assert_eq!(store.case_word_bytes(CASE, &id).unwrap(), &bytes[..]);
    assert!(chat
        .apply_word_edit(&store, &Uuid::new_v4().to_string(), &session, 0, &[0], None)
        .is_err());
    assert_eq!(
        chat.apply_word_edit(&store, CASE, &session, 0, &[0], None)
            .unwrap(),
        id
    );
    let changed = store.case_word_bytes(CASE, &id).unwrap();
    let expected = format!("{:x}", Sha256::digest(&changed));
    let saved = chat.history().unwrap().turns(&session).unwrap();
    assert_eq!(saved[0].receipts["word_edit"], expected);
    assert_ne!(changed, &bytes[..]);
    chat.history()
        .unwrap()
        .open()
        .unwrap()
        .execute("UPDATE turns SET receipts='{}'", [])
        .unwrap();
    assert_eq!(
        chat.apply_word_edit(&store, CASE, &session, 0, &[0], None)
            .unwrap(),
        id
    );
    assert_eq!(store.case_word_bytes(CASE, &id).unwrap(), changed);
}
fn req(provider: &str, handle: Option<String>, question: &str) -> Input {
    Input {
        local_files: vec![],
        use_case_notes: false,
        skill: None,
        interactive: false,
        auto_local: false,
        plan_only: false,
        tool_owner: None,
        workspace_read: false,
        wechat: super::WechatIntent::None,
        research_provider: None,
        research_first: false,
        annotate_material: None,
        edit_material: None,
        case_agent: false,
        decision: None,
        display: None,
        provider: provider.into(),
        case_id: CASE.into(),
        request_id: Uuid::new_v4().to_string(),
        queue_revision: None,
        goal: None,
        collect_request_id: None,
        connection: "p".into(),
        conversation_id: handle,
        input: Question {
            question: question.into(),
            files: vec![],
        },
        history: vec![],
    }
}
#[tokio::test]
async fn product_knowledge_is_provider_independent_and_yields_to_full_inputs() {
    for mode in [HistoryMode::Messages, HistoryMode::ProviderSession] {
        let driver = Arc::new(Fake::new("directory", mode));
        let app = ModelChat::new([driver.clone() as Arc<dyn ModelDriver>]);
        let text = "案笺可以做哪些事？";
        let mut input = req("directory", None, text);
        input.case_id = Uuid::nil().to_string();
        app.send(input, &sink).await.unwrap();
        let limit = context::text_limit(mode);
        let full = "x".repeat(limit);
        app.send(req("directory", None, &full), &sink)
            .await
            .unwrap();
        let sent = driver.questions.lock().unwrap();
        assert_eq!(sent.len(), 2);
        assert!(sent[0].ends_with(text));
        assert!(sent[0].contains("案件 → 费用"));
        assert!(sent[0].contains("自动化任务 → 微信提醒"));
        assert!(sent[0].contains("不可调用本机工具"));
        assert!(!sent[0].contains("draft_wechat"));
        assert_eq!(sent[1], full);
    }
}
#[tokio::test]
async fn pending_interaction_survives_restart_is_scoped_and_does_not_resubmit() {
    let dir = tempfile::tempdir().unwrap();
    let fake = Arc::new(Fake::new("interactive", HistoryMode::ProviderSession));
    let make = || {
        ModelChat::new([fake.clone() as Arc<dyn ModelDriver>])
            .with_history(dir.path().join("thread.db"))
    };
    let mut input = req("interactive", None, "choose");
    input.tool_owner = Some("workspace-owner".into());
    input.display = Some(history::DisplayQuestion {
        question: "我的提问".into(),
        refs: vec!["案卷".into()],
    });
    let waiting = make().send(input.clone(), &sink).await.unwrap();
    assert!(fake.questions.lock().unwrap()[0].contains("案笺（Anjian）"));
    let id = waiting.conversation_id.unwrap();
    assert_eq!(waiting.state, Finish::Waiting);
    let app = make();
    let pending = app
        .pending_for_owner(
            CASE.into(),
            "interactive".into(),
            "p".into(),
            Some(&id),
            || Ok("workspace-owner".into()),
        )
        .unwrap()
        .unwrap();
    assert_eq!(pending.text, "我的提问");
    assert!(app
        .pending_for_owner(
            uuid::Uuid::new_v4().to_string(),
            "interactive".into(),
            "p".into(),
            Some(&id),
            || Ok("workspace-owner".into())
        )
        .unwrap()
        .is_none());
    let mut alternate = req("interactive", Some(id.clone()), "second submission");
    alternate.display = input.display.clone();
    assert!(
        matches!(app.send(alternate.clone(),&sink).await,Err(e) if e.code=="model_turn_pending")
    );
    let mut unrelated = alternate.clone();
    unrelated.request_id = Uuid::new_v4().to_string();
    unrelated.conversation_id = None;
    assert!(app.send(unrelated, &sink).await.is_ok());
    alternate.collect_request_id = Some(pending.request_id.clone());
    assert!(app.prepare_interactive(&mut alternate).unwrap());
    alternate.tool_owner = Some("other-owner".into());
    assert!(
        matches!(app.send(alternate.clone(),&sink).await,Err(e) if e.code=="sync_account_changed")
    );
    alternate.tool_owner = input.tool_owner.clone();
    alternate.decision = Some(Decision {
        answer: None,
        id: "expired".into(),
        selected: vec![0],
    });
    assert!(
        matches!(app.send(alternate.clone(),&sink).await,Err(e) if e.code=="model_choice_changed")
    );
    alternate.decision = Some(Decision {
        answer: None,
        id: "form".into(),
        selected: vec![1],
    });
    assert!(
        matches!(app.send(alternate.clone(), &sink).await, Err(e) if e.code == "main_chat_window")
    );
    drop(app);
    let app = make();
    let resumed = app
        .pending_for_owner(
            CASE.into(),
            "interactive".into(),
            "p".into(),
            Some(&id),
            || Ok("workspace-owner".into()),
        )
        .unwrap()
        .unwrap();
    assert!(resumed.interaction.is_none());
    assert_eq!(resumed.choices[0].selected, ["类别"]);
    alternate.request_id = Uuid::new_v4().to_string();
    alternate.decision = None;
    let answer = app.send(alternate.clone(), &sink).await.unwrap();
    assert_eq!(answer.state, Finish::Complete);
    let saved = app.history().unwrap().turns(&id).unwrap();
    assert_eq!(saved.len(), 1);
    assert_eq!(saved[0].question, "我的提问");
    assert_eq!(saved[0].refs, ["案卷"]);
    assert!(saved[0].steps.iter().any(|s| s.detail.contains("类别")));
    alternate.request_id = Uuid::new_v4().to_string();
    assert!(
        matches!(make().send(alternate,&sink).await,Err(e) if e.code=="model_reply_unavailable")
    );
    assert!(make()
        .pending_for_owner(
            CASE.into(),
            "interactive".into(),
            "p".into(),
            Some(&id),
            || Ok("workspace-owner".into())
        )
        .unwrap()
        .is_none());
    assert!(matches!(make().send(input,&sink).await,Err(e) if e.code=="model_request_repeated"));
}

#[tokio::test]
async fn old_submitted_form_is_collected_without_asking_the_user_to_choose_again() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("thread.db");
    let make = || {
        ModelChat::new([
            Arc::new(Fake::new("interactive", HistoryMode::ProviderSession))
                as Arc<dyn ModelDriver>,
        ])
        .with_history(path.clone())
    };
    let mut turn = req("interactive", None, "choose");
    turn.display = Some(history::DisplayQuestion {
        question: "我的提问".into(),
        refs: vec![],
    });
    let waiting = make().send(turn, &sink).await.unwrap();
    let id = waiting.conversation_id.unwrap();
    assert!(waiting.interaction.is_some());
    // Version 1.10.14 kept the old form alongside the provider's submission receipt.
    rusqlite::Connection::open(&path).unwrap().execute(
        "UPDATE assistant_jobs SET data=json_remove(json_set(data,'$.checkpoint','choice-committed'),'$.view.choices') WHERE session_id=?1",
        [&id],
    ).unwrap();
    let app = make();
    let pending = app
        .pending_for_owner(
            CASE.into(),
            "interactive".into(),
            "p".into(),
            Some(&id),
            || Ok("workspace-owner".into()),
        )
        .unwrap()
        .unwrap();
    assert!(pending.interaction.is_none());
    assert!(pending.choices.is_empty());
    let mut collect = req("interactive", Some(id), &pending.text);
    collect.collect_request_id = Some(pending.request_id);
    collect.display = Some(history::DisplayQuestion {
        question: pending.text,
        refs: vec![],
    });
    assert_eq!(
        app.send(collect, &sink).await.unwrap().state,
        Finish::Complete
    );
}

fn sink(_: Event) -> DriverResult<()> {
    Ok(())
}

#[tokio::test]
async fn next_request_matches_the_budget_after_restart_and_does_not_borrow_another_case() {
    let dir = tempfile::tempdir().unwrap();
    let driver = Arc::new(Fake::new("metered", HistoryMode::Messages));
    let make = || {
        ModelChat::new([driver.clone() as Arc<dyn ModelDriver>])
            .with_history(dir.path().join("context.db"))
    };
    let long = "案".repeat(24_000);
    let mut request = req("metered", None, &long);
    request.display = Some(history::DisplayQuestion {
        question: "旧问题".into(),
        refs: vec![],
    });
    let session = make()
        .send(request, &sink)
        .await
        .unwrap()
        .conversation_id
        .unwrap();
    let draft = |case_id: &str| context::ContextDraft {
        plan_only: false,
        local_files: vec![],
        skill: None,
        note_query: String::new(),
        note_owner: None,
        specialized: false,
        case_id: case_id.into(),
        provider: "metered".into(),
        connection: "p".into(),
        conversation_id: Some(session.clone()),
        case_agent: false,
        workspace_read: false,
        wechat: super::WechatIntent::None,
        text_bytes: long.len(),
        files: vec![],
    };
    let app = make();
    let next = app.context_budget(draft(CASE), None).unwrap();
    assert_eq!(
        (next.input_bytes, next.included_turns, next.omitted_turns),
        (
            72000 + agent::capabilities::Scope::default().instructions("").len(),
            0,
            1
        )
    );
    assert_eq!(next.history_bytes, next.summary.as_ref().unwrap().bytes);
    assert_eq!(next.last_model.unwrap().input_tokens, 400);
    assert_eq!(next.last_steps.len(), 1);
    let first = &next.last_steps[0];
    assert_eq!(first.input_bytes, 72000 + next.directory_bytes);
    assert_eq!(first.included_turns, 0);
    assert_eq!(first.usage.as_ref().unwrap().input_tokens, 400);
    assert!(app
        .context_budget(draft(&Uuid::new_v4().to_string()), None)
        .is_err());
    let mut followup = req("metered", Some(session.clone()), &long);
    followup.display = Some(history::DisplayQuestion {
        question: "新问题".into(),
        refs: vec![],
    });
    app.send(followup, &sink).await.unwrap();
    assert_eq!(driver.seen.lock().unwrap().last().unwrap().1, 0);
    assert_eq!(app.history().unwrap().turns(&session).unwrap().len(), 2);
    assert!(app
        .context_budget(draft(&Uuid::new_v4().to_string()), None)
        .is_err());
}

#[tokio::test]
async fn agent_resumes_inside_tool_loop_after_restart_and_archives_only_its_own_case() {
    let temp = tempfile::tempdir().unwrap();
    let db = temp.path().join("agent.sqlite3");
    let mut store = hm_core::Store::open(&temp.path().join("workspace.sqlite3")).unwrap();
    let other = Uuid::new_v4().to_string();
    store.seed_example(CASE).unwrap();
    store.seed_example(&other).unwrap();
    let doc = |case: &str, name: &str, body: &str| {
        store
            .create_text_document(
                hm_core::MaterialTarget {
                    case_id: case.into(),
                    parent_id: None,
                    proceeding_id: None,
                    stage_id: None,
                    record_id: None,
                },
                name,
                body,
            )
            .unwrap()
    };
    let id = doc(CASE, "测试依据.md", "本案回执是青竹。");
    doc(&other, "测试依据-不属于本案.md", "外案");
    let workspace = crate::workspace::WorkspaceCell::new(store, || {});
    let make = || {
        ModelChat::new([
            Arc::new(Fake::new("agent-forms", HistoryMode::ProviderSession))
                as Arc<dyn ModelDriver>,
        ])
        .with_history(db.clone())
    };
    let mut input = req("agent-forms", None, "请核对回执");
    input.case_agent = true;
    input.display = Some(history::DisplayQuestion {
        question: "请核对回执".into(),
        refs: vec![],
    });
    let session = {
        let app = make();
        let first = app
            .send_with_reader(input.clone(), &sink, Some(&workspace))
            .await
            .unwrap();
        assert_eq!(first.state, Finish::Waiting);
        assert_eq!(first.steps.len(), 1);
        first.conversation_id.unwrap()
    };
    let app = make();
    input.conversation_id = Some(session.clone());
    input.collect_request_id = Some(input.request_id.clone());
    input.request_id = Uuid::new_v4().to_string();
    input.case_agent = false; // A restored turn uses the original read scope.
    input.decision = Some(Decision {
        answer: None,
        id: "ask".into(),
        selected: vec![0],
    });
    let reply = app
        .send_with_reader(input, &sink, Some(&workspace))
        .await
        .unwrap();
    assert_eq!(reply.state, Finish::Complete);
    assert_eq!(reply.steps[1].source.as_ref().unwrap().id, id);
    let stored = make();
    let turns = stored.history().unwrap().turns(&session).unwrap();
    assert_eq!(turns.len(), 1);
    assert_eq!(turns[0].question, "请核对回执");
    assert_eq!(
        turns[0].steps[1].source.as_ref().unwrap().quote,
        "本案回执是青竹。"
    );
    let store = workspace.lock().unwrap();
    let transcript = stored.archive_transcript(&store, CASE, &session).unwrap();
    assert!(store
        .read_text_document(&transcript)
        .unwrap()
        .contains("测试依据.md"));
    assert!(stored.archive_transcript(&store, &other, &session).is_err());
}
#[tokio::test]
async fn older_history_can_recover_a_verified_original_once_and_save_a_case_snapshot() {
    let temp = tempfile::tempdir().unwrap();
    let db = temp.path().join("assistant.sqlite3");
    let mut store = hm_core::Store::open(&temp.path().join("workspace.sqlite3")).unwrap();
    store.seed_example(CASE).unwrap();
    let workspace = crate::workspace::WorkspaceCell::new(store, || {});
    let driver = Arc::new(Fake::new("zhihe-main", HistoryMode::ProviderSession));
    let chat = ModelChat::new([driver.clone() as Arc<dyn ModelDriver>]).with_history(db.clone());
    let mut input = req("zhihe-main", None, "请交付示例");
    input.display = Some(history::DisplayQuestion {
        question: input.input.question.clone(),
        refs: vec![],
    });
    let session = chat
        .send(input, &sink)
        .await
        .unwrap()
        .conversation_id
        .unwrap();
    assert!(chat
        .archive_document(&workspace, CASE, &session, 0, "损坏.docx")
        .await
        .is_err());
    let failed = &chat.history().unwrap().turns(&session).unwrap()[0];
    assert_eq!(failed.file_errors["损坏.docx"], "model_document_invalid");
    assert!(failed.transfer_times["损坏.docx"].validate_ms.is_some());
    assert!(failed.transfer_times["损坏.docx"].archive_ms.is_none());
    assert!(!failed.file_ids.contains_key("损坏.docx"));
    let connection = rusqlite::Connection::open(db).unwrap();
    connection.execute("DELETE FROM turn_outputs", []).unwrap();
    connection
        .execute("UPDATE turns SET answer='请查看《样例.docx》。'", [])
        .unwrap();
    assert_eq!(
        chat.history().unwrap().turns(&session).unwrap()[0].documents,
        ["样例.docx"]
    );
    assert!(chat
        .archive_document(&workspace, CASE, &session, 0, "别处.docx")
        .await
        .is_err());
    let id = chat
        .archive_document(&workspace, CASE, &session, 0, "样例.docx")
        .await
        .unwrap();
    driver.configured.store(false, Ordering::SeqCst);
    assert_eq!(
        chat.archive_document(&workspace, CASE, &session, 0, "样例.docx")
            .await
            .unwrap(),
        id
    );
    let turns = chat.history().unwrap().turns(&session).unwrap();
    assert_eq!(turns[0].file_ids.get("样例.docx"), Some(&id));
    assert!(turns[0].transfer_times["样例.docx"].archive_ms.is_some());
    let store = workspace.lock().unwrap();
    let path = store.material_path(&id).unwrap();
    assert_eq!(
        &std::fs::read(path).unwrap()[..],
        include_bytes!("../../../../../tests/native/fixtures/sample-report.docx")
    );
    let transcript = chat.archive_transcript(&store, CASE, &session).unwrap();
    assert_eq!(
        chat.archive_transcript(&store, CASE, &session).unwrap(),
        transcript
    );
    assert!(store
        .read_text_document(&transcript)
        .unwrap()
        .contains("交付文件：样例.docx"));
    assert!(!store
        .materials()
        .unwrap()
        .iter()
        .any(|m| m.name == "损坏.docx"));
}
#[tokio::test]
async fn replay_does_not_submit_to_the_provider_twice() {
    let d = Arc::new(Fake::new("a", HistoryMode::Messages));
    let s = ModelChat::new(vec![d.clone() as Arc<dyn ModelDriver>]);
    for text in ["once", "fail"] {
        let r = req("a", None, text);
        let first = s.send(r.clone(), &sink).await;
        assert_eq!(first.is_ok(), text == "once");
        assert!(matches!(s.send(r, &sink).await, Err(e) if e.code == "model_request_repeated"));
    }
    assert_eq!(d.seen.lock().unwrap().len(), 2);
}
#[tokio::test]
async fn long_conversation_keeps_recent_context_available() {
    let d = Arc::new(Fake::new("a", HistoryMode::Messages));
    let s = ModelChat::new(vec![d.clone() as Arc<dyn ModelDriver>]);
    let mut handle = None;
    for _ in 0..38 {
        handle = s
            .send(req("a", handle, "next"), &sink)
            .await
            .unwrap()
            .conversation_id;
    }
    assert_eq!(d.seen.lock().unwrap().last().unwrap().1, 32);
    let budget = s
        .context_budget(
            context::ContextDraft {
                plan_only: false,
                local_files: vec![],
                skill: None,
                note_query: String::new(),
                note_owner: None,
                specialized: false,
                case_id: CASE.into(),
                provider: "a".into(),
                connection: "p".into(),
                conversation_id: handle,
                case_agent: false,
                workspace_read: false,
                wechat: super::WechatIntent::None,
                text_bytes: 5,
                files: vec![],
            },
            None,
        )
        .unwrap();
    assert_eq!((budget.included_turns, budget.omitted_turns), (32, 6));
    assert_eq!(budget.last_steps[0].included_turns, 32);
    assert_eq!(budget.last_steps[0].omitted_turns, 5);
}
#[tokio::test]
async fn device_history_survives_restart_without_crossing_case_or_connection() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("history.sqlite3");
    let driver = Arc::new(Fake::new("a", HistoryMode::Messages));
    let make =
        || ModelChat::new([driver.clone() as Arc<dyn ModelDriver>]).with_history(path.clone());
    let mut first = req("a", None, "question with approved excerpt");
    first.display = Some(history::DisplayQuestion {
        question: "question".into(),
        refs: vec!["source".into()],
    });
    let id = make()
        .send(first.clone(), &sink)
        .await
        .unwrap()
        .conversation_id
        .unwrap();
    let restarted = make();
    assert_eq!(
        restarted
            .history()
            .unwrap()
            .list_for_owner("local")
            .unwrap()[0]
            .title,
        "question"
    );
    let saved = restarted.history().unwrap().turns(&id).unwrap();
    assert_eq!(saved[0].refs, vec!["source"]);
    assert_eq!(saved[0].question, "question");
    assert!(
        matches!(restarted.send(first.clone(),&sink).await,Err(e) if e.code=="model_request_repeated")
    );
    let mut next = req("a", Some(id), "follow");
    next.display = first.display;
    let mut foreign = next.clone();
    foreign.case_id = Uuid::new_v4().to_string();
    assert!(matches!(restarted.send(foreign,&sink).await,Err(e) if e.code=="model_thread_changed"));
    assert!(restarted.send(next, &sink).await.is_ok());
    assert_eq!(driver.seen.lock().unwrap().last().unwrap().1, 1);
}
#[tokio::test]
async fn two_modes_share_one_use_case_and_do_not_mix_scopes() {
    let a = Arc::new(Fake::new("a", HistoryMode::Messages));
    let b = Arc::new(Fake::new("b", HistoryMode::ProviderSession));
    let drivers: Vec<Arc<dyn ModelDriver>> = vec![a.clone(), b.clone()];
    let service = ModelChat::new(drivers);
    for d in [&a, &b] {
        let first = service
            .send(req(d.id, None, "hello"), &sink)
            .await
            .unwrap()
            .conversation_id
            .unwrap();
        assert_ne!(first, "provider-private-cursor");
        let bad = if d.id == "a" { "b" } else { "a" };
        assert_eq!(
            service
                .send(req(bad, Some(first.clone()), "leak"), &sink)
                .await
                .err()
                .unwrap()
                .code,
            "model_thread_changed"
        );
        let mut foreign = req(d.id, Some(first.clone()), "foreign");
        foreign.case_id = Uuid::new_v4().to_string();
        assert!(service.send(foreign, &sink).await.is_err());
        let out = service
            .send(req(d.id, Some(first.clone()), "follow"), &sink)
            .await
            .unwrap();
        assert_eq!(out.conversation_id, Some(first));
    }
    assert_eq!(*a.seen.lock().unwrap(), vec![(None, 0), (None, 1)]);
    assert_eq!(
        *b.seen.lock().unwrap(),
        vec![(None, 0), (Some("provider-private-cursor".into()), 0)]
    );
}
#[tokio::test]
async fn no_dispatch_without_connection_or_for_unsupported_inputs() {
    let d = Arc::new(Fake::new("site", HistoryMode::ProviderSession));
    let svc = ModelChat::new([d.clone() as Arc<dyn ModelDriver>]);
    d.configured.store(false, Ordering::SeqCst);
    assert!(svc.send(req("site", None, "hello"), &sink).await.is_err());
    svc.connect("site").await.unwrap();
    let mut r = req("site", None, "hello");
    r.input.files.push(FileRef {
        id: "id".into(),
        name: "a".into(),
        mime: "text/plain".into(),
        size: 1,
        digest: "abc".into(),
    });
    assert!(svc.send(r, &sink).await.is_err());
    let mut r = req("site", None, "hello");
    r.connection = "old-profile".into();
    assert!(svc.send(r, &sink).await.is_err());
    let mut r = req("site", None, "hello");
    r.history.push(Past {
        input: Question::default(),
        answer: "foreign".into(),
    });
    assert!(svc.send(r, &sink).await.is_err());
    assert!(d.seen.lock().unwrap().is_empty());
}
#[tokio::test]
async fn cancel_and_reset_are_scoped_and_never_turn_partial_output_into_history() {
    let d = Arc::new(Fake::new("api", HistoryMode::Messages));
    let svc = Arc::new(ModelChat::new([d.clone() as Arc<dyn ModelDriver>]));
    let handle = svc
        .send(req("api", None, "first"), &sink)
        .await
        .unwrap()
        .conversation_id;
    let r = req("api", handle.clone(), "wait");
    let id = r.request_id.clone();
    let other = svc.clone();
    let job = tokio::spawn(async move { other.send(r, &sink).await });
    while d.seen.lock().unwrap().len() < 2 {
        tokio::task::yield_now().await;
    }
    assert!(svc
        .send(req("api", handle.clone(), "overlap"), &sink)
        .await
        .is_err());
    assert!(svc.disconnect("api").await.is_err());
    assert!(svc.cancel(&id).unwrap());
    let stopped = job.await.unwrap().unwrap();
    assert_eq!(stopped.state, Finish::Stopped);
    assert!(!svc.cancel(&id).unwrap());
    svc.send(req("api", handle.clone(), "after"), &sink)
        .await
        .unwrap();
    assert_eq!(d.seen.lock().unwrap().last().unwrap().1, 1);
    svc.reset(CASE, "api", "p").await.unwrap();
    assert!(svc.send(req("api", handle, "old"), &sink).await.is_err());
}
#[tokio::test]
async fn auth_loss_or_failure_does_not_cross_a_new_connection() {
    let d = Arc::new(Fake::new("web", HistoryMode::ProviderSession));
    let svc = ModelChat::new([d.clone() as Arc<dyn ModelDriver>]);
    let handle = svc
        .send(req("web", None, "first"), &sink)
        .await
        .unwrap()
        .conversation_id;
    assert!(svc
        .send(req("web", handle.clone(), "fail"), &sink)
        .await
        .is_err());
    assert!(svc.send(req("web", handle, "retry"), &sink).await.is_err());
    let new = svc
        .send(req("web", None, "new"), &sink)
        .await
        .unwrap()
        .conversation_id;
    svc.disconnect("web").await.unwrap();
    svc.connect("web").await.unwrap();
    assert!(svc.send(req("web", new, "stale"), &sink).await.is_err());
}
