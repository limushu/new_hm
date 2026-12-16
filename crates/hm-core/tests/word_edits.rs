use hm_core::word_comments::{
    apply, plan_replacements, read_comments, replace_text, Replacement, WordComment,
};
use std::io::{Cursor, Read, Write};

fn word(para: &str) -> Vec<u8> {
    let doc = format!(
        r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>{para}</w:p><w:p><w:r><w:t>末段保留 &amp; 不动。</w:t></w:r></w:p></w:body></w:document>"#
    );
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, data) in [
        (
            "[Content_Types].xml",
            r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>"#,
        ),
        ("word/document.xml", &doc),
        (
            "word/styles.xml",
            r#"<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>"#,
        ),
    ] {
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(data.as_bytes()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}
fn part(raw: &[u8], name: &str) -> String {
    let mut zip = zip::ZipArchive::new(Cursor::new(raw)).unwrap();
    let mut content = String::new();
    zip.by_name(name)
        .unwrap()
        .read_to_string(&mut content)
        .unwrap();
    content
}
fn change(before: &str, after: &str) -> Replacement {
    Replacement {
        before: before.into(),
        after: after.into(),
    }
}
const SAMPLE: &str = r#"<w:r><w:rPr><w:rFonts w:eastAsia="仿宋"/></w:rPr><w:t>交付</w:t></w:r><w:r><w:rPr><w:rFonts w:ascii="Calibri"/><w:b/></w:rPr><w:t>18</w:t></w:r><w:r><w:rPr><w:rFonts w:eastAsia="楷体"/><w:u w:val="single"/></w:rPr><w:t>万元</w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>后结算。</w:t></w:r>"#;
#[test]
fn mixed_runs_preserve_unchanged_middle_suffix_and_review() {
    let base = word(SAMPLE);
    let original = apply(
        &base,
        &[WordComment {
            quote: "交付18万元后结算。".into(),
            comment: "金额待核".into(),
        }],
    )
    .unwrap();
    let original_bytes = original.clone();
    let proposal = plan_replacements(
        &original,
        &[change("交付18万元后结算。", "支付15万元后确认结算。")],
    )
    .unwrap();
    assert_eq!(original, original_bytes);
    assert!(proposal.mixed.is_empty());
    let main = part(&proposal.bytes, "word/document.xml");
    assert!(
        main.contains(
            &SAMPLE
                .replace("交付", "支付")
                .replace("18", "15")
                .replace("后结算", "后确认结算")
        ),
        "{main}"
    );
    assert!(main.contains("末段保留 &amp; 不动。"));
    for name in [
        "word/styles.xml",
        "word/comments.xml",
        "[Content_Types].xml",
    ] {
        assert_eq!(part(&original, name), part(&proposal.bytes, name));
    }
    let notes = read_comments(&proposal.bytes).unwrap();
    assert_eq!(notes[0].text, "金额待核");
    assert_eq!(notes[0].quote, "支付15万元后确认结算。");
    assert_eq!(
        plan_replacements(
            &original,
            &[change("交付18万元后结算。", "支付15万元后确认结算。")]
        )
        .unwrap()
        .bytes,
        proposal.bytes
    );
}
#[test]
fn insertion_at_digit_boundaries_uses_the_numeric_or_text_run() {
    for (replacement, expected) in [
        ("交付218万元", SAMPLE.replace("18", "218")),
        ("交付180万元", SAMPLE.replace("18", "180")),
        ("交付共18万元", SAMPLE.replace("交付", "交付共")),
        ("交付18整万元", SAMPLE.replace("万元", "整万元")),
    ] {
        let plan = plan_replacements(&word(SAMPLE), &[change("交付18万元", replacement)]).unwrap();
        assert!(plan.mixed.is_empty());
        let body = part(&plan.bytes, "word/document.xml");
        assert!(body.contains(&expected), "{body}");
    }
}
#[test]
fn unequal_rewrite_requires_specific_review_equal_rewrite_keeps_styles() {
    let source = word(SAMPLE);
    let equal = plan_replacements(&source, &[change("交付18", "核对20")]).unwrap();
    assert!(equal.mixed.is_empty());
    assert!(part(&equal.bytes, "word/document.xml")
        .contains(&SAMPLE.replace("交付", "核对").replace("18", "20")));
    let plan = plan_replacements(
        &source,
        &[change("结算", "结清"), change("交付18", "经核对计20")],
    )
    .unwrap();
    assert_eq!(plan.mixed, [1]);
    let body = part(&plan.bytes, "word/document.xml");
    assert!(body.contains("经核对计20"));
    assert!(body.contains("后结清。"));
    assert!(body.contains("末段保留 &amp; 不动。"));
}
#[test]
fn xml_escapes_combining_sequences_spaces_and_disjoint_edits() {
    let original = word(
        r#"<w:r><w:t xml:space="default">We &amp; A</w:t><w:t>意见</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>é💡</w:t></w:r>"#,
    );
    let edited = replace_text(
        &original,
        &[
            change("We", " Us"),
            change("& A", "<A> "),
            change("意见é💡", "说明ä💡"),
        ],
    )
    .unwrap();
    let body = part(&edited, "word/document.xml");
    assert!(
        body.contains(r#"<w:t xml:space="preserve"> Us &lt;A&gt; </w:t>"#),
        "{body}"
    );
    assert!(body.contains("<w:t>说明</w:t>"));
    assert!(body.contains("<w:t>ä💡</w:t>"));
    assert!(body.contains("末段保留 &amp; 不动。"));
    let edited = replace_text(&original, &[change("意见", " 审核 ")]).unwrap();
    assert!(
        part(&edited, "word/document.xml").contains(r#"<w:t xml:space="preserve"> 审核 </w:t>"#)
    );
}
#[test]
fn no_overlaps_fields_ambiguous_anchors_or_removed_comment_targets() {
    let original = word(SAMPLE);
    let nested = word(
        r#"<w:r><w:fldChar w:fldCharType="begin"/></w:r></w:p><w:p><w:r><w:t>金额</w:t><w:fldChar w:fldCharType="end"/></w:r>"#,
    );
    assert!(replace_text(&nested, &[change("金额", "数额")]).is_err());
    let accent = word("<w:r><w:t>cafe\u{301}</w:t></w:r>");
    assert!(replace_text(&accent, &[change("fe", "st")]).is_err());
    assert!(replace_text(
        &original,
        &[change("交付18", "交付20"), change("18万元", "18千元")]
    )
    .is_err());
    let annotated = apply(
        &original,
        &[WordComment {
            quote: "交付18万元后结算。".into(),
            comment: "金额待核".into(),
        }],
    )
    .unwrap();
    assert!(replace_text(&annotated, &[change("交付18万元后结算。", "")]).is_err());
    for content in [
        r#"<w:r><w:fldChar w:fldCharType="begin"/><w:t>金额</w:t><w:fldChar w:fldCharType="end"/></w:r>"#,
        r#"<w:r><w:t>金</w:t><w:tab/><w:t>额</w:t></w:r>"#,
        r#"<w:r><w:t>金</w:t></w:r><w:bookmarkStart w:id="1"/><w:r><w:t>额</w:t></w:r>"#,
        r#"<w:r><w:t>金额金额</w:t></w:r>"#,
    ] {
        assert!(replace_text(&word(content), &[change("金额", "数额")]).is_err());
    }
}
