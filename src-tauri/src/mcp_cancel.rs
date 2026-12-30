//! Stopping a call to an MCP server when its turn is stopped: the interface names each call, and
//! `mcp_cancel` with that name makes it end and tell the server (`notifications/cancelled`). Both
//! kinds of server use it, the ones on this computer (`mcp_host`) and the remote ones (`connectors`).

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

/// How often a call looks whether it was cancelled.
pub const LOOK_EVERY: Duration = Duration::from_millis(100);
/// How long a cancel that came before its call is remembered: both are commands, and the pool may
/// run them the other way round.
const EARLY_KEEP: Duration = Duration::from_secs(60);

struct Known {
    cancelled: Arc<AtomicBool>,
    since: Instant,
}

fn calls() -> MutexGuard<'static, HashMap<String, Known>> {
    static CALLS: OnceLock<Mutex<HashMap<String, Known>>> = OnceLock::new();
    CALLS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

/// A call under way. One without a name can't be cancelled.
pub struct Call {
    id: Option<String>,
    cancelled: Arc<AtomicBool>,
}

impl Call {
    pub fn new(id: Option<String>) -> Self {
        let cancelled = match &id {
            Some(id) => known(id),
            None => Arc::default(),
        };
        Call { id, cancelled }
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::Acquire)
    }

    /// Resolves once it's cancelled, and never otherwise.
    pub async fn cancelled(&self) {
        while !self.is_cancelled() {
            tokio::time::sleep(LOOK_EVERY).await;
        }
    }
}

impl Drop for Call {
    fn drop(&mut self) {
        if let Some(id) = &self.id {
            calls().remove(id);
        }
    }
}

fn known(id: &str) -> Arc<AtomicBool> {
    let mut all = calls();
    all.retain(|_, k| !k.cancelled.load(Ordering::Acquire) || k.since.elapsed() < EARLY_KEEP);
    all.entry(id.to_string())
        .or_insert_with(|| Known {
            cancelled: Arc::default(),
            since: Instant::now(),
        })
        .cancelled
        .clone()
}

/// Stops the MCP call the interface named `call`.
#[tauri::command]
pub fn mcp_cancel(call: String) {
    known(&call).store(true, Ordering::Release);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_call_is_cancelled_by_its_name_also_when_the_cancel_comes_first() {
        let (one, other) = (Call::new(Some("c-1".into())), Call::new(Some("c-2".into())));
        mcp_cancel("c-1".into());
        assert!(one.is_cancelled() && !other.is_cancelled());
        drop(one);
        assert!(!Call::new(Some("c-1".into())).is_cancelled());
        mcp_cancel("c-3".into());
        assert!(Call::new(Some("c-3".into())).is_cancelled());
        assert!(!Call::new(None).is_cancelled());
    }
}
