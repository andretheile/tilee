//! The live connections (server-sent events). The hub says who hears what; here is what a connection takes:
//! what waits for a slow reader, the sign of life every 25 seconds, and the end.
//!
//! A connection begins on two ways that do not wait for each other: the hub's order `Open` on the link, and
//! the hub's answer to the request, which names it. Whichever comes first makes the entry, and what is sent
//! to it meanwhile waits there.

use std::collections::{HashMap, VecDeque};
use std::convert::Infallible;
use std::pin::Pin;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::task::{Context, Poll, Waker};
use std::time::Duration;

use bytes::Bytes;
use hyper::body::{Body, Frame};
use tokio::sync::{Notify, mpsc};
use tokio::time::{Instant, Interval, MissedTickBehavior, interval_at};

use crate::link::StreamId;

const KEEPALIVE_EVERY: Duration = Duration::from_secs(25);
const KEEPALIVE: Bytes = Bytes::from_static(b": keepalive\n\n");

/// At most this much waits for one reader: two of the largest changes of a tile's data (1 MB each) and room
/// for the small events around them. A slow reader that keeps up in the end (a phone on a bad network) is
/// never near it; one that stopped reading reaches it, is cut off, connects again and loads the current state.
const BACKLOG: usize = 2 * 1024 * 1024 + 64 * 1024;

/// How long the hub's answer may take to come after its order. Only one whose reader left meanwhile never does.
const UNCLAIMED: Duration = Duration::from_secs(15);

/// Every live connection of this server.
#[derive(Clone)]
pub struct Streams(Arc<Inner>);

struct Inner {
    table: Mutex<Table>,
    /// Hears of each connection that ended from this side.
    gone: mpsc::UnboundedSender<StreamId>,
}

#[derive(Default)]
struct Table {
    entries: HashMap<StreamId, Entry>,
    /// The last one the hub opened. A smaller number without an entry is over.
    opened: StreamId,
}

struct Entry {
    waiting: VecDeque<Bytes>,
    size: usize,
    ended: bool,
    since: Instant,
    reader: Option<Reader>,
}

struct Reader {
    /// Cuts the connection under the stream, also one whose reader takes nothing any more.
    cut: Arc<Notify>,
    waker: Option<Waker>,
}

impl Entry {
    fn new() -> Self {
        Self { waiting: VecDeque::new(), size: 0, ended: false, since: Instant::now(), reader: None }
    }

    fn wake(&mut self) {
        if let Some(waker) = self.reader.as_mut().and_then(|reader| reader.waker.take()) {
            waker.wake();
        }
    }
}

impl Streams {
    pub fn new(gone: mpsc::UnboundedSender<StreamId>) -> Self {
        Self(Arc::new(Inner { table: Mutex::default(), gone }))
    }

    pub fn open(&self, id: StreamId) {
        let mut table = self.table();
        table.opened = id;
        table.entries.entry(id).or_insert_with(Entry::new);
    }

    pub fn send(&self, ids: &[StreamId], bytes: &Bytes) {
        let mut table = self.table();
        for id in ids {
            let Some(entry) = table.entries.get_mut(id) else { continue };
            if entry.size + bytes.len() <= BACKLOG {
                entry.size += bytes.len();
                entry.waiting.push_back(bytes.clone());
                entry.wake();
                continue;
            }
            // It fell behind: the connection goes, and with it what waited.
            if let Some(reader) = table.entries.remove(id).and_then(|entry| entry.reader) {
                reader.cut.notify_one();
            }
            self.tell_gone(*id);
        }
    }

    pub fn end(&self, id: StreamId) {
        if let Some(entry) = self.table().entries.get_mut(&id) {
            entry.ended = true;
            entry.wake();
        }
    }

    /// The body of the answer to the request that opened `id`; `cut` ends its connection. `None` when the
    /// stream is over already.
    pub fn claim(&self, id: StreamId, cut: Arc<Notify>) -> Option<LiveBody> {
        let mut table = self.table();
        if id <= table.opened && !table.entries.contains_key(&id) {
            return None;
        }
        let entry = table.entries.entry(id).or_insert_with(Entry::new);
        entry.reader = Some(Reader { cut, waker: None });
        let mut keepalive = interval_at(Instant::now() + KEEPALIVE_EVERY, KEEPALIVE_EVERY);
        keepalive.set_missed_tick_behavior(MissedTickBehavior::Delay);
        Some(LiveBody { id, streams: self.clone(), keepalive })
    }

    /// Ends the streams whose answer never came; called now and then.
    pub fn drop_unclaimed(&self) {
        self.table().entries.retain(|id, entry| {
            let keep = entry.reader.is_some() || entry.since.elapsed() < UNCLAIMED;
            if !keep && !entry.ended {
                self.tell_gone(*id);
            }
            keep
        });
    }

