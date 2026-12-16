//! Shared character offsets and faithful evidence ranges across material and source readers.
pub(super) fn valid_query(query: &str) -> bool {
    !query.trim().is_empty()
        && query.trim() == query
        && query.chars().count() <= 160
        && !query.contains(char::is_control)
}

pub(super) fn locate(body: &str, offset: usize, query: &str) -> Option<(usize, usize)> {
    let (at, _) = body.char_indices().nth(offset)?;
    let relative = body[at..].find(query)?;
    let pos = offset + body[at..at + relative].chars().count();
    Some((pos, pos + query.chars().count()))
}
/// Quote a contiguous part of the already authorized passage. Starting at
/// the hit alone can reverse meaning ("未签收" -> "签收"). Keep the cursor
/// for the next search independent of the expanded quote's starting point.
pub(super) fn evidence_quote(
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
