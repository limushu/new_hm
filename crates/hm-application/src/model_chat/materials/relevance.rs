//! Local lexical ranking shared by context consumers. Scope and authorize
//! candidates before scoring. This module never has a store or network handle.
use std::collections::HashSet;

#[derive(Default)]
pub(in crate::model_chat) struct Query {
    pairs: HashSet<(char, char)>,
    words: HashSet<String>,
}

fn terms(text: &str) -> Query {
    let mut query = Query::default();
    let mut previous = None;
    let mut word = String::new();
    for ch in text.chars().chain([' ']) {
        if ch.is_ascii_alphanumeric() {
            word.push(ch.to_ascii_lowercase());
            previous = None;
            continue;
        }
        if !word.is_empty() {
            query.words.insert(std::mem::take(&mut word));
        }
        if ch.is_alphabetic() {
            if let Some(prev) = previous {
                query.pairs.insert((prev, ch));
            }
            previous = Some(ch);
        } else {
            previous = None;
        }
    }
    query
}

impl Query {
    pub(in crate::model_chat) fn new(question: &str) -> Self {
        terms(&question.trim().chars().take(256).collect::<String>())
    }

    /// Count unique hits, so repeating boilerplate cannot dominate. Identifiers
    /// must match completely (e.g. 18 vs 118); matching is not fact verification.
    pub(in crate::model_chat) fn score(&self, body: &str) -> usize {
        if self.pairs.is_empty() && self.words.is_empty() {
            return 0;
        }
        let other = terms(body);
        self.pairs.intersection(&other.pairs).count()
            + 2 * self.words.intersection(&other.words).count()
    }
}

#[test]
fn phrase_and_id_ranking_is_bounded_and_does_not_reward_repetition() {
    let q = Query::new("发票 AB12 金额 18 万");
    assert_eq!(q.score("金额、金额、编号 CAB12，118"), 1);
    assert_eq!(q.score("发票 ab12，18万元"), 5);
    assert_eq!(q.score("发。票金额X18"), 1);
    assert_eq!(Query::new(&("值".repeat(256) + "发票")).score("发票"), 0);
}