    fn table(&self) -> MutexGuard<'_, Table> {
        self.0.table.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn tell_gone(&self, id: StreamId) {
        // Nobody hears it only while the front ends.
        let _ = self.0.gone.send(id);
    }
}

/// What one reader gets.
pub struct LiveBody {
    id: StreamId,
    streams: Streams,
    keepalive: Interval,
}

impl Body for LiveBody {
    type Data = Bytes;
    type Error = Infallible;

    fn poll_frame(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, Infallible>>> {
        {
            let mut table = self.streams.table();
            let Some(entry) = table.entries.get_mut(&self.id) else { return Poll::Ready(None) };
            if let Some(bytes) = entry.waiting.pop_front() {
                entry.size -= bytes.len();
                return Poll::Ready(Some(Ok(Frame::data(bytes))));
            }
            if entry.ended {
                return Poll::Ready(None);
            }
            if let Some(reader) = entry.reader.as_mut() {
                reader.waker = Some(cx.waker().clone());
            }
        }
        self.keepalive.poll_tick(cx).map(|_| Some(Ok(Frame::data(KEEPALIVE))))
    }
}

impl Drop for LiveBody {
    fn drop(&mut self) {
        if self.streams.table().entries.remove(&self.id).is_some_and(|entry| !entry.ended) {
            self.streams.tell_gone(self.id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use http_body_util::BodyExt;

    fn streams() -> (Streams, mpsc::UnboundedReceiver<StreamId>) {
        let (gone, heard) = mpsc::unbounded_channel();
        (Streams::new(gone), heard)
    }

    async fn next(body: &mut LiveBody) -> Option<Bytes> {
        body.frame().await.map(|frame| frame.unwrap().into_data().unwrap())
    }

    #[tokio::test]
    async fn the_order_and_the_answer_come_in_either_order() {
        let (streams, mut heard) = streams();
        streams.open(1);
        streams.send(&[1], &Bytes::from_static(b"a"));
        let mut first = streams.claim(1, Arc::default()).unwrap();
        let mut second = streams.claim(2, Arc::default()).unwrap();
        streams.open(2);
        streams.send(&[1, 2, 3], &Bytes::from_static(b"b"));
        streams.end(1);
        assert_eq!(next(&mut first).await.unwrap(), "a");
        assert_eq!(next(&mut first).await.unwrap(), "b");
        assert_eq!(next(&mut first).await, None);
        assert_eq!(next(&mut second).await.unwrap(), "b");
        drop(first);
        assert!(heard.try_recv().is_err(), "the hub ended it itself");
        drop(second);
        assert_eq!(heard.try_recv(), Ok(2));
        assert!(streams.table().entries.is_empty());
        assert!(streams.claim(2, Arc::default()).is_none(), "it is over");
    }

    #[tokio::test]
    async fn a_reader_that_falls_behind_is_cut_and_the_others_are_not() {
        let (streams, mut heard) = streams();
        let cut = Arc::new(Notify::new());
        let _stopped = streams.claim(1, cut.clone()).unwrap();
        let mut reads = streams.claim(2, Arc::default()).unwrap();
        (1..=2).for_each(|id| streams.open(id));
        let large = Bytes::from(vec![b'x'; 1024 * 1024]);
        for _ in 0..3 {
            streams.send(&[1, 2], &large);
            assert_eq!(next(&mut reads).await.unwrap().len(), large.len());
        }
        cut.notified().await;
        assert_eq!(heard.try_recv(), Ok(1));
        assert!(heard.try_recv().is_err());
        assert_eq!(streams.table().entries.len(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn a_quiet_stream_gives_a_sign_of_life() {
        let (streams, _heard) = streams();
        let mut body = streams.claim(1, Arc::default()).unwrap();
        let began = Instant::now();
        assert_eq!(next(&mut body).await.unwrap(), KEEPALIVE);
        assert_eq!(next(&mut body).await.unwrap(), KEEPALIVE);
        assert_eq!(began.elapsed(), 2 * KEEPALIVE_EVERY);
    }

    #[tokio::test(start_paused = true)]
    async fn a_stream_whose_answer_never_comes_ends() {
        let (streams, mut heard) = streams();
        (1..=2).for_each(|id| streams.open(id));
        streams.end(2);
        streams.drop_unclaimed();
        assert_eq!(streams.table().entries.len(), 2);
        tokio::time::advance(UNCLAIMED).await;
        streams.drop_unclaimed();
        assert_eq!(heard.try_recv(), Ok(1));
        assert!(heard.try_recv().is_err(), "the hub knows of the one it ended");
        assert!(streams.table().entries.is_empty());
    }
}
