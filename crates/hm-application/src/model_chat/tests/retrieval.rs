//! RAG-01. Fixed, synthetic case; use the same scoped material, search and
//! source-location operations as a conversation. No index or model needed.
use super::{
    agent::{CaseReader, Material, Observation, Source, Tool},
    attachments, CASE,
};
use crate::workspace::WorkspaceCell;
use hm_core::{MaterialTarget, Store};
use uuid::Uuid;

fn fixture(files: &[(&str, &str)]) -> (tempfile::TempDir, WorkspaceCell, Vec<Material>) {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::open(&dir.path().join("case.db")).unwrap();
    let other = Uuid::new_v4().to_string();
    for case in [CASE, &other] {
        store.seed_example(case).unwrap();
        for (name, text) in files {
            let body = if case == CASE {
                text
            } else {
                "不属于本案，签收、付款、违约金、验货均已确认。"
            };
            store
                .create_text_document(
                    MaterialTarget {
                        case_id: case.into(),
                        proceeding_id: None,
                        stage_id: None,
                        parent_id: None,
                        record_id: None,
                    },
                    name,
                    body,
                )
                .unwrap();
        }
    }
    let reader = WorkspaceCell::new(store, || {});
    let known = reader
        .observe(
            CASE,
            &Tool::Materials {
                query: "样案".into(),
                offset: 0,
            },
            &[],
        )
        .unwrap()
        .materials;
    assert_eq!(known.len(), files.len());
    (dir, reader, known)
}

fn search(
    reader: &WorkspaceCell,
    files: &[Material],
    index: usize,
    query: &str,
    offset: usize,
) -> Observation {
    reader
        .observe(
            CASE,
            &Tool::Find {
                material: format!("M{}", index + 1),
                query: query.into(),
                offset,
            },
            files,
        )
        .unwrap()
}

fn check(reader: &WorkspaceCell, source: &Source, original: &str) {
    let located = attachments::locate(reader, CASE, source).unwrap();
    assert_eq!(located.file.digest, source.version);
    assert_eq!(located.offset, source.offset);
    assert_eq!(located.quote, source.quote);
    assert!(original
        .chars()
        .skip(source.offset)
        .collect::<String>()
        .starts_with(&source.quote));
}

// Expected evidence is labelled independently. Never treat the absence of a
// literal string in the text layer as proof a fact did not happen.
#[test]
fn exact_search_top_five_preserves_evidence_and_counterevidence() {
    let files = [
        ("样案-01.md", "仓库登记。林某签收六箱。物流单号 X7。"),
        ("样案-02.md", "邮件✉。买方未签收六箱，仅见空箱。附件见后。"),
        ("样案-03.md", "银行回执。订单 A18 已付款。"),
        ("样案-04.md", "财务复核。订单 A18 付款被退回。"),
        ("样案-05.md", "订单 A118 已付款。"),
        ("样案-06.md", "清点清单。签收不代表验货合格。"),
        ("样案-07.md", "双方未办理收货手续。"),
    ];
    let (_dir, reader, known) = fixture(&files);
    let queries: &[(&str, &[&str])] = &[
        (
            "签收",
            &[
                "林某签收六箱。",
                "买方未签收六箱，仅见空箱。",
                "签收不代表验货合格。",
            ],
        ),
        ("订单 A18", &["订单 A18 已付款。", "订单 A18 付款被退回。"]),
        ("验货", &["签收不代表验货合格。"]),
        ("违约金", &[]),
    ];
    for (query, expected) in queries {
        // Baseline order is the catalogue order. One exact match per material.
        // This test measures the retrieval primitive, not one-turn tool counts.
        let mut evidence = Vec::new();
        for (i, material) in known.iter().enumerate() {
            let result = search(&reader, &known, i, query, 0);
            assert!(!result.text.contains("不属于本案"));
            if let Some(source) = result.step.source {
                let original = files
                    .iter()
                    .find(|(name, _)| *name == material.name)
                    .unwrap()
                    .1;
                assert_eq!(source.id, material.id);
                check(&reader, &source, original);
                evidence.push(source.quote);
                if evidence.len() == 5 {
                    break;
                }
            } else {
                assert!(result.text.contains("不能据此排除其他表述"));
            }
        }
        let mut wanted = expected.to_vec();
        wanted.sort_unstable();
        evidence.sort_unstable();
        assert_eq!(evidence, wanted, "{query}");
    }
}

#[test]
fn long_and_repeated_matches_keep_query_position_separate_from_citation_start() {
    let phrase = "甲".repeat(159) + "乙";
    let first = format!("甲方未{phrase}。");
    let second = format!("乙方已{phrase}。");
    let body = format!("无关内容🙂。\r\n{first}{second}");
    let (_dir, reader, known) = fixture(&[("样案-重复.md", &body)]);
    let mut offset = 0;
    for sentence in [first, second] {
        let result = search(&reader, &known, 0, &phrase, offset);
        let source = result.step.source.unwrap();
        assert_eq!(source.quote, sentence);
        check(&reader, &source, &body);
        offset = source.offset + sentence.chars().count() - 1;
        assert!(result.text.contains(&format!("next_offset={offset} ")));
    }
    assert!(search(&reader, &known, 0, &phrase, offset)
        .step
        .source
        .is_none());
}
