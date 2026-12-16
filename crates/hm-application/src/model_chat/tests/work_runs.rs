use super::*;
use crate::workspace::WorkspaceCell;
use serde_json::{json, Value};
use tokio::sync::Semaphore;

struct Gated {
    driver: Fake,
    slow: Semaphore,
    fast: Semaphore,
    both: Semaphore,
    inputs: Mutex<Vec<String>>,
}
impl ModelDriver for Gated {
    fn id(&self) -> &'static str {
        "board-test"
    }
    fn capabilities(&self) -> Capabilities {
        self.driver.capabilities()
    }
    fn access(&self) -> Async<'_, Access> {
        self.driver.access()
    }
    fn connect(&self) -> Async<'_, ()> {
        self.driver.connect()
    }
    fn disconnect(&self) -> Async<'_, ()> {
        self.driver.disconnect()
    }
    fn run<'a>(
        &'a self,
        input: Exchange<'a>,
        mut stop: watch::Receiver<bool>,
        events: &'a Sink<'a>,
    ) -> Async<'a, Outcome> {
        Box::pin(async move {
            let text = &input.input.question;
            self.inputs.lock().unwrap().push(text.clone());
            let mut state = Finish::Complete;
            let answer = if text.contains("这次单独问的是") {
                assert!(input.input.files.is_empty() && input.past.is_empty());
                assert!(
                    !text.contains("附件副本317")
                        && !text.contains("补充内容888")
                        && !text.contains("后续消息109")
                );
                assert!(text.contains("照片会保存在哪里"));
                assert_eq!(input.model, Some("local-policy-model"));
                "请区分临时预览与归档。单问末句624"
            } else if text.contains("等待核对清单915") {
                self.both.add_permits(1);
                self.slow.acquire().await.unwrap().forget();
                "清单核对最终结果617"
            } else if text.contains("用户补充（仅供本任务参考") {
                "已完成问询"
            } else if text.contains("用户补充：") {
                assert!(input.input.files.is_empty() && input.past.is_empty());
                assert!(
                    text.contains("检查点事实728")
                        && !text.contains("后续消息109")
                        && !text.contains("附件副本317")
                );
                assert_eq!(input.model, Some("local-policy-model"));
                if text.contains("任务：核金额") || text.contains("任务：查出处") {
                    let first = text.contains("任务：核金额");
                    let gate = if first { &self.slow } else { &self.fast };
                    self.both.add_permits(1);
                    tokio::select! {
                        ready=gate.acquire()=>ready.unwrap().forget(),
                        _=stop.changed()=>state=Finish::Stopped,
                    }
                    if first {
                        "本案十五万681"
                    } else {
                        "出处为第八页525"
                    }
                } else if text.contains("任务：汇总") {
                    assert!(text.contains("本案十五万681") && text.contains("出处为第八页525"));
                    "核对完成912"
                } else if text.contains("任务：截断") {
                    state = Finish::Length;
                    "半句"
                } else if text.contains("任务：待提问") {
                    r#"{"tool":"extension","name":"user.ask","input":{"prompt":"先看哪项？","options":["时间","金额"],"multiple":false}}"#
                } else {
                    "附加任务完成"
                }
            } else {
                "收到"
            };
            if state != Finish::Stopped {
                events(Event::Delta(answer.into()))?;
            }
            Ok(Outcome {
                usage: None,
                interaction: None,
                suggestions: vec![],
                documents: vec![],
                state,
                answer: answer.into(),
                cursor: None,
            })
        })
    }
}
struct Fixture {
    _dir: tempfile::TempDir,
    app: ModelChat,
    driver: Arc<Gated>,
    reader: WorkspaceCell,
    parent: String,
    point: String,
}
fn plan() -> Value {
    json!({"name":"交叉核查","members":[{"name":"甲","role":"核查金额"},{"name":"乙","role":"核对凭证"}],
        "steps":[{"task":"核金额","member":0,"after":[],"hold":false},{"task":"查出处","member":1,"after":[],"hold":false},
        {"task":"汇总","member":0,"after":[0,1],"hold":false}]})
}
impl Fixture {
    async fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let mut db = hm_core::Store::open(&dir.path().join("cases.db")).unwrap();
        db.seed_example(CASE).unwrap();
        let reader = WorkspaceCell::new(db, || {});
        let driver = Arc::new(Gated {
            driver: Fake::new("policy-test", HistoryMode::Messages),
            slow: Semaphore::new(0),
            fast: Semaphore::new(0),
            both: Semaphore::new(0),
            inputs: Default::default(),
        });
        let app = ModelChat::new([driver.clone() as Arc<dyn ModelDriver>])
            .with_history(dir.path().join("history.db"));
        let mut t = req("board-test", None, "检查点事实728 附件副本317");
        t.display = Some(history::DisplayQuestion {
            question: "检查点事实728".into(),
            refs: vec![],
        });
        t.tool_owner = Some("local".into());
        let point = t.request_id.clone();
        let parent = app.send(t, &sink).await.unwrap().conversation_id.unwrap();
        let f = Self {
            _dir: dir,
            driver,
            reader,
            app,
            parent,
            point,
        };
        f.message("后续消息109").await;
        f
    }
    async fn message(&self, s: &str) {
        let mut t = req("board-test", Some(self.parent.clone()), s);
        t.display = Some(history::DisplayQuestion {
            question: s.into(),
            refs: vec![],
        });
        t.tool_owner = Some("local".into());
        self.app.send(t, &sink).await.unwrap();
    }
    async fn action(&self, a: Value) -> DriverResult<(Value, Option<board::Work>)> {
        let (p, w) = self
            .app
            .board(
                "local",
                CASE,
                "board-test",
                "p",
                &self.parent,
                serde_json::from_value(a).unwrap(),
            )
            .await?;
        Ok((serde_json::to_value(p).unwrap(), w))
    }
    async fn preview(&self) -> Value {
        let v = self
            .action(json!({"type":"preview","request":self.point}))
            .await
            .unwrap()
            .0;
        assert_eq!(v["preview"]["count"], 1);
        v["preview"]["selection"].clone()
    }
    async fn start(&self, p: Value) -> (Value, board::Work) {
        let a = json!({"type":"start","plan":p,"model":"local-policy-model","selection":self.preview().await});
        let (v, w) = self.action(a.clone()).await.unwrap();
        assert!(self.action(a).await.is_err());
        (v["runs"][0].clone(), w.unwrap())
    }
    async fn status(&self) -> Value {
        self.action(json!({"type":"status"})).await.unwrap().0["runs"][0].clone()
    }
    async fn update(&self, run: &Value, change: Value) -> (Value, Option<board::Work>) {
        let (p, w) = self
            .action(json!({"type":"update","base":run["base"],"change":change}))
            .await
            .unwrap();
        (p["runs"][0].clone(), w)
    }
    async fn drive(&self, w: &board::Work) {
        self.app
            .drive_work(w, &self.reader, &|| Ok(()))
            .await
            .unwrap()
    }
}
#[tokio::test]
async fn parallel_checkpoints_completion_and_cancel() {
    for cancel in [false, true] {
        let f = Fixture::new().await;
        let (_, w) = f.start(plan()).await;
        let monitor = async {
            f.driver.both.acquire_many(2).await.unwrap().forget();
            f.message("前台继续处理").await;
            let status = f.status().await;
            assert_eq!(status["items"][0]["phase"], "running");
            assert_eq!(status["items"][1]["phase"], "running");
            f.driver.fast.add_permits(1);
            loop {
                if f.status().await["items"][1]["phase"] == "complete" {
                    break;
                }
                tokio::task::yield_now().await;
            }
            let status = f.status().await;
            assert_eq!(status["items"][2]["phase"], "queued");
            if cancel {
                f.update(&status, json!({"type":"stop","index":0})).await;
            } else {
                f.driver.slow.add_permits(1)
            }
        };
        tokio::time::timeout(std::time::Duration::from_secs(12), async {
            tokio::join!(f.drive(&w), f.drive(&w), monitor);
        })
        .await
        .unwrap();
        let status = f.status().await;
        assert_eq!(
            status["items"][0]["phase"],
            if cancel { "stopped" } else { "complete" }
        );
        assert_eq!(
            status["items"][2]["phase"],
            if cancel { "queued" } else { "complete" }
        );
        assert_ne!(status["items"][0]["session"], status["items"][1]["session"]);
        f.drive(&w).await;
        let seen = f.driver.inputs.lock().unwrap();
        assert_eq!(
            seen.iter().filter(|s| s.contains("任务：汇总")).count(),
            if cancel { 0 } else { 1 }
        );
    }
}

