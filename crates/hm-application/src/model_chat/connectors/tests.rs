use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};
struct Local(Arc<AtomicUsize>);
impl Driver for Local {
    fn discover(&self, _: &Manifest) -> DriverResult<Catalog> {
        Ok(Catalog {
            server: "records".into(),
            version: "1".into(),
            protocol: "2025-11-25".into(),
            resources: vec![Resource {
                name: "清单".into(),
                uri: "test://a/1".into(),
                mime: None,
            }],
            tools: vec![Tool {
                name: "lookup".into(),
                description: None,
                schema: json!({"type":"object","required":["term"],"properties":{"term":{"type":"string"}},"additionalProperties":false}),
            }],
        })
    }
    fn invoke(
        &self,
        _: &Manifest,
        _: &Catalog,
        op: &Operation,
        verify: &dyn Fn() -> DriverResult<()>,
    ) -> DriverResult<String> {
        if matches!(op, Operation::Call { arguments, .. } if arguments["term"] == "握手失败") {
            return Err(err("agent_connector_unavailable"));
        }
        verify()?;
        self.0.fetch_add(1, Ordering::SeqCst);
        match op {
            Operation::Read { .. } => Ok("参考末行907".into()),
            Operation::Call { arguments, .. } if arguments["term"] == "超时" => {
                Err(err("agent_connector_unavailable"))
            }
            Operation::Call { arguments, .. } if arguments["term"] == "回执缺失" => {
                Err(changed())
            }
            _ => Ok("结果755".into()),
        }
    }
}
fn manifest(version: u32) -> Manifest {
    Manifest {
        id: "case-check".into(),
        name: "核对登记".into(),
        description: "独立验收".into(),
        endpoint: "http://127.0.0.1:29011/mcp".into(),
        version,
    }
}
fn install(n: u32, previous: Option<Base>) -> Action {
    let m = manifest(n);
    Action::Install {
        digest: hash(&m).unwrap(),
        manifest: m,
        previous,
    }
}
fn operation(binding: &Binding, text: &str) -> Action {
    Action::Preview {
        binding: binding.clone(),
        op: Operation::Call {
            name: "lookup".into(),
            arguments: json!({"term":text}),
        },
    }
}
fn permit(base: &Base) -> Action {
    Action::Permit {
        base: base.clone(),
        grant: Grant {
            resource: vec![0],
            tool: vec![0],
        },
        previous: None,
    }
}
fn binding(e: &Extension) -> Binding {
    Binding {
        base: e.base.clone(),
        permit: e.permit.clone().unwrap(),
    }
}

