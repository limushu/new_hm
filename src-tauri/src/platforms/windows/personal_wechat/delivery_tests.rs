use super::*;
use hm_application::automations::ScheduledTasks;
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};

fn request(stream: &TcpStream) -> (String, Value) {
    let mut reader = BufReader::new(stream);
    let mut headers = String::new();
    loop {
        let mut line = String::new();
        assert!(reader.read_line(&mut line).unwrap() > 0);
        if line == "\r\n" {
            break;
        }
        headers.push_str(&line);
    }
    let headers = headers.to_ascii_lowercase();
    assert!(headers.contains("authorization: bearer fixture-token\r\n"));
    let size: usize = headers
        .lines()
        .find_map(|s| s.strip_prefix("content-length: "))
        .unwrap()
        .parse()
        .unwrap();
    let mut bytes = vec![0; size];
    reader.read_exact(&mut bytes).unwrap();
    (
        headers.lines().next().unwrap().into(),
        serde_json::from_slice(&bytes).unwrap(),
    )
}

#[test]
fn personal_wechat_sends_authorized_counts_and_confirmed_drafts_once_each() {
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let origin = format!("http://{}", server.local_addr().unwrap());
    let transport = std::thread::spawn(move || {
        for (path, response) in [
            (
                "getupdates",
                json!({"msgs":[{"message_type":1,"from_user_id":"owner","to_user_id":"bot","context_token":"own-context"},{"message_type":1,"from_user_id":"stranger","context_token":"other-context"}],"get_updates_buf":"next"}),
            ),
            ("sendmessage", json!({"message_id":"7712345678901234567"})),
            ("sendmessage", json!({"ret":0})),
        ] {
            let (mut stream, _) = server.accept().unwrap();
            let (line, body) = request(&stream);
            assert_eq!(line, format!("post /ilink/bot/{path} http/1.1"));
            if path == "sendmessage" {
                let msg = &body["msg"];
                assert_eq!(msg["to_user_id"], "owner");
                assert_eq!(msg["context_token"], "own-context");
                if response.get("ret").is_some() {
                    assert_eq!(msg["client_id"], "draft-fixture");
                    assert_eq!(
                        msg["item_list"][0]["text_item"]["text"],
                        "早安！今天核对示例借条。"
                    );
                } else {
                    assert_eq!(
                    msg["item_list"][0]["text_item"]["text"],
                    "案笺每日待办 · 2026-12-14\n逾期 0 项，今天 1 项，以后 0 项，未定日期 0 项。"
                );
                }
                assert!(!body.to_string().contains("private"));
            }
            let body = response.to_string();
            write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body).unwrap();
        }
    });

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("schedule.db");
    let mut tasks = ScheduledTasks::open(&path).unwrap();
    let binding = Uuid::new_v4();
    let key = binding.to_string();
    let driver = Wechat::new(Vault(dir.path().join("vault")));
    driver
        .save(
            &key,
            &Session {
                token: "fixture-token".into(),
                peer: "owner".into(),
                bot: "bot".into(),
                origin,
                cursor: String::new(),
                context: None,
                reconnect: false,
            },
        )
        .unwrap();
    tasks.pair_inbox("local", binding).unwrap();
    tasks.authorize_inbox("local", &key, true, None).unwrap();
    tasks.configure(true, "08:00").unwrap();
    let now = chrono::NaiveDate::from_ymd_opt(2026, 12, 14)
        .unwrap()
        .and_hms_opt(8, 0, 0)
        .unwrap();
    let day = now.date().to_string();
    let task = hm_core::Task {
        id: "private-task".into(),
        case_id: "private-case".into(),
        title: "private title".into(),
        due_date: Some(day.clone()),
        completed: false,
    };
    tasks
        .run_for_owner(now, false, Some("local"), || {
            Ok(vec![(task, "private case".into())])
        })
        .unwrap();
    assert!(tasks
        .claim_personal("local", &day, driver.active(&key).unwrap())
        .unwrap()
        .is_none());
    assert!(driver.refresh(&key).unwrap());
    tasks.activate_inbox(&key, &day).unwrap();
    drop(tasks);
    drop(driver);

    let driver = Wechat::new(Vault(dir.path().join("vault")));
    let mut tasks = ScheduledTasks::open(&path).unwrap();
    tasks.recover_personal().unwrap();
    let job = tasks
        .claim_personal("local", &day, driver.active(&key).unwrap())
        .unwrap()
        .unwrap();
    let permit = tasks
        .begin_personal_send(&job, "local", &day)
        .unwrap()
        .unwrap();
    tasks
        .finish_personal(&job.id, &permit.send(&driver))
        .unwrap();
    assert_eq!(tasks.personal_receipts(&key).unwrap()[0].state, "accepted");
    assert!(tasks.claim_personal("local", &day, true).unwrap().is_none());
    let draft = "draft-fixture";
    tasks.register_message_draft("local", draft).unwrap();
    use hm_application::automations::personal::Dispatch;
    let text = "早安！今天核对示例借条。";
    let Dispatch::Ready(permit) = tasks.authorize_message("local", draft, &key, text).unwrap()
    else {
        panic!("missing send permit")
    };
    let receipt = permit.send(&driver);
    assert_eq!(receipt, SendResult::Accepted);
    tasks.finish_message("local", draft, &receipt).unwrap();
    assert!(
        matches!(tasks.authorize_message("local",draft,&key,text).unwrap(),Dispatch::Existing(status) if status=="accepted")
    );
    transport.join().unwrap();
}
