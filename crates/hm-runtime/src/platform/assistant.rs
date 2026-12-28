//! Executable locations, launch flags and environment variables belong to the
//! device. The caller selects a bundled entry point, never a script path.
use super::DriverResult;
use std::{path::Path, process::Command};

#[derive(Clone, Copy, Debug)]
pub enum AssistantProcess {
    Catalog,
    Plugins,
    Session,
}
pub trait AssistantRuntimeDriver: Send + Sync {
    fn installed(&self) -> bool;
    fn command(&self, home: &Path, cwd: &Path, process: AssistantProcess) -> DriverResult<Command>;
}
