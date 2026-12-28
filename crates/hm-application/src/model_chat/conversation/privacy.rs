//! Never put recognized credentials in a prompt, a tool request or the
//! visible record. Source documents and the provider's auth channel are
//! separate from the conversational text inspected here.
use crate::model_chat::{err, Event, Input, Question, Sink};
use hm_runtime::platform::DriverResult;
use regex::Regex;
use std::{
    borrow::Cow,
    sync::{LazyLock, Mutex},
};

const MASK: &str = "〔凭据已隐藏〕";
static SECRET: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
    r"(?i)(?:",
    r"(?-u:\b)(?:sk[-_](?:proj-|ant-)?|gh[pousr]_|github_pat_|xox[baprs]-|AIza|AKIA)[A-Za-z0-9_=-]{12,}",
    r"|(?-u:\b)eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}",
    r"|-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\z)",
    r"|(?-u:\b)(?:bearer|basic)[\t ]+[A-Za-z0-9._~+/=-]{6,}",
    r#"|(?-u:\b)(?:set-cookie|cookie|authorization|proxy-authorization)[\t ]*[:：][\t ]*[^〔\r\n\t ]+[^\r\n]*"#,
    r#"|(?:(?-u:\b)(?:[a-z0-9]+[_-])*(?:api[_-]?key|api[_-]?token|token|access[_-]?token|refresh[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|session[_-]?key|private[_-]?key)|(?:密钥|密码|访问令牌|刷新令牌))"#,
    r#"[\\"']*[\t ]*[:：=][\t ]*\\*(?:"(?:\\.|[^"\n\\])+"|'[^'\n]+'|[^〔\s"'\\,，。;；&}{\]\[<>]+)"#,
    r#"|(?:https?|socks5)://[^\s/?#:@]+:[^\s@/]+@"#,
    r")"
)).expect("static credential patterns")
});

pub fn masked(text: &str) -> Option<String> {
    match SECRET.replace_all(text, MASK) {
        Cow::Borrowed(_) => None,
        Cow::Owned(value) => Some(value),
    }
}
pub(in crate::model_chat) fn display(value: String) -> String {
    masked(&value).unwrap_or(value)
}
pub(in crate::model_chat) fn check(text: &str) -> DriverResult<()> {
    if SECRET.is_match(text) {
        Err(err("agent_secret_input"))
    } else {
        Ok(())
    }
}
pub(in crate::model_chat) fn check_question(q: &Question) -> DriverResult<()> {
    check(&q.question)?;
    for f in &q.files {
        check(&f.name)?
    }
    Ok(())
}
pub(in crate::model_chat) fn incoming(request: &Input) -> DriverResult<()> {
    check_question(&request.input)?;
    if let Some(d) = &request.display {
        check(&d.question)?;
        for name in &d.refs {
            check(name)?;
        }
    }
    if let Some(now) = &request.goal {
        check(now)?
    }
    if let Some(answer) = request.decision.as_ref().and_then(|d| d.answer.as_ref()) {
        check(&answer.note)?;
    }
    for prior in &request.history {
        check_question(&prior.input)?;
        check(&prior.answer)?;
    }
    Ok(())
}

// A prefix can arrive in one SSE delta and its value in another. Pause live
// rendering at the prefix and let the complete masked answer replace it.
// Ordinary prose continues to stream without waiting for a line break.
static PREFIX: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
    r"(?i)(?:(?-u:\b)(?:sk[-_]|gh[pousr]_|github_pat_|xox[baprs]-|AIza|AKIA|eyJ|bearer|basic|cookie|set-cookie|authorization|proxy-authorization)",
    r"|-----BEGIN|(?:https?|socks5)://|api[_-]?key|token|secret|passwd|password|session[_-]?key|private[_-]?key|密钥|密码|令牌)"
)).expect("static streaming guard")
});

#[derive(Default)]
pub(in crate::model_chat) struct Stream(Mutex<(String, bool)>);
impl Stream {
    pub fn emit(&self, event: Event, sink: &Sink<'_>) -> DriverResult<()> {
        if let Event::Delta(text) = &event {
            let mut state = self.0.lock().map_err(|_| err("research_interrupted"))?;
            if state.1 {
                return Ok(());
            }
            state.0.push_str(text);
            if PREFIX.is_match(&state.0) {
                state.1 = true;
                state.0.clear();
                return Ok(());
            }
            let keep = state.0.len().saturating_sub(96);
            if keep > 0 {
                let start = state.0.ceil_char_boundary(keep);
                state.0.drain(..start);
            }
        }
        sink(event)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn credentials_are_detected_and_masking_is_idempotent() {
        for (value, raw) in [
            ("误贴 sk-proj-aaaaaaaaaaaa1111 后文", "aaaaaaaaaaaa1111"),
            ("password=\"synthetic credential with space\"", "with space"),
            ("API_KEY=demo_only_239999", "demo_only_239999"),
            ("密钥：这是虚构的测试密钥，收到18万", "这是虚构"),
            ("Authorization: Bearer FAKE_VALUE_79992", "FAKE_VALUE"),
            ("Cookie: demo=k1;other=two", "other=two"),
            (
                "链接 https://test:exampleonly@example.invalid/path",
                "exampleonly",
            ),
            (
                "-----BEGIN PRIVATE KEY-----\nSYNTHETIC12\n-----END PRIVATE KEY-----",
                "SYNTHETIC12",
            ),
            (r#"{"access_token":"fake_access_1234567"}"#, "fake_access"),
            ("ghp_abcdef0123456789", "abcdef0123456789"),
            ("?token=abcdef0123456789&x=1", "abcdef0123456789"),
            ("eyJhdHRyIjoiYSJ9.YW5qaWFu.dGVzdGFhaQ", "YW5qaWFu"),
        ] {
            let hidden = masked(value).expect("fixture must be recognized");
            assert!(!hidden.contains(raw) && hidden.contains(MASK));
            assert!(masked(&hidden).is_none());
            for (i, _) in value.char_indices() {
                let stream = Stream::default();
                let shown = Mutex::new(String::new());
                for chunk in [&value[..i], &value[i..]] {
                    stream
                        .emit(Event::Delta(chunk.into()), &|e| {
                            if let Event::Delta(s) = e {
                                shown.lock().unwrap().push_str(&s)
                            }
                            Ok(())
                        })
                        .unwrap()
                }
                assert!(!shown.lock().unwrap().contains(raw))
            }
        }
        for clean in [
            "三次收款共18万元，其中3万元属于另案。",
            "约定密码由双方保管。",
            "【案号】（2026）苏0102民初12345号",
            "材料 M1，底本 R8ff818819922",
            "普通链接 https://example.invalid/",
            "token 总量为 120。",
        ] {
            assert!(masked(clean).is_none())
        }
    }
}
