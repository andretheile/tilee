//! The hub as a process of the machine.

use std::fs;
use std::sync::Arc;
use std::time::Duration;

use tilee_kit::numbers::{Numbers, Times};
use tokio::time::{Instant, sleep_until};

pub(crate) struct Process {
    began: Instant,
    late: Times,
}

impl Process {
    /// It is among the hub's numbers from now on.
    pub fn watched(numbers: &Numbers) -> Arc<Self> {
        let late = numbers.times("tilee_late_ms", "How late the hub does what is due, in milliseconds.");
        let process = Arc::new(Self { began: Instant::now(), late });
        numbers.level("tilee_process_uptime_seconds", "How long the hub has been running, in seconds.", &process, |process| process.began.elapsed().as_secs() as f64);
        numbers.level("tilee_process_resident_memory_bytes", "Memory of the machine that the hub has, in bytes.", &process, |_| memory().unwrap_or_default() as f64);
        process
    }

    /// Sees again and again how late something is that is due: when the hub has more to do than it can, or something holds
    /// up a thread that is there for all, it comes late.
    pub async fn runs(self: Arc<Self>, often: Duration) {
        loop {
            let due = Instant::now() + often;
            sleep_until(due).await;
            self.late.took(due.elapsed());
        }
    }
}

/// `None` on a system that does not say it.
fn memory() -> Option<u64> {
    let pages: u64 = fs::read_to_string("/proc/self/statm").ok()?.split(' ').nth(1)?.parse().ok()?;
    Some(pages * rustix::param::page_size() as u64)
}
