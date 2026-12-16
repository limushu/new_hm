//! Tokenize inert text only. No browser, subresource requests, DOM or script execution.
use super::*;
use html5ever::tokenizer::{
    states::{Rawtext, ScriptData},
    BufferQueue, StartTag, Token, TokenSink, TokenSinkResult, Tokenizer,
};
use std::cell::RefCell;

#[derive(Default)]
struct State {
    hidden: Vec<String>,
    plain: String,
    invalid: bool,
}
struct Sink(RefCell<State>);
impl TokenSink for Sink {
    type Handle = ();
    fn process_token(&self, t: Token, _: u64) -> TokenSinkResult<()> {
        let mut s = self.0.borrow_mut();
        if s.invalid {
            return TokenSinkResult::Continue;
        }
        match t {
            Token::TagToken(tag) => {
                let name = tag.name.as_ref();
                let open = tag.kind == StartTag;
                let block = matches!(
                    name,
                    "h1" | "h2"
                        | "h3"
                        | "h4"
                        | "h5"
                        | "h6"
                        | "p"
                        | "li"
                        | "br"
                        | "div"
                        | "section"
                        | "tr"
                        | "article"
                        | "hr"
                );
                if block {
                    s.plain.push('\n')
                } else if matches!(name, "td" | "th") {
                    s.plain.push(' ')
                }
                let void = matches!(
                    name,
                    "area"
                        | "base"
                        | "br"
                        | "col"
                        | "embed"
                        | "hr"
                        | "img"
                        | "input"
                        | "link"
                        | "meta"
                        | "param"
                        | "source"
                        | "track"
                        | "wbr"
                );
                if open && !void {
                    let suppressed = matches!(
                        name,
                        "script"
                            | "style"
                            | "iframe"
                            | "template"
                            | "noscript"
                            | "svg"
                            | "object"
                            | "textarea"
                            | "select"
                            | "button"
                            | "form"
                            | "canvas"
                            | "nav"
                            | "aside"
                            | "footer"
                    ) || tag.attrs.iter().any(|a| match a.name.local.as_ref() {
                        "hidden" | "inert" => true,
                        "aria-hidden" => a.value.eq_ignore_ascii_case("true"),
                        "style" => {
                            let style = a
                                .value
                                .to_ascii_lowercase()
                                .replace(char::is_whitespace, "");
                            style.contains("display:none") || style.contains("visibility:hidden")
                        }
                        _ => false,
                    });
                    if suppressed || s.hidden.iter().any(|p| p == name) {
                        if s.hidden.len() >= 128 {
                            s.invalid = true;
                            return TokenSinkResult::Continue;
                        }
                        s.hidden.push(name.to_owned());
                    }
                    if name == "script" {
                        return TokenSinkResult::RawData(ScriptData);
                    }
                    if matches!(name, "style" | "iframe" | "textarea") {
                        return TokenSinkResult::RawData(Rawtext);
                    }
                } else if !open && s.hidden.last().is_some_and(|p| p == name) {
                    s.hidden.pop();
                    s.plain.push(' ');
                }
            }
            Token::CharacterTokens(text) if s.hidden.is_empty() => s.plain.push_str(&text),
            _ => {}
        }
        TokenSinkResult::Continue
    }
}
pub(in crate::model_chat::sources) fn plain_html(text: &str) -> DriverResult<String> {
    let queue = BufferQueue::default();
    queue.push_back(text.into());
    let parser = Tokenizer::new(Sink(RefCell::default()), Default::default());
    let _ = parser.feed(&queue);
    parser.end();
    let state = parser.sink.0.into_inner();
    if state.invalid {
        return Err(err("agent_source_format"));
    }
    let content = state
        .plain
        .lines()
        .map(|line| line.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|v| !v.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    if content.is_empty() {
        return Err(err("agent_source_format"));
    }
    Ok(content)
}