#[tokio::test]
async fn held_steps_versioned_members_scopes_and_truncation() {
    let f = Fixture::new().await;
    let mut p = plan();
    for invalid in [json!([0]), json!([1]), json!([2]), json!([0, 0])] {
        p["steps"][0]["after"] = invalid;
        assert!(f.action(json!({"type":"save","plan":p})).await.is_err());
    }
    p["steps"] = json!([{"task":"截断","member":0,"after":[],"hold":true},{"task":"不应执行","member":0,"after":[0],"hold":false}]);
    let mut team = p.clone();
    team["steps"] = json!([]);
    let saved = f
        .action(json!({"type":"save","plan":team}))
        .await
        .unwrap()
        .0["saved"][0]
        .clone();
    let saved2 = f
        .action(json!({"type":"save","plan":p,"base":saved["base"]}))
        .await
        .unwrap()
        .0;
    assert_eq!(saved2["saved"][0]["plan"], p);
    assert!(f
        .action(json!({"type":"remove","base":saved["base"]}))
        .await
        .is_err());
    let (s, w) = f.start(p).await;
    f.drive(&w).await;
    let (s1, _) = f
        .update(&s, json!({"type":"assign","index":0,"member":1}))
        .await;
    assert!(f
        .action(json!({"type":"update","base":s["base"],"change":{"type":"release","index":0}}))
        .await
        .is_err());
    let (s2, _) = f
        .update(
            &s1,
            json!({"type":"message","index":0,"body":"保留末段605"}),
        )
        .await;
    let (s3, _) = f.update(&s2, json!({"type":"pause"})).await;
    let (s4, not_yet) = f.update(&s3, json!({"type":"release","index":0})).await;
    assert!(not_yet.is_none());
    f.drive(&w).await;
    assert_eq!(f.driver.inputs.lock().unwrap().len(), 2);
    let (_, resume) = f.update(&s4, json!({"type":"resume"})).await;
    f.drive(&resume.unwrap()).await;
    let status = f.status().await;
    assert_eq!(status["items"][0]["phase"], "truncated");
    assert_eq!(status["items"][1]["phase"], "queued");
    let text = f.driver.inputs.lock().unwrap().last().unwrap().clone();
    assert!(text.contains("保留末段605") && text.contains("职责：核对凭证"));
    assert!(f
        .app
        .board(
            "wrong",
            CASE,
            "board-test",
            "p",
            &f.parent,
            board::Action::Status { before: None }
        )
        .await
        .is_err());
    assert!(f
        .app
        .board(
            "local",
            "other-case",
            "board-test",
            "p",
            &f.parent,
            board::Action::Status { before: None }
        )
        .await
        .is_err());
    f.update(&status, json!({"type":"stopAll"})).await;
    f.action(json!({"type":"remove","base":saved2["saved"][0]["base"]}))
        .await
        .unwrap();
    assert_eq!(f.status().await["items"][1]["phase"], "stopped");
}

