mod backup;
pub use backup::{
    BackupArchive, PreparedBackup, PreparedSyncSnapshot, SyncSnapshot, SyncSnapshotManifest,
};
mod case_overview;
pub mod case_register;
pub mod case_system;
mod example;
mod ledger;
mod materials;
pub mod task_change;
pub use materials::INLINE_BINARY_BYTES;
pub mod models;
mod people;
mod records;
mod relations;
mod reminders;
pub use reminders::{reminder_timing, ReminderTiming};
pub mod office;
pub mod package;
mod representation;
mod schedule;
mod stages;
mod storage_location;
pub mod store;
pub mod word_comments;
mod workflows;
mod workspace;
pub use models::*;
pub use storage_location::StorageLocation;
pub use store::{DirectoryCommit, Store};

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
