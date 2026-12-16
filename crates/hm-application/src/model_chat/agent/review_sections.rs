use super::{review_prompt, Run, Step, WordOperation};
use crate::model_chat::{context, err, HistoryMode, Question};
use hm_core::word_comments::MAX_REVIEW_ITEMS;
use hm_runtime::platform::DriverResult;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct ReviewSections {
    instruction: String,
    remaining: VecDeque<String>,
    total: usize,
    collected: WordOperation,
    overflow: bool,
}
impl ReviewSections {
    /// Prefer paragraph boundaries, including for CJK. A single oversized paragraph is split at UTF-8 boundaries.
    pub(crate) fn prepare(
        instruction: &str,
        body: String,
        mode: HistoryMode,
        edit: bool,
    ) -> DriverResult<(String, Option<Self>)> {
        let limit = context::text_limit(mode);
        // Leave room for research, the file name, provider prompts and a conversation turn.
        let capacity = (limit / 2).saturating_sub(instruction.len() + review_prompt(edit).len());
        if capacity < 1024 {
            return Err(err("model_context_too_long"));
        }
        if body.len() <= capacity {
            return Ok((body, None));
        }
        let mut remaining = VecDeque::new();
        let mut text = body.as_str();
        while text.len() > capacity {
            let mut bound = capacity;
            while !text.is_char_boundary(bound) {
                bound -= 1;
            }
            let split = text[..bound].rfind('\n').map_or(bound, |n| n + 1);
            remaining.push_back(text[..split].to_string());
            text = &text[split..];
        }
        if !text.is_empty() {
            remaining.push_back(text.to_owned());
        }
        let total = remaining.len();
        let first = remaining.pop_front().unwrap_or_default();
        let collected = if edit {
            WordOperation::Replace { changes: vec![] }
        } else {
            WordOperation::Comment { comments: vec![] }
        };
        Ok((
            format!("第 1/{total} 部分\n{first}"),
            Some(Self {
                instruction: instruction.into(),
                remaining,
                total,
                collected,
                overflow: false,
            }),
        ))
    }
    pub(super) fn position(&self) -> usize {
        self.total - self.remaining.len()
    }
    pub(super) fn add(&mut self, operation: WordOperation) -> DriverResult<()> {
        fn gather<T>(all: &mut Vec<T>, part: Vec<T>, overflow: &mut bool) {
            let room = MAX_REVIEW_ITEMS.saturating_sub(all.len());
            if part.len() > room {
                *overflow = true;
            }
            all.extend(part.into_iter().take(room));
        }
        match (&mut self.collected, operation) {
            (WordOperation::Comment { comments: all }, WordOperation::Comment { comments }) => {
                gather(all, comments, &mut self.overflow)
            }
            (WordOperation::Replace { changes: all }, WordOperation::Replace { changes }) => {
                gather(all, changes, &mut self.overflow)
            }
            _ => return Err(err("research_protocol_invalid")),
        }
        Ok(())
    }
    pub(super) fn finish(self) -> (WordOperation, bool) {
        (self.collected, self.overflow)
    }
}
impl Run {
    pub(super) fn next_review_section(&mut self, cursor: Option<String>) -> Option<Step> {
        let sections = self.review_sections.as_mut()?;
        let next = sections.remaining.pop_front()?;
        let progress = format!("第 {}/{} 部分", sections.position(), sections.total);
        let mut question = format!(
            "{}{}\n{progress}。仅审阅本部分，无需改动可返回空数组。\n{next}",
            review_prompt(self.edit),
            sections.instruction
        );
        if let Some(report) = &self.research {
            question.push_str("\n本轮研究摘录（供参考）\n");
            question.extend(report.answer.chars().take(1000));
        }
        self.input = Question {
            question,
            files: vec![],
        };
        self.cursor = cursor;
        self.request = uuid::Uuid::new_v4().to_string();
        self.past.clear();
        let step = Step {
            history: Vec::new(),
            work: None,
            skill: None,
            message: None,
            label: "分段审阅原件".into(),
            detail: progress,
            source: None,
            edit: None,
        };
        self.steps.push(step.clone());
        Some(step)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_text_survives_web_and_api_limits_including_long_unbroken_paragraphs() {
        let body = format!(
            "首段甲\n{}\n{}\n末段丙",
            "乙🔖".repeat(32_000),
            "登记。\n".repeat(15_000)
        );
        for mode in [HistoryMode::Messages, HistoryMode::ProviderSession] {
            let (first, sections) =
                ReviewSections::prepare("核对全文", body.clone(), mode, false).unwrap();
            let sections = sections.unwrap();
            let slices = std::iter::once(first.split_once('\n').unwrap().1)
                .chain(sections.remaining.iter().map(String::as_str))
                .collect::<Vec<_>>();
            assert_eq!(slices.len(), sections.total);
            assert!(slices
                .iter()
                .all(|s| !s.is_empty() && s.len() < context::text_limit(mode)));
            assert_eq!(slices.concat(), body);
        }
    }
}
