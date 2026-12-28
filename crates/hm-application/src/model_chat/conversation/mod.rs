//! Thread state, history selection and destination changes.
pub mod compaction;
pub mod context;
pub mod grants;
pub mod history_search;
pub mod memory;
pub mod privacy;
pub mod profile;
mod session;
mod switching;

pub use session::SessionAccess;
pub use switching::SwitchModel;
