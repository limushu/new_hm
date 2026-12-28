//! Use cases depend on core rules and driver contracts, never Tauri or OS APIs.
pub mod audio;
pub mod automations;
pub mod backup;
pub mod dictation;
pub mod documents;
pub mod host;
pub mod material_print;
pub mod model_chat;
pub mod recording;
pub mod research;
pub mod speech;
pub mod sync;

pub mod errors;

pub mod case_system;
pub mod identity;

pub mod agenda;
pub mod workspace;
