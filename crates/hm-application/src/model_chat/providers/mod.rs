//! Provider transport details and local profile management; the coordinator is protocol agnostic.
use super::err as error;
use hm_runtime::platform::DriverResult;
const LIMIT: u64 = 2 * 1024 * 1024;
pub mod completions;
pub mod http;
pub mod plan;
pub mod profiles;
pub mod responses;
pub mod website;

/// Transport for the compatible providers. Account selection, request contents,
/// cancellation and delivery-aware retries stay with the caller.
pub trait ModelTransport: Sync {
    fn models(&self, base: &url::Url, token: &str) -> DriverResult<serde_json::Value>;
    /// Deliver bytes until the decoder returns true. No retries or replay.
    fn stream(
        &self,
        base: url::Url,
        token: &str,
        body: serde_json::Value,
        consume: impl FnMut(&[u8]) -> DriverResult<bool> + Send,
    ) -> impl std::future::Future<Output = DriverResult<()>> + Send;
}
