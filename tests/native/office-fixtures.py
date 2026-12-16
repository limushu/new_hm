"""Generate isolated originals and independently open the approved OOXML copies.

Only used by tests/native/model-chat.mjs --office. Test dependencies are
openpyxl, python-pptx and xlsxwriter. The application does not import them.
"""
from pathlib import Path
from sys import argv
from zipfile import ZipFile

import openpyxl
import xlsxwriter
from pptx import Presentation
from pptx.chart.data import ChartData
from pptx.enum.chart import XL_CHART_TYPE
from pptx.util import Inches, Pt


def fixtures(folder):
    workbook = xlsxwriter.Workbook(folder / "base.xlsx")
    sheet = workbook.add_worksheet("款项核对")
    heading = workbook.add_format({"bold": True, "font_color": "#164E63"})
    amount = workbook.add_format({"num_format": "#,##0.00"})
    sheet.write_string("A1", "旧版台账标题", heading)
    sheet.write_number("B2", 180000, amount)
    sheet.write_number("B3", 30000, amount)
    sheet.write_formula("B4", "=B2-B3", amount, 150000)
    sheet.write_comment("B3", "这笔归属待核实，请保留原批注。")
    sheet.write_string("A15", "表格末行验收729")
    chart = workbook.add_chart({"type": "column"})
    chart.add_series({"name": "金额核对", "values": ["款项核对", 1, 1, 2, 1]})
    sheet.insert_chart("F2", chart)
    workbook.close()

    slides = Presentation()
    slide = slides.slides.add_slide(slides.slide_layouts[6])
    p = slide.shapes.add_textbox(Inches(1), Inches(.4), Inches(8), Inches(.9)).text_frame.paragraphs[0]
    run = p.add_run()
    run.text = "核对"
    run.font.bold = True
    run.font.size = Pt(26)
    run = p.add_run()
    run.text = "发票原件"
    run.font.italic = True
    run.font.size = Pt(26)
    chart = ChartData()
    chart.categories = ["一月", "二月"]
    chart.add_series("笔数", (5, 3))
    slide.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, Inches(1), Inches(2), Inches(5), Inches(4), chart)
    slide.notes_slide.notes_text_frame.text = "演讲者待核对备注725"
    last = slides.slides.add_slide(slides.slide_layouts[6])
    last.shapes.add_textbox(Inches(1), Inches(1), Inches(8), Inches(1)).text = "演示末页验收928"
    slides.save(folder / "base.pptx")


def check(folder, path, kind):
    workbook = kind == "xlsx"
    part = "xl/sharedStrings.xml" if workbook else "ppt/slides/slide1.xml"
    with ZipFile(folder / ("base." + kind)) as a, ZipFile(path) as b:
        assert b.testzip() is None
        assert sorted(a.namelist()) == sorted(b.namelist())
        assert [n for n in a.namelist() if a.read(n) != b.read(n)] == [part]
    if workbook:
        sheet = openpyxl.load_workbook(path)["款项核对"]
        assert sheet["A1"].value == "待核台账标题" and sheet["A1"].font.bold
        assert sheet["B2"].number_format == "#,##0.00"
        assert sheet["B4"].value == "=B2-B3"
        assert "保留原批注" in sheet["B3"].comment.text
        assert sheet["A15"].value == "表格末行验收729"
        assert len(sheet._charts) == 1
    else:
        slides = Presentation(path).slides
        para = slides[0].shapes[0].text_frame.paragraphs[0]
        assert para.text == "核对收据原件"
        assert para.runs[0].font.bold and para.runs[1].font.italic
        assert slides[0].shapes[1].has_chart
        assert "待核对备注725" in slides[0].notes_slide.notes_text_frame.text
        assert slides[-1].shapes[0].text == "演示末页验收928"


if __name__ == "__main__":
    root = Path(argv[1]).resolve(strict=True)
    if not root.name.startswith("model-chat-smoke-"):
        raise ValueError("Expected the native test instance")
    if len(argv) == 2:
        if (root / "base.xlsx").exists() or (root / "base.pptx").exists():
            raise ValueError("Existing sample")
        fixtures(root)
    else:
        target = Path(argv[2]).resolve(strict=True)
        if root not in target.parents or argv[3] not in ("xlsx", "pptx"):
            raise ValueError("Expected a saved test document")
        check(root, target, argv[3])
