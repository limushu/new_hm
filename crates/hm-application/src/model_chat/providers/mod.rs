//! Provider transport details and local profile management; the coordinator is protocol agnostic.
use super::err as error;
use hm_runtime::platform::DriverResult;
const LIMIT: u64 = 2 * 1024 * 1024;
pub mod completions;
pub mod profiles;
pub mod responses;
pub mod website;