#[tokio::test]
async fn waiting_recovers_only_original_request_after_restart() {
    let mut f = Fixture::new().await;
    let mut p = plan();
    p["steps"] = json!([{"task":"待提问","member":0,"after":[],"hold":false},{"task":"复核","member":1,"after":[0],"hold":false}]);
    let (_, w) = f.start(p).await;
    f.drive(&w).await;
    let waiting = f.status().await;
    assert_eq!(waiting["items"][0]["phase"], "waiting", "{waiting}");
    let id = waiting["items"][0]["session"].as_str().unwrap().to_owned();
    f.app = ModelChat::new([f.driver.clone() as Arc<dyn ModelDriver>])
        .with_history(f._dir.path().join("history.db"));
    f.drive(&w).await;
    assert_eq!(f.driver.inputs.lock().unwrap().len(), 3);
    let pending = f
        .app
        .pending_for_owner(
            CASE.into(),
            "board-test".into(),
            "p".into(),
            Some(&id),
            || Ok("local".into()),
        )
        .unwrap()
        .unwrap();
    assert_eq!(pending.request_id, waiting["items"][0]["request"]);
    let mut t = req("board-test", Some(id.clone()), "继续");
    t.display = Some(history::DisplayQuestion {
        question: pending.text,
        refs: vec![],
    });
    t.collect_request_id = Some(pending.request_id);
    t.decision = Some(Decision {
        id: pending.interaction.unwrap().id,
        selected: vec![0],
        answer: Some(UserAnswer {
            note: "核时间".into(),
            skip: false,
        }),
    });
    t.tool_owner = Some("local".into());
    assert_eq!(
        f.app
            .send_with_reader(t, &sink, Some(&f.reader))
            .await
            .unwrap()
            .state,
        Finish::Complete
    );
    let status = f.status().await;
    assert_eq!(status["items"][0]["phase"], "complete");
    assert_eq!(status["items"][0]["session"], id);
    let (_, resume) = f.update(&status, json!({"type":"resume"})).await;
    f.drive(&resume.unwrap()).await;
    assert_eq!(f.status().await["items"][1]["phase"], "complete");
    assert_eq!(f.driver.inputs.lock().unwrap().len(), 5);
}

