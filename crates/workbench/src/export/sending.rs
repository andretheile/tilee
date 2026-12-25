//! Sending an archive while it is made.

use std::sync::Arc;
use std::time::Duration;

use axum::body::{Body, Bytes};
use futures_util::stream::try_unfold;
use tilee_kit::live::Stream;
use tilee_kit::{Answer, Kit};
use tokio::sync::mpsc::{Sender, channel};
use tokio::time::{Instant, timeout};

use super::making::Making;

/// It is handed on in slices, so that it is known how much of it the reader took.
const SLICE: usize = 64 * 1024;
/// How long it may take: so long, or what it takes at this many bytes a second.
const WHOLE: Duration = Duration::from_secs(5 * 60);
const WHOLE_RATE: u64 = 64 * 1024;
/// After a while its reader has to have taken so many bytes a second.
const GRACE: Duration = Duration::from_secs(30);
const LEAST_RATE: u64 = 16 * 1024;

/// An archive that goes to its reader for as long as they take it and may have it.
pub(super) struct Sending<K> {
    kit: Arc<Kit>,
    making: Making,
    /// The reader's. When it is over, so is this.
    connection: Stream,
    whole: Duration,
    grace: Duration,
    least_rate: u64,
    /// The places it has until it is over.
    places: K,
}

/// Why it does not go on. Its reader is to see that it is not whole.
#[derive(Debug, thiserror::Error)]
#[error("the download was cut")]
struct Cut;

impl<K: Send + 'static> Sending<K> {
    /// `bytes`: what it has at the most.
    pub fn new(making: Making, bytes: u64, connection: Stream, places: K, kit: &Arc<Kit>) -> Self {
        let tuning = &kit.tuning;
        let whole = took(bytes, tuning.most("export-whole-rate", WHOLE_RATE)).max(tuning.wait("export-send", WHOLE));
        let (grace, least_rate) = (tuning.wait("export-grace", GRACE), tuning.most("export-least-rate", LEAST_RATE));
        Self { kit: Arc::clone(kit), making, connection, whole, grace, least_rate, places }
    }

    /// `first`: its first part.
    pub fn begin(self, first: Option<Bytes>) -> Body {
        // Its last word is `None`: what ends without it was cut.
        let (to, from) = channel(1);
        let kit = Arc::clone(&self.kit);
        kit.work.stay(async move {
            let Self { kit, making, connection, whole, grace, least_rate, places } = self;
            let pace = Pace { began: Instant::now(), whole, grace, least_rate };
            let line = connection.line();
            let sent = tokio::select! {
                sent = send(making, first, pace, &to) => sent,
                () = line.over() => Ok(false),
            };
            // Whoever has the end of it can ask for the next one.
            drop((connection, places));
            match sent {
                Ok(true) => _ = to.send(None).await,
                Ok(false) => {}
                Err(error) => kit.log.warn("export.broke-off", &[("error", &error)]),
            }
        });
        Body::from_stream(try_unfold(from, |mut from| async move {
            let slice: Option<Bytes> = from.recv().await.ok_or(Cut)?;
            Ok::<_, Cut>(slice.map(|slice| (slice, from)))
        }))
    }
}

struct Pace {
    began: Instant,
    whole: Duration,
    grace: Duration,
    least_rate: u64,
}

impl Pace {
    /// How long the reader has for the next bytes, once they have taken so many.
    fn left(&self, taken: u64) -> Duration {
        took(taken, self.least_rate).max(self.grace).min(self.whole).saturating_sub(self.began.elapsed())
    }
}

/// How long so many bytes take at so many a second.
fn took(bytes: u64, rate: u64) -> Duration {
    (bytes * 1000).checked_div(rate).map_or(Duration::MAX, Duration::from_millis)
}

/// Whether the reader took all of it, and in time.
async fn send(mut making: Making, first: Option<Bytes>, pace: Pace, to: &Sender<Option<Bytes>>) -> Answer<bool> {
    let (mut part, mut taken) = (first, 0);
    while let Some(mut bytes) = part {
        while !bytes.is_empty() {
            let slice = bytes.split_to(SLICE.min(bytes.len()));
            let size = slice.len() as u64;
            // One waits in the channel, and so all before it are with the reader.
            let Ok(Ok(())) = timeout(pace.left(taken), to.send(Some(slice))).await else { return Ok(false) };
            taken += size;
        }
        part = making.next().await?;
    }
    Ok(true)
}
