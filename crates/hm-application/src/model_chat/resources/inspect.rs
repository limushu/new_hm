//! Classification is a local hint. A template name is never proof of safe reuse.
use super::{err, extension, sources};
use hm_runtime::platform::DriverResult;

pub(super) struct Review {
    pub category: &'static str,
    pub text: String,
    pub recommended: bool,
}

pub(super) fn likely(name: &str) -> bool {
    let s = name.to_lowercase();
    [
        "模板",
        "范本",
        "空白",
        "样本",
        "模版",
        "答辩状",
        "起诉状",
        "申请书",
        "代理词",
        "委托书",
        "底稿",
        "示范",
        "template",
        "blank",
        ".dotx",
        ".potx",
        ".xltx",
    ]
    .iter()
    .any(|v| s.contains(v))
}
pub(super) fn creatable(ext: &str) -> bool {
    sources::can_extract(ext) || matches!(ext, "pptx" | "xlsx" | "doc")
}
fn office_text(ext: &str, bytes: &[u8]) -> DriverResult<String> {
    let format = if matches!(ext, "pptx" | "potx") {
        hm_core::office::Format::Presentation
    } else {
        hm_core::office::Format::Workbook
    };
    hm_core::office::text(bytes, format).map_err(crate::errors::core_error)
}
pub(super) fn analyze(name: &str, bytes: &[u8]) -> DriverResult<Review> {
    if bytes.is_empty() || bytes.len() as u64 > sources::EXTRACTION_BYTES {
        return Err(err("agent_source_budget"));
    }
    let ext = extension(name);
    let text = match ext.as_str() {
        "doc" => hm_core::Store::legacy_word_text(bytes).map_err(|_| err("agent_source_format"))?,
        "docx" | "dotx" => {
            hm_core::Store::validate_word_original(bytes)
                .map_err(|_| err("agent_source_format"))?;
            sources::extract("docx", bytes.to_vec())?
        }
        "pptx" | "potx" | "xlsx" | "xltx" => office_text(&ext, bytes)?,
        "pdf" if !bytes.starts_with(b"%PDF-") => return Err(err("agent_pdf_unreadable")),
        "wps" | "wpt" | "dps" | "dpt" | "et" | "ett" | "xls" | "ppt" | "rtf" | "pdf" => {
            String::new()
        }
        _ => sources::extract(&ext, bytes.to_vec())?,
    };
    if text.contains("此文件仅WPS能打开") || text.contains("此文件为私密文档，请使用WPS")
    {
        return Err(err("agent_source_format"));
    }
    let fields = ["{{", "____", "【待填", "[待填", "（请填写", "${", "【填写"]
        .iter()
        .any(|token| text.contains(token));
    let specific = [
        "身份证号",
        "委托人：",
        "案号：",
        "收件人：",
        "被告：",
        "原告：",
    ]
    .iter()
    .any(|token| text.contains(token));
    let category = if !creatable(&ext) {
        if ext == "pdf" {
            "PDF · 查阅文字层"
        } else {
            "待转换"
        }
    } else if specific {
        "核对旧案信息"
    } else if fields {
        "含待填字段"
    } else if likely(name) {
        "疑似底本"
    } else {
        "参考资料"
    };
    Ok(Review {
        category,
        recommended: matches!(category, "含待填字段" | "疑似底本" | "核对旧案信息"),
        text,
    })
}