#[tokio::test]
async fn offer_and_budget_match_only_when_current_session_has_jobs() {
    let f = Fixture::new().await;
    let question = "查询办理进度";
    for active in [false, true] {
        if active {
            f.start(plan()).await;
        }
        let draft = context::ContextDraft {
            plan_only: false,
            note_owner: Some("local".into()),
            note_query: question.into(),
            local_files: vec![],
            skill: None,
            specialized: false,
            case_id: CASE.into(),
            provider: "board-test".into(),
            connection: "p".into(),
            conversation_id: Some(f.parent.clone()),
            case_agent: false,
            workspace_read: false,
            wechat: WechatIntent::None,
            text_bytes: question.len(),
            files: vec![],
        };
        let budget = f.app.context_budget(draft, Some(&f.reader)).unwrap();
        let mut t = req("board-test", Some(f.parent.clone()), question);
        t.display = Some(history::DisplayQuestion {
            question: question.into(),
            refs: vec![],
        });
        t.tool_owner = Some("local".into());
        t.interactive = true;
        f.app
            .send_with_reader(t, &sink, Some(&f.reader))
            .await
            .unwrap();
        let text = f.driver.inputs.lock().unwrap().last().unwrap().clone();
        assert_eq!(text.contains("work.results"), active);
        assert_eq!(budget.input_bytes, text.len());
    }
}

