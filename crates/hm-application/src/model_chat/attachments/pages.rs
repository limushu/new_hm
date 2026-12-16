//! Page numbers are physical, one-based. Offsets count Unicode scalar
//! values in reading order. Empty pages keep their physical position.
use crate::model_chat::err;
use hm_runtime::platform::DriverResult;
use std::ops::Range;

#[derive(Debug, Default)]
pub(in crate::model_chat) struct DocumentText {
    body: String,
    pages: Vec<Page>,
    characters: usize,
}

#[derive(Debug)]
pub(in crate::model_chat) struct Page {
    pub number: usize,
    pub chars: Range<usize>,
    pub bytes: Range<usize>,
}

impl DocumentText {
    pub(in crate::model_chat) fn plain(body: String) -> Self {
        Self {
            body,
            ..Default::default()
        }
    }

    pub(super) fn push(&mut self, text: &str) -> DriverResult<()> {
        let trimmed = text.trim();
        if self
            .body
            .len()
            .saturating_add(1)
            .saturating_add(trimmed.len())
            > super::MAX_LOCAL_TEXT as usize
        {
            return Err(err("agent_source_budget"));
        }
        if !self.pages.is_empty() {
            self.body.push('\n');
            self.characters += 1;
        }
        let begin = self.body.len();
        let start = self.characters;
        self.body.push_str(trimmed);
        self.characters += trimmed.chars().count();
        self.pages.push(Page {
            number: self.pages.len() + 1,
            chars: start..self.characters,
            bytes: begin..self.body.len(),
        });
        Ok(())
    }

    pub fn body(&self) -> &str {
        &self.body
    }
    pub(in crate::model_chat) fn into_body(self) -> String {
        self.body
    }
    pub fn page_count(&self) -> usize {
        self.pages.len()
    }
    pub fn missing(&self) -> usize {
        self.pages.iter().filter(|p| p.chars.is_empty()).count()
    }
    pub fn at(&self, offset: usize) -> Option<&Page> {
        self.pages.iter().find(|p| p.chars.contains(&offset))
    }
    pub fn page(&self, number: usize) -> Option<&Page> {
        self.pages.get(number.checked_sub(1)?)
    }
    pub fn next_readable(&self, offset: usize) -> Option<&Page> {
        self.pages
            .iter()
            .find(|p| !p.chars.is_empty() && p.chars.end > offset)
    }
    pub fn coverage(&self) -> String {
        if self.pages.is_empty() {
            return String::new();
        }
        let missing = self.missing();
        let mut message = format!(
            "PDF 共 {} 页，按文件物理页计。仅查文字层，图表和印章需核对原页。",
            self.pages.len()
        );
        if missing > 0 {
            let sample = self
                .pages
                .iter()
                .filter(|p| p.chars.is_empty())
                .take(8)
                .map(|p| p.number.to_string())
                .collect::<Vec<_>>()
                .join("、");
            message.push_str(&format!(
                "第 {sample} 页{}未提取到可读文字，不能排除扫描内容。",
                if missing > 8 {
                    format!("等 {missing} 页")
                } else {
                    String::new()
                }
            ));
        }
        message
    }
}
