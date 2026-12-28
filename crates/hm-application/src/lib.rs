//! Shared use cases depend on core rules and driver contracts, never Tauri or OS APIs.
pub mod agenda;
pub mod audio;
pub mod automations;
pub mod backup;
pub mod case_system;
pub mod documents;
pub mod errors;
pub mod host;
pub mod identity;
pub mod model_chat;
pub mod research;
pub mod sync;
pub mod workspace;

// Keep existing library paths stable for native clients.
pub use audio::{dictation, recording, speech};
pub use documents::material_print;
