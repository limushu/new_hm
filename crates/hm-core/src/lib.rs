//! Shared business rules and the transactional workspace store.
mod agenda;
mod backup;
pub mod case_system;
mod cases;
mod materials;
pub mod models;
pub mod store;

pub use agenda::{reminder_timing, task_change, ReminderTiming};
pub use backup::{
    BackupArchive, PreparedBackup, PreparedSyncSnapshot, SyncSnapshot, SyncSnapshotManifest,
};
pub use cases::case_register;
pub use materials::{office, package, word_comments, INLINE_BINARY_BYTES};
pub use models::*;
pub use store::{DirectoryCommit, StorageLocation, Store};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    Validation(String),
    #[error("第 {position} 条批注的引文无法唯一定位")]
    CommentAnchor { position: usize },
    #[error("未找到对应案件或记录")]
    NotFound,
    #[error("本地数据库操作失败：{0}")]
    Database(#[from] rusqlite::Error),
    #[error("本地文件操作失败：{0}")]
    Io(#[from] std::io::Error),
    #[error("本地数据格式无效：{0}")]
    Json(#[from] serde_json::Error),
}
pub type Result<T> = std::result::Result<T, Error>;