#[test]
fn only_live_reviews_can_cross_the_driver_boundary() {
    let tmp = tempfile::tempdir().unwrap();
    let count = Arc::new(AtomicUsize::new(0));
    let open = || {
        ModelChat::default()
            .with_history(tmp.path().join("history.db"))
            .with_connectors(Local(count.clone()))
    };
    let chat = open();
    let do_it = |action| chat.connectors("a", "case", action, &|| Ok(()));
    let found = do_it(Action::Discover {
        bundle: serde_json::to_string(&[manifest(1)]).unwrap(),
    })
    .unwrap();
    assert_eq!(found.candidates.len(), 1);
    assert!(found.installed.is_empty());
    assert!(do_it(Action::Install {
        manifest: manifest(2),
        digest: found.candidates[0].digest.clone(),
        previous: None
    })
    .is_err());
    let first = do_it(install(1, None)).unwrap().installed.pop().unwrap();
    assert!(!first.enabled && first.grant.is_none());
    assert!(do_it(permit(&first.base)).is_err());
    let second = do_it(Action::Connect { base: first.base })
        .unwrap()
        .installed
        .pop()
        .unwrap();
    assert!(second.enabled && second.grant.is_none());
    let authorized = do_it(permit(&second.base))
        .unwrap()
        .installed
        .pop()
        .unwrap();
    let bound = binding(&authorized);
    assert!(do_it(permit(&second.base)).is_err());
    assert!(chat
        .connectors("b", "case", Action::List, &|| Ok(()))
        .unwrap()
        .installed
        .is_empty());
    assert!(chat
        .connectors("a", "other", operation(&bound, "查询"), &|| Ok(()))
        .is_err());
    let wrong = |args: Value| Action::Preview {
        binding: bound.clone(),
        op: Operation::Call {
            name: "lookup".into(),
            arguments: args,
        },
    };
    for v in [
        json!({}),
        json!({"term":1}),
        json!({"term":"合计","other":"x"}),
        json!({"term":"api_key=not-mine-123456789"}),
    ] {
        assert!(do_it(wrong(v)).is_err())
    }
    let ok = || do_it(operation(&bound, "查询")).unwrap().review.unwrap();
    let mut edited = ok();
    edited.endpoint.push_str("/shadow");
    assert!(do_it(Action::Execute { review: edited }).is_err());
    let mut changed = ok();
    changed.request.op = Operation::Call {
        name: "lookup".into(),
        arguments: json!({"term":"别的资料"}),
    };
    assert!(do_it(Action::Execute { review: changed }).is_err());
    let request = ok();
    let raw = serde_json::to_string(&request).unwrap();
    assert_eq!(count.load(Ordering::SeqCst), 0);
    let result = do_it(Action::Execute { review: request }).unwrap();
    assert_eq!(result.result.as_deref(), Some("结果755"));
    assert!(open()
        .connectors(
            "a",
            "case",
            Action::Execute {
                review: serde_json::from_str(&raw).unwrap()
            },
            &|| Ok(())
        )
        .is_err());
    let wait = do_it(operation(&bound, "超时")).unwrap().review.unwrap();
    let retry = wait.request.clone();
    assert!(do_it(Action::Execute { review: wait }).is_err());
    assert!(do_it(Action::Review { request: retry }).is_err());
    assert_eq!(do_it(Action::List).unwrap().recent[0].state, "unknown");
    for (term, state) in [("握手失败", "blocked"), ("回执缺失", "unknown")] {
        let review = do_it(operation(&bound, term)).unwrap().review.unwrap();
        assert!(do_it(Action::Execute { review }).is_err());
        assert_eq!(do_it(Action::List).unwrap().recent[0].state, state);
    }
    let delayed = ok();
    let revoked = do_it(Action::Revoke { binding: bound }).unwrap();
    assert!(revoked.installed[0].permit.is_none());
    let other = chat
        .connectors("a", "other", permit(&second.base), &|| Ok(()))
        .unwrap();
    let restored = do_it(permit(&second.base)).unwrap();
    assert_eq!(restored.installed[0].grants, 2);
    assert!(do_it(Action::Execute { review: delayed }).is_err());
    let before = do_it(operation(&binding(&restored.installed[0]), "查询"))
        .unwrap()
        .review
        .unwrap();
    assert!(do_it(install(1, Some(second.base.clone()))).is_err());
    let new = do_it(install(2, Some(second.base)))
        .unwrap()
        .installed
        .pop()
        .unwrap();
    assert!(new.grants == 0 && !new.enabled && new.catalog.is_none());
    assert!(do_it(Action::Execute { review: before }).is_err());
    assert!(chat
        .connectors(
            "a",
            "other",
            operation(&binding(&other.installed[0]), "查询"),
            &|| Ok(())
        )
        .is_err());
    let enabled = do_it(Action::Connect { base: new.base })
        .unwrap()
        .installed
        .pop()
        .unwrap();
    do_it(permit(&enabled.base)).unwrap();
    let disabled = do_it(Action::Disable { base: enabled.base })
        .unwrap()
        .installed
        .pop()
        .unwrap();
    assert_eq!(disabled.grants, 0);
    assert!(do_it(Action::Remove {
        base: disabled.base
    })
    .unwrap()
    .installed
    .is_empty());
    assert_eq!(count.load(Ordering::SeqCst), 3);
}
