//! Shared character offsets and faithful evidence ranges across material and source readers.
pub(in crate::model_chat) fn valid_query(query: &str) -> bool {
    !query.trim().is_empty()
        && query.trim() == query
        && query.chars().count() <= 160
        && !query.contains(char::is_control)
}

pub(in crate::model_chat) fn locate(
    body: &str,
    offset: usize,
    query: &str,
) -> Option<(usize, usize)> {
    let (at, _) = body.char_indices().nth(offset)?;
    let relative = body[at..].find(query)?;
    let pos = offset + body[at..at + relative].chars().count();
    Some((pos, pos + query.chars().count()))
}
/// Quote a contiguous part of the already authorized passage. Starting at
/// the hit alone can reverse meaning ("未签收" -> "签收"). Keep the cursor
/// for the next search independent of the expanded quote's starting point.
pub(in crate::model_chat) fn evidence_quote(
    excerpt: &str,
    start: usize,
    hit: Option<(usize, usize)>,
) -> (usize, String) {
    let Some((pos, next)) = hit else {
        return (start, excerpt.chars().take(100).collect());
    };
    let chars: Vec<_> = excerpt.chars().collect();
    let from = pos - start;
    let to = next - start;
    let stop = |ch: &char| matches!(ch, '。' | '？' | '！' | '；' | '?' | '!' | ';');
    let mut left = from.saturating_sub(80);
    if let Some(i) = chars[left..from].iter().rposition(stop) {
        left += i + 1;
    }
    while left < from && chars[left].is_whitespace() {
        left += 1;
    }
    let mut right = (to + 100).min(chars.len());
    if let Some(i) = chars[to - 1..right].iter().position(stop) {
        right = to + i;
    }
    (start + left, chars[left..right].iter().collect())
}

use crate::model_chat::attachments::DocumentText;

/// All cursors refer to Unicode scalar values of the extracted text. PDF
/// excerpts stay on the actual page even if empty pages surround a hit.
pub(in crate::model_chat) struct Part {
    pub start: usize,
    pub end: usize,
    pub excerpt: String,
    pub hit: Option<(usize, usize)>,
    pub page: Option<usize>,
    pub next: bool,
}
impl Part {
    pub fn quote(&self) -> (usize, String) {
        evidence_quote(&self.excerpt, self.start, self.hit)
    }
    pub fn position(&self) -> String {
        self.page
            .map(|n| format!("PDF 第 {n} 页 · "))
            .unwrap_or_default()
    }
    pub fn matches(&self) -> String {
        self.hit
            .map(|(pos, next)| format!("命中第 {} 字，继续查找 next_offset={next} · ", pos + 1))
            .unwrap_or_default()
    }
}

pub(in crate::model_chat) fn select(
    doc: &DocumentText,
    offset: usize,
    find: Option<&str>,
    max_chars: usize,
    max_bytes: usize,
) -> Option<Part> {
    let body = doc.body();
    let found = match find {
        Some(q) if valid_query(q) => Some(locate(body, offset, q)?),
        Some(_) => return None,
        None => None,
    };
    let cursor = found.map_or(offset, |(pos, _)| pos);
    let page = doc.next_readable(cursor);
    if doc.page_count() > 0 && page.is_none() {
        return None;
    }
    let start = found
        .map_or(offset, |(pos, end)| {
            // Reserve enough room for a complete term in a page of multi-byte hits.
            let room = (max_bytes / 4).min(max_chars).saturating_sub(end - pos);
            // Leave room for qualifiers and punctuation after the match too.
            let tail = (room / 2).min(100);
            pos.saturating_sub(360.min(room - tail))
        })
        .max(page.map_or(0, |p| p.chars.start));
    let stop = page.map_or(usize::MAX, |p| p.chars.end);
    let mut excerpt = String::new();
    let mut it = body.chars().skip(start).peekable();
    let mut end = start;
    while end < stop && end - start < max_chars {
        let Some(&ch) = it.peek() else {
            break;
        };
        if excerpt.len() + ch.len_utf8() > max_bytes {
            break;
        }
        excerpt.push(ch);
        it.next();
        end += 1;
    }
    if excerpt.trim().is_empty() || found.is_some_and(|(a, b)| a < start || b > end) {
        return None;
    }
    let next = if page.is_some() {
        doc.next_readable(end).is_some()
    } else {
        it.peek().is_some()
    };
    Some(Part {
        start,
        end,
        excerpt,
        hit: found,
        page: page.map(|p| p.number),
        next,
    })
}