#[tokio::test]
async fn paired_clients_receive_only_one_run_and_cannot_replay_or_expand_rights() {
    use board::links::*;
    let f = Fixture::new().await;
    let (run, _) = f.start(plan()).await;
    let (other, _) = f.start(plan()).await;
    let host = |r: &Value, a: Value| {
        let addr = json!({"provider":"board-test","caseId":CASE,"session":f.parent,"connection":"p","run":r["base"]["id"]});
        f.app
            .companion_host(
                "local",
                serde_json::from_value(addr).unwrap(),
                serde_json::from_value(a).unwrap(),
            )
            .map(|r| serde_json::to_value(r).unwrap())
    };
    let request = |v: Value| {
        f.app
            .companion_request(&serde_json::from_value(v).unwrap(), |owner, case| {
                assert_eq!((owner, case), ("local", CASE));
                Ok(())
            })
            .map(|r| serde_json::to_value(r).unwrap())
    };
    assert!(!f.app.companions_active().unwrap());
    assert!(
        serde_json::from_value::<Request>(json!({"type":"stop","token":"a","revision":"b"}))
            .is_err()
    );
    assert!(
        serde_json::from_value::<Request>(json!({"type":"watch","token":"a","run":"another"}))
            .is_err()
    );
    let pair = |control: bool| {
        let invite = host(
            &run,
            json!({"type":"invite","version":run["base"]["version"]}),
        )
        .unwrap();
        assert!(f.app.companions_active().unwrap());
        let exchange = json!({"type":"pair","code":invite["code"],"name":"第二客户端"});
        let issued = request(exchange.clone()).unwrap();
        assert!(request(exchange).is_err());
        let token = issued["token"].clone();
        let watch = json!({"type":"watch","token":token});
        let pending = request(watch.clone()).unwrap();
        assert_eq!(pending, json!({"type":"pending"}));
        let panel = host(&run, json!({"type":"list"})).unwrap();
        assert!(panel["code"].is_null());
        let id = panel["devices"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["state"] == "waiting")
            .unwrap()["id"]
            .clone();
        let accept =
            json!({"type":"approve","id":id,"challenge":issued["challenge"],"control":control});
        assert!(host(&other, accept.clone()).is_err());
        assert!(host(
            &run,
            json!({"type":"approve","id":id,"challenge":"","control":true})
        )
        .is_err());
        host(&run, accept.clone()).unwrap();
        assert!(host(&run, accept).is_err());
        let event = request(watch).unwrap();
        for private in [
            "检查点事实",
            "核查金额",
            "核对凭证",
            "board-test",
            "第二客户端",
            "交叉核查",
            run["base"]["id"].as_str().unwrap(),
            CASE,
            &f.parent,
        ] {
            assert!(!event.to_string().contains(private));
        }
        let state = &event["snapshot"];
        assert_eq!(state["phases"], json!(["queued", "queued", "queued"]));
        assert_eq!(state["control"], control);
        let version = state["revision"].clone();
        assert_eq!(
            request(json!({"type":"watch","token":token,"after":version})).unwrap()["type"],
            "unchanged"
        );
        (token, version, id)
    };
    let (read, version, id) = pair(false);
    assert!(request(json!({"type":"pause","token":read,"revision":version})).is_err());
    let (token, revision, _) = pair(true);
    let change = json!({"type":"pause","token":token,"revision":revision});
    let next = request(change.clone()).unwrap();
    assert_eq!(next["snapshot"]["paused"], true);
    assert!(request(change).is_err());
    let state = request(json!({"type":"watch","token":read,"after":version})).unwrap();
    assert_eq!(state["snapshot"]["paused"], true);
    assert!(host(&other, json!({"type":"revoke","id":id})).is_err());
    host(&run, json!({"type":"revoke","id":id})).unwrap();
    assert!(request(json!({"type":"watch","token":read})).is_err());
    let stopped = request(
        json!({"type":"stop","token":token,"revision":next["snapshot"]["revision"],"index":1}),
    )
    .unwrap();
    assert_eq!(
        stopped["snapshot"]["phases"],
        json!(["queued", "stopped", "queued"])
    );
    assert_eq!(f.status().await["paused"], false);
    assert!(f
        .app
        .companion_request(
            &serde_json::from_value(json!({"type":"watch","token":token})).unwrap(),
            |_, _| Err(super::super::err("sync_account_changed"))
        )
        .is_err());
    assert!(!f.app.companions_active().unwrap());
    assert!(request(json!({"type":"watch","token":token})).is_err());
}

