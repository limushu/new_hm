use super::*;
use std::{io::Write, net::TcpListener};
#[test]
fn research_session_negotiates_discovers_and_dispatches_only_on_call() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}/mcp", listener.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        for expected in [
            "initialize",
            "notifications/initialized",
            "tools/list",
            "tools/call",
        ] {
            let (mut stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(&stream);
            let mut headers = String::new();
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" {
                    break;
                }
                headers += &line;
            }
            let lower = headers.to_ascii_lowercase();
            assert!(lower.contains("authorization: bearer test-token"));
            if expected != "initialize" {
                assert!(lower.contains("mcp-session-id: test-session"));
                assert!(lower.contains("mcp-protocol-version: 2025-06-18"))
            }
            let len = lower
                .lines()
                .find_map(|l| l.strip_prefix("content-length: "))
                .unwrap()
                .parse()
                .unwrap();
            let mut body = vec![0; len];
            reader.read_exact(&mut body).unwrap();
            let body: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(body["method"], expected);
            if expected != "tools/call" {
                assert!(!body.to_string().contains("sample question"))
            }
            let output = match expected {
                "initialize" => json!({"protocolVersion":"2025-06-18","capabilities":{"tools":{}}}),
                "tools/list" => {
                    json!({"tools":[{"name":"dispatch","inputSchema":{"type":"object","properties":{"question":{"type":"string"}}}}]})
                }
                "tools/call" => {
                    assert_eq!(body["params"]["arguments"]["question"], "sample question");
                    json!({"content":[{"type":"text","text":"sample answer"}]})
                }
                _ => {
                    stream.write_all(b"HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
                    continue;
                }
            };
            let result = json!({"jsonrpc":"2.0","id":body["id"],"result":output}).to_string();
            write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nMcp-Session-Id: test-session\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",result.len(),result).unwrap();
        }
    });
    let mut session = Session::handshake(ConnectionConfig {
        endpoint,
        token: "test-token".into(),
    })
    .unwrap();
    let c = session.catalog();
    assert_eq!(c.tools[0].name, "dispatch");
    assert!(session.call("stale", "dispatch", json!({})).is_err());
    assert_eq!(
        session
            .call(
                &c.connection,
                "dispatch",
                json!({"question":"sample question"})
            )
            .unwrap(),
        "sample answer"
    );
    server.join().unwrap();
}
