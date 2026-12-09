//! CloudKit native bridge and common content-addressed blob format.
#[cfg(any(target_os = "ios", windows))]
pub mod blobs;
#[cfg(all(test, any(windows, target_os = "ios")))]
mod blob_tests {
    use crate::blobs::*;
    use hm_runtime::platform::*;
    use sha2::{Digest, Sha256};
    use std::io::Read;
    include!("blob_tests.rs");
}
#[cfg(target_os = "ios")]
mod ios;
#[cfg(target_os = "ios")]
pub use ios::{driver, init};
