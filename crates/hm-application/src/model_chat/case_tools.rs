//! Read-only tools shared by every case conversation. Results are displayed
//! locally and may be explicitly added to a model turn.
use hm_core::Store;
use hm_runtime::platform::DriverResult;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CaseTool {
    MaterialIndex,
    Timeline,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseToolResult {
    pub label: &'static str,
    pub text: String,
    pub total: usize,
    pub truncated: bool,
}

pub fn run(store: &Store, case: &str, tool: CaseTool) -> DriverResult<CaseToolResult> {
    let case = store
        .case_header(case)
        .map_err(crate::errors::core_error)?
        .item;
    let (label, rows) = match tool {
        CaseTool::MaterialIndex => {
            let rows = store
                .materials()
                .map_err(crate::errors::core_error)?
                .into_iter()
                .filter(|m| m.case_id == case.id && m.kind == "file" && m.deleted_at.is_none())
                .map(|m| m.name)
                .collect::<Vec<_>>();
            ("案卷材料目录", rows)
        }
        CaseTool::Timeline => {
            let rows = store
                .case_events()
                .map_err(crate::errors::core_error)?
                .into_iter()
                .filter(|e| e.case_id == case.id)
                .map(|e| format!("{}　{}", e.event_date, e.title))
                .collect();
            ("案件时间线", rows)
        }
    };
    let total = rows.len();
    let mut text = format!("{} · {}（共 {} 条）", case.title, label, total);
    let mut shown = 0;
    for row in rows.iter().take(40) {
        if text.len() + row.len() + 4 > 12 * 1024 {
            break;
        }
        text.push_str("\n• ");
        text.push_str(row);
        shown += 1;
    }
    let truncated = shown < total;
    if truncated {
        text.push_str(&format!("\n已列出前 {shown} 条。"));
    }
    Ok(CaseToolResult {
        label,
        text,
        total,
        truncated,
    })
}