#[tokio::test]
async fn side_question_is_independent_of_running_turn_and_bound_to_exact_snapshot() {
    for include in [false, true] {
        let f = Fixture::new().await;
        let mut task = req(
            "board-test",
            Some(f.parent.clone()),
            "等待核对清单915 补充内容888",
        );
        task.interactive = true;
        task.display = Some(history::DisplayQuestion {
            question: "等待核对清单915".into(),
            refs: vec!["附件副本317".into()],
        });
        task.tool_owner = Some("local".into());
        let request = task.request_id.clone();
        let side = async {
            f.driver.both.acquire().await.unwrap().forget();
            let preview = json!({"type":"previewAside","request":request});
            let state = f.action(preview.clone()).await.unwrap().0;
            assert_eq!(state["preview"]["body"], "等待核对清单915");
            let ask = json!({"type":"askAside","question":"照片会保存在哪里","include":include,"model":state["model"],"selection":state["preview"]["selection"]});
            for (key, value) in [
                ("question", json!("")),
                ("model", json!("changed")),
                ("question", json!("x".repeat(1601))),
            ] {
                let mut wrong = ask.clone();
                wrong[key] = value;
                assert!(f.action(wrong).await.is_err());
            }
            let mut wrong = ask.clone();
            wrong["selection"]["digest"] = json!("changed");
            assert!(f.action(wrong).await.is_err());
            let (status, w) = f.action(ask.clone()).await.unwrap();
            assert_eq!(status["runs"][0]["aside"]["include"], include);
            assert!(f.action(ask.clone()).await.is_err());
            assert!(f.action(json!({"type":"update","base":status["runs"][0]["base"],"change":{"type":"message","index":0,"body":"变更原话"}})).await.is_err());
            let w = w.unwrap();
            if !include {
                f.drive(&w).await;
                assert_eq!(f.status().await["items"][0]["phase"], "complete");
                // The parent is still collecting its first exchange.
                assert!(f.action(preview.clone()).await.is_ok());
                assert!(f.action(ask.clone()).await.is_err());
            }
            f.driver.slow.add_permits(1);
            (w, ask, preview)
        };
        let (result, (w, ask, preview)) =
            tokio::time::timeout(std::time::Duration::from_secs(12), async {
                tokio::join!(f.app.send_with_reader(task, &sink, Some(&f.reader)), side)
            })
            .await
            .unwrap();
        let result = result.unwrap();
        assert_eq!(result.answer, "清单核对最终结果617");
        assert_eq!(result.conversation_id.as_ref(), Some(&f.parent));
        assert!(f.action(preview).await.is_err());
        assert!(f.action(ask).await.is_err());
        // The parent may have been committed between enqueue and claim.
        f.drive(&w).await;
        f.drive(&w).await;
        let row = f.status().await;
        assert_eq!(row["items"][0]["phase"], "complete");
        assert_ne!(row["items"][0]["session"], f.parent);
        let read = json!({"type":"readAside","base":row["base"]});
        let reply = f.action(read.clone()).await.unwrap().0["answer"].clone();
        assert_eq!(reply["request"], row["items"][0]["request"]);
        assert_eq!(reply["text"], "请区分临时预览与归档。单问末句624");
        let mut wrong = read;
        wrong["base"]["version"] = json!("stale");
        assert!(f.action(wrong).await.is_err());
        let inputs = f.driver.inputs.lock().unwrap();
        let questions = inputs
            .iter()
            .filter(|v| v.contains("这次单独问的是"))
            .collect::<Vec<_>>();
        assert_eq!(questions.len(), 1);
        assert_eq!(questions[0].contains("等待核对清单915"), include);
        assert_eq!(
            inputs.iter().filter(|v| v.contains("补充内容888")).count(),
            1
        );
    }
}
