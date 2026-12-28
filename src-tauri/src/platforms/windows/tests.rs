use super::*;
use std::{
    fs::File,
    io::{Read, Write},
    path::PathBuf,
    time::{Duration, Instant},
};

#[test]
fn native_scripts_receive_literal_unicode_and_quotes() {
    let input = serde_json::json!({"text":"案笺 \"收支\" $field"});
    let v = call(
        r#"[Console]::InputEncoding=[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$q=[Console]::In.ReadToEnd()|ConvertFrom-Json
[Console]::Write((@{text=$q.text}|ConvertTo-Json -Compress))"#,
        input.clone(),
        "io_failed",
    )
    .unwrap();
    assert_eq!(v, input)
}
#[test]
fn outlook_requires_consent_without_touching_personal_calendar() {
    let tmp = tempfile::tempdir().unwrap();
    let d = calendar::Outlook(tmp.path().join("consent"));
    let s = d.support().unwrap();
    assert_eq!(
        s.authorization,
        if s.installed {
            Authorization::NotDetermined
        } else {
            Authorization::Unavailable
        }
    );
    assert_eq!(d.targets().unwrap_err().code, "calendar_permission_denied");
}
struct Fixture(PathBuf);
impl Document for Fixture {
    fn name(&self) -> &str {
        self.0.file_name().unwrap().to_str().unwrap()
    }
    fn open(&mut self) -> DriverResult<Box<dyn Read + '_>> {
        Ok(Box::new(File::open(&self.0)?))
    }
}
/// Opt-in QA using synthetic audio only. Never opens a microphone or network.
#[test]
#[ignore = "requires Windows zh-CN recognizer and ANJIAN_TEST_AUDIO fixture"]
fn transcribes_synthetic_audio() {
    let s = speech::Speech;
    assert!(s.support("zh-CN").unwrap().available);
    let mut doc = Fixture(std::env::var_os("ANJIAN_TEST_AUDIO").unwrap().into());
    let job = s.start("test", &mut doc, "zh-CN").unwrap();
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        let v = job.snapshot().unwrap();
        v.validate().unwrap();
        if v.phase == SpeechPhase::Completed {
            assert!(v.has_text());
            assert!(v
                .segments
                .windows(2)
                .all(|a| a[1].start_seconds >= a[0].end_seconds));
            break;
        }
        assert_eq!(v.phase, SpeechPhase::Transcribing, "{:?}", v.error);
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(120))
    }
}
#[test]
fn loopback_ignores_other_routes() {
    use std::net::{TcpListener, TcpStream};
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    l.set_nonblocking(true).unwrap();
    let addr = l.local_addr().unwrap();
    let server = std::thread::spawn(move || identity::receive(l, Duration::from_secs(3)));
    for (path, status) in [
        ("/unrelated", "404 Not Found"),
        ("/auth/callback?code=test", "200 OK"),
    ] {
        let mut s = TcpStream::connect(addr).unwrap();
        write!(s, "GET {path} HTTP/1.1\r\n").unwrap();
        // The callback can arrive in multiple packets after accept.
        std::thread::sleep(Duration::from_millis(140));
        s.write_all(b"Host: 127.0.0.1:47382\r\n\r\n").unwrap();
        let mut response = String::new();
        s.read_to_string(&mut response).unwrap();
        assert!(response.starts_with(&format!("HTTP/1.1 {status}\r\n")));
        assert!(!response.contains("code=test"))
    }
    assert_eq!(
        server.join().unwrap().unwrap(),
        format!("{}?code=test", identity::CALLBACK)
    );
}
#[test]
fn windows_advertises_installed_drivers() {
    let m = manifest();
    for c in [
        hm_runtime::Capability::AccountLogin,
        hm_runtime::Capability::TranscribeAudio,
        hm_runtime::Capability::SystemCalendar,
    ] {
        m.require(c).unwrap();
    }
}
