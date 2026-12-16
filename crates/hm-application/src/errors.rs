use hm_runtime::platform::DriverError;

/// Compatibility is confined here until core validation has stable codes.
pub fn core_error(error: hm_core::Error) -> DriverError {
    match error {
        hm_core::Error::Io(error) => error.into(),
        hm_core::Error::NotFound => DriverError::invalid_state("resource_not_found"),
        hm_core::Error::CommentAnchor { position } => {
            let mut error = DriverError::invalid_state("word_comment_anchor");
            error.detail = Some(position.to_string());
            error
        }
        hm_core::Error::Validation(detail) if detail == "agent_task_changed" => {
            DriverError::invalid_state("agent_task_changed")
        }
        hm_core::Error::Validation(detail) if detail == "sync_local_changed" => {
            DriverError::invalid_state("sync_local_changed")
        }
        hm_core::Error::Validation(detail)
            if matches!(
                detail.as_str(),
                "agent_office_protected" | "agent_source_format" | "agent_source_budget"
            ) || detail.starts_with("word_comment_")
                || detail.starts_with("word_edit_")
                || detail.starts_with("word_review_") =>
        {
            DriverError::invalid_state(&detail)
        }
        hm_core::Error::Validation(detail) => detail.into(),
        hm_core::Error::Database(_) => DriverError::invalid_state("storage_unavailable"),
        hm_core::Error::Json(_) => DriverError::invalid_state("data_invalid"),
    }
}
