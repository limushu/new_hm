use super::*;
use std::io::Write;
use zip::{write::SimpleFileOptions, ZipWriter};
fn sample(main: &str, body: &str, ids: &[(&str, &str)], parts: &[(&str, &str)]) -> Vec<u8> {
    let mut w = ZipWriter::new(Cursor::new(vec![]));
    let mut put = |name: &str, s: &str| {
        w.start_file(name, SimpleFileOptions::default()).unwrap();
        w.write_all(s.as_bytes()).unwrap();
    };
    put("[Content_Types].xml", "<Types/>");
    put(main, body);
    let (root, name) = main.split_once('/').unwrap();
    let mut xml = "<Relationships>".to_owned();
    for (id, path) in ids {
        xml.push_str(&format!(r#"<Relationship Id="{id}" Target="{path}"/>"#))
    }
    xml.push_str("</Relationships>");
    put(&format!("{root}/_rels/{name}.rels"), &xml);
    for (path, text) in parts {
        put(path, text)
    }
    put("keep/chart.xml", "<chart>图表与批注</chart>");
    w.finish().unwrap().into_inner()
}
fn edit(before: &str, after: &str) -> Replacement {
    Replacement {
        before: before.into(),
        after: after.into(),
    }
}
fn original(data: &[u8], name: &str) -> String {
    read(
        &mut open(data, false).unwrap(),
        name,
        &mut MAX_WORD_BYTES.clone(),
    )
    .unwrap()
}
fn workbook(last: &str) -> Vec<u8> {
    sample(
        "xl/workbook.xml",
        &format!(
            r#"<workbook xmlns="{SS}" xmlns:r="{REL}"><sheets><sheet name="合同" r:id="r1"/></sheets></workbook>"#
        ),
        &[("r1", "/xl/worksheets/sheet1.xml")],
        &[
            (
                "xl/sharedStrings.xml",
                &format!(
                    r#"<sst xmlns="{SS}"><si><t>付款标记</t></si><si><t>收据旧名称</t></si></sst>"#
                ),
            ),
            (
                "xl/worksheets/sheet1.xml",
                &format!(
                    r#"<worksheet xmlns="{SS}"><sheetData>
        <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" s="4"><v>180000</v></c><c r="C1"><f>B1-30000</f><v>150000</v></c></row>
        <row r="2" hidden="1"><c r="A2" t="s"><v>0</v></c></row>
        <row r="3"><c r="A3" t="s"><v>1</v></c><c r="B3" t="inlineStr"><is><t>末句{last}</t></is></c></row>
        </sheetData></worksheet>"#
                ),
            ),
        ],
    )
}
#[test]
fn shared_and_inline_strings_numbers_and_formulas() {
    let b = workbook("不变");
    let f = Format::Workbook;
    let view = text(&b, f).unwrap();
    assert!(
        view.contains("合同!A3　收据旧名称")
            && view.ends_with("末句不变\n")
            && !view.contains("A2")
    );
    for denied in [
        edit("付款标记", "隐含重复"),
        edit("180000", "=1+1"),
        edit("180", "150"),
        edit("150000", "金额"),
        edit("旧名称", "旧名称"),
    ] {
        assert!(plan(&b, f, &[denied]).is_err())
    }
    let good = [edit("旧名称", "&新<名称>"), edit("180000", "120000.75")];
    let out = plan(&b, f, &good).unwrap().bytes;
    assert_eq!(plan(&b, f, &good).unwrap().bytes, out);
    let actual = text(&out, f).unwrap();
    assert!(
        actual.contains("收据&新<名称>")
            && actual.contains("120000.75")
            && actual.ends_with("末句不变\n")
    );
    let stored = original(&out, "xl/worksheets/sheet1.xml");
    assert!(
        stored.contains(r#"s="4"><v>120000.75"#) && stored.contains("<f>B1-30000</f><v>150000</v>")
    );
    assert_eq!(
        original(&b, "keep/chart.xml"),
        original(&out, "keep/chart.xml")
    );
}
#[test]
fn slide_order_split_runs_and_notes() {
    let slide = |body: &str| {
        format!(r#"<p:sld xmlns:p="{PPT}" xmlns:a="{DRAW}"><a:p>{body}</a:p></p:sld>"#)
    };
    let b = sample(
        "ppt/presentation.xml",
        &format!(
            r#"<p:presentation xmlns:p="{PPT}" xmlns:r="{REL}"><p:sldIdLst><p:sldId r:id="r1"/><p:sldId r:id="r2"/></p:sldIdLst></p:presentation>"#
        ),
        &[("r1", "slides/slide10.xml"), ("r2", "slides/slide2.xml")],
        &[
            (
                "ppt/slides/slide10.xml",
                &slide(
                    r#"<a:r><a:rPr b="1"/><a:t>本案</a:t></a:r><a:r><a:rPr i="1"/><a:t>核对甲</a:t></a:r>"#,
                ),
            ),
            (
                "ppt/slides/slide2.xml",
                &slide("<a:r><a:t>最后一页</a:t></a:r>"),
            ),
            ("ppt/notesSlides/notesSlide10.xml", "<note>对内批注</note>"),
        ],
    );
    let f = Format::Presentation;
    let out = plan(&b, f, &[edit("本案核对甲", "本案核对乙")])
        .unwrap()
        .bytes;
    assert_eq!(
        text(&out, f).unwrap(),
        "幻灯片 1 · 段 1　本案核对乙\n幻灯片 2 · 段 1　最后一页\n"
    );
    assert!(original(&out, "ppt/slides/slide10.xml").contains(r#"<a:rPr i="1"/><a:t>核对乙"#));
    for path in [
        "keep/chart.xml",
        "ppt/notesSlides/notesSlide10.xml",
        "ppt/slides/slide2.xml",
    ] {
        assert_eq!(original(&out, path), original(&b, path))
    }
}
