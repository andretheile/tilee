//! Live connections (server-sent events): what a page, a workspace or a connector is told as it happens.
//!
//! Whoever opens one says what it hears; whoever changes something says it once, to a topic. What is told goes to those
//! who hear the topic at that moment, in the order it was told. A slow reader holds nobody up: what waits for it is
//! bounded, and one that falls behind is cut off, connects again and loads the current state.

use std::any::Any;
use std::collections::{HashMap, HashSet, VecDeque};
use std::fmt;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::task::{Context, Poll, Waker};
use std::time::Duration;

use axum::body::{Body, Bytes, HttpBody};
use axum::http::{HeaderValue, header};
use axum::response::{IntoResponse, Response};
use http_body::Frame;
use serde::Serialize;
use tilee_storage::Directory;
use tokio::sync::Notify;
use tokio::time::{Instant, Interval, MissedTickBehavior, interval_at};

use crate::caller::Caller;
use crate::numbers::Numbers;
use crate::refusal::Refusal;

const ALIVE_EVERY: Duration = Duration::from_secs(25);
const ALIVE: Bytes = Bytes::from_static(b": keepalive\n\n");

/// At most this much waits for one reader: two of the largest changes of a tile's contents (1 MB each) and room for the
/// small events around them. A slow reader that keeps up in the end (a phone on a bad network) is never near it.
const BACKLOG: usize = 2 * 1024 * 1024 + 64 * 1024;

/// How long a page waits before it connects again. One that does sends about 25 requests, so many of them come back
/// spread over a time that grows with their number: up to `BROKEN` when a connection just breaks, as nobody knows then
/// whether it was the server or one phone, and up to `ENDED` when the server ends them all.
const COME_BACK: Duration = Duration::from_secs(2);
const COME_BACK_EACH: Duration = Duration::from_millis(25);
const COME_BACK_BROKEN: Duration = Duration::from_secs(10);
const COME_BACK_ENDED: Duration = Duration::from_secs(120);
/// How long a page waits whose connection had to make room for a newer one of the same person.
const COME_BACK_REPLACED: Duration = Duration::from_secs(60);

/// Something that happened, in the form in which it goes out.
#[derive(Clone, Debug, PartialEq)]
pub struct Event {
    pub name: &'static str,
    /// What in the account it is about, such as a tile, for those in the hub who look at it.
    pub about: Option<Arc<str>>,
    says: Says,
}

type ForOne = dyn Fn(Option<&Caller>) -> Bytes + Send + Sync;

#[derive(Clone)]
enum Says {
    /// The same to whoever hears it.
    Same(Bytes),
    /// To each what is for them alone.
    Each(Arc<ForOne>),
}

impl Event {
    /// `data` is something that can always be written as JSON.
    #[must_use]
    pub fn new(name: &'static str, data: &impl Serialize) -> Self {
        Self { name, about: None, says: Says::Same(written(name, data)) }
    }

    /// One whose data is not the same for all who hear it, such as an address that holds for one session. `data` is asked
    /// where the event is told, for each connection with the caller that it is [of](Stream::of), so it has to be quick.
    #[must_use]
    pub fn for_each<T: Serialize>(name: &'static str, data: impl Fn(Option<&Caller>) -> T + Send + Sync + 'static) -> Self {
        Self { name, about: None, says: Says::Each(Arc::new(move |caller| written(name, &data(caller)))) }
    }

    /// Something of this name changed, and whoever shows it asks for it again.
    #[must_use]
    pub fn changed(name: &'static str) -> Self {
        Self::new(name, &serde_json::json!({}))
    }

    #[must_use]
    pub fn about(self, what: &str) -> Self {
        Self { about: Some(what.into()), ..self }
    }
}

fn written(name: &str, data: &impl Serialize) -> Bytes {
    let data = serde_json::to_string(data).unwrap_or_else(|_| "null".to_owned());
    format!("event: {name}\ndata: {data}\n\n").into()
}

impl Says {
    fn to(&self, caller: Option<&Caller>) -> Bytes {
        match self {
            Self::Same(bytes) => bytes.clone(),
            Self::Each(says) => says(caller),
        }
    }
}

impl fmt::Debug for Says {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:?}", self.to(None))
    }
}

/// Those are alike that say the same to whoever is not known.
impl PartialEq for Says {
    fn eq(&self, other: &Self) -> bool {
        self.to(None) == other.to(None)
    }
}

/// What is heard.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Topic {
    /// Everything of an account, for its own pages.
    Account(Arc<str>),
    /// An account's public page.
    Page(Arc<str>),
    /// A public link, by the hash of its secret.
    Link(Arc<str>),
    /// What concerns those who run the server.
    Operators,
    /// The conversations that an account's person has with the server's model, for their pages of those alone.
    Talks(Arc<str>),
}

/// All live connections. Clones are the same ones.
#[derive(Clone)]
pub struct Live(Arc<Inner>);

struct Inner {
    table: Mutex<Table>,
    next: AtomicU64,
    watchers: Mutex<Vec<Watcher>>,
}

type Watcher = Arc<dyn Fn(&Topic, &Event) + Send + Sync>;
type Tells = Arc<dyn Fn(&Event) -> Option<Event> + Send + Sync>;

#[derive(Default)]
struct Table {
    open: HashMap<u64, Open>,
    /// Who hears a topic, and how it is told to them.
    hears: HashMap<Topic, Vec<(u64, Tells)>>,
    ended: bool,
}

struct Open {
    waiting: VecDeque<Bytes>,
    size: usize,
    /// Nothing more comes; what waits still goes out.
    last: bool,
    waker: Option<Waker>,
    topics: HashSet<Topic>,
    caller: Option<Caller>,
    counted: Option<Arc<str>>,
    /// What is let go when it is over.
    kept: Vec<Box<dyn Any + Send>>,
    over: Arc<Notify>,
}

/// Why nothing goes on being sent.
#[derive(Debug, thiserror::Error)]
#[error("the reader fell behind")]
pub struct FellBehind;

impl Default for Live {
    fn default() -> Self {
        Self::new()
    }
}

impl Live {
    #[must_use]
    pub fn new() -> Self {
        Self(Arc::new(Inner { table: Mutex::default(), next: AtomicU64::new(0), watchers: Mutex::default() }))
    }

    /// Has the open connections be among the hub's numbers, by what they hear.
    pub(crate) fn counted(&self, numbers: &Numbers) {
        let hears = |topic: &Topic| match topic {
            Topic::Account(_) => "board",
            Topic::Page(_) => "pages",
            Topic::Link(_) => "public",
            Topic::Operators => "admin",
            Topic::Talks(_) => "chat",
        };
        for bus in ["board", "pages", "public", "admin", "chat"] {
            numbers.of("bus", bus).level("tilee_sse_streams_open", "Open live connections, by what they hear.", &self.0, move |live| {
                let table = live.table.lock().unwrap_or_else(PoisonError::into_inner);
                table.hears.iter().filter(|(topic, _)| hears(topic) == bus).map(|(_, hears)| hears.len()).sum::<usize>() as f64
            });
        }
    }

    /// Tells it to all who hear the topic.
    pub fn tell(&self, topic: &Topic, event: &Event) {
        for watcher in self.watchers().iter() {
            watcher(topic, event);
        }
        let left = {
            let mut table = self.table();
            let to: Vec<_> = table.hears.get(topic).map(|hears| hears.iter().map(|(id, tells)| (*id, Arc::clone(tells))).collect()).unwrap_or_default();
            to.into_iter().filter_map(|(id, tells)| tells(event).and_then(|event| table.send(id, &event))).collect::<Vec<_>>()
        };
        drop(left);
    }

    /// Tells it to everybody who has a page of their own account open.
    pub fn tell_everybody(&self, event: &Event) {
        for account in self.present() {
            self.tell(&Topic::Account(account), event);
        }
    }

    /// Tells it to everybody who has a page of their conversations with the server's model open.
    pub fn tell_all_talks(&self, event: &Event) {
        let topics: Vec<_> = self.table().hears.keys().filter(|topic| matches!(topic, Topic::Talks(_))).cloned().collect();
        for topic in topics {
            self.tell(&topic, event);
        }
    }

    /// The accounts that have a page of their own open. Nobody else hears what is told to an account now.
    #[must_use]
    pub fn present(&self) -> Vec<Arc<str>> {
        let account = |topic: &Topic| if let Topic::Account(account) = topic { Some(Arc::clone(account)) } else { None };
        self.table().hears.keys().filter_map(account).collect()
    }

    /// Has a part of the hub hear everything that is told, whether a page is open or not. It is told where the event
    /// is, so it has to be quick.
    pub fn watch(&self, watcher: impl Fn(&Topic, &Event) + Send + Sync + 'static) {
        self.0.watchers.lock().unwrap_or_else(PoisonError::into_inner).push(Arc::new(watcher));
    }

    /// Opens a connection. What it hears is said on the [`Stream`], which then is the answer to the request.
    #[must_use]
    pub fn open(&self) -> Stream {
        let id = self.0.next.fetch_add(1, Ordering::Relaxed);
        let over = Arc::new(Notify::new());
        let mut table = self.table();
        let hello = format!("retry: {}\n: connected\n\n", come_back(table.open.len() + 1, COME_BACK_BROKEN).as_millis());
        let open = Open {
            waiting: VecDeque::from([hello.into()]),
            size: 0,
            last: table.ended,
            waker: None,
            topics: HashSet::new(),
            caller: None,
            counted: None,
            kept: Vec::new(),
            over: Arc::clone(&over),
        };
        table.open.insert(id, open);
        Stream { live: self.clone(), id, over }
    }

    /// How many hear the topic.
    #[must_use]
    pub fn hearing(&self, topic: &Topic) -> usize {
        self.table().hears.get(topic).map_or(0, Vec::len)
    }

    /// Ends the connections that hear the topic: a page that was switched off, a link that was withdrawn.
    pub fn end(&self, topic: &Topic) {
        let ids: Vec<u64> = self.table().hears.get(topic).map(|hears| hears.iter().map(|(id, _)| *id).collect()).unwrap_or_default();
        self.end_those(&ids, None);
    }

    /// Ends the connections whose caller may no longer act for the account it was opened for: of `account`, or of the
    /// person or token that acts for it, or all. To be asked after a session or a token ended, and now and then, as
    /// another process may have ended it.
    pub(crate) async fn recheck(&self, directory: &Directory, only: Option<&str>) {
        let callers: Vec<(u64, Caller)> = {
            let table = self.table();
            let asked = |caller: &Caller| only.is_none_or(|only| *caller.account == *only || caller.person().is_some_and(|person| **person == *only));
            table.open.iter().filter_map(|(id, open)| open.caller.clone().filter(&asked).map(|caller| (*id, caller))).collect()
        };
        if callers.is_empty() {
            return;
        }
        let ended = directory.look(move |everyone| {
            // One that cannot be checked just now is checked the next time.
            let ended = |caller: &Caller| caller.still(everyone).is_err_and(|refusal| !refusal.status().is_server_error());
            Ok::<_, Refusal>(callers.into_iter().filter(|(_, caller)| ended(caller)).map(|(id, _)| id).collect::<Vec<_>>())
        });
        if let Ok(ended) = ended.await {
            self.end_those(&ended, None);
        }
    }

    /// Ends all of them, for the end of the hub, each with its own time to come back. It returns once the readers have
    /// what they were told, or did not take it in time.
    pub async fn end_all(&self, within: Duration) {
        let ids: Vec<u64> = {
            let mut table = self.table();
            table.ended = true;
            table.open.keys().copied().collect()
        };
        let count = ids.len();
        for id in ids {
            self.end_those(&[id], Some(come_back(count, COME_BACK_ENDED)));
        }
        let until = Instant::now() + within;
        while !self.table().open.is_empty() && Instant::now() < until {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    /// Tells it on every open connection, whatever it hears.
    pub fn tell_all(&self, event: &Event) {
        let left = {
            let mut table = self.table();
            let ids: Vec<u64> = table.open.keys().copied().collect();
            ids.into_iter().filter_map(|id| table.send(id, event)).collect::<Vec<_>>()
        };
        drop(left);
    }

    fn end_those(&self, ids: &[u64], come_back: Option<Duration>) {
        let mut table = self.table();
        for id in ids {
            table.end(*id, come_back);
        }
    }

    fn table(&self) -> MutexGuard<'_, Table> {
        self.0.table.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn watchers(&self) -> Vec<Watcher> {
        self.0.watchers.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }
}

fn come_back(open: usize, latest: Duration) -> Duration {
    let span = COME_BACK_EACH.saturating_mul(u32::try_from(open).unwrap_or(u32::MAX)).min(latest).saturating_sub(COME_BACK);
    COME_BACK + span.mul_f64(crate::chance())
}

impl Table {
    /// Gives it to one connection; what is left of the connection when its reader fell behind.
    fn send(&mut self, id: u64, event: &Event) -> Option<Open> {
        let open = self.open.get_mut(&id).filter(|open| !open.last)?;
        let bytes = event.says.to(open.caller.as_ref());
        if open.size + bytes.len() > BACKLOG {
            return self.remove(id);
        }
        open.size += bytes.len();
        open.waiting.push_back(bytes);
        open.wake();
        None
    }

    fn end(&mut self, id: u64, come_back: Option<Duration>) {
        self.forget_topics(id);
        let Some(open) = self.open.get_mut(&id).filter(|open| !open.last) else { return };
        if let Some(wait) = come_back {
            open.waiting.push_back(format!("retry: {}\n\n", wait.as_millis()).into());
        }
        open.last = true;
        open.over.notify_waiters();
        open.wake();
    }

    /// What it kept is let go by the caller, who has the table no longer by then: it may ask the table itself.
    fn remove(&mut self, id: u64) -> Option<Open> {
        self.forget_topics(id);
        let mut open = self.open.remove(&id)?;
        open.wake();
        open.over.notify_waiters();
        Some(open)
    }

    fn forget_topics(&mut self, id: u64) {
        let topics = self.open.get_mut(&id).map(|open| std::mem::take(&mut open.topics)).unwrap_or_default();
        for topic in topics {
            if let Some(hears) = self.hears.get_mut(&topic) {
                hears.retain(|(other, _)| *other != id);
                if hears.is_empty() {
                    self.hears.remove(&topic);
                }
            }
        }
    }
}

impl Open {
    fn wake(&mut self) {
        if let Some(waker) = self.waker.take() {
            waker.wake();
        }
    }
}

/// One live connection. It is open until its reader leaves, or the hub ends it.
pub struct Stream {
    live: Live,
    id: u64,
    over: Arc<Notify>,
}

impl Stream {
    /// It ends when the caller may no longer act for the account: a session that ended, a token that was replaced.
    #[must_use]
    pub fn of(self, caller: &Caller) -> Self {
        self.with(|open| open.caller = Some(caller.clone()));
        self
    }

    /// At most `most` with this name are open. One more ends the oldest, whose page then waits before it comes back.
    #[must_use]
    pub fn at_most(self, most: usize, name: &str) -> Self {
        {
            let mut table = self.live.table();
            let mut same: Vec<u64> = table.open.iter().filter(|(_, open)| !open.last && open.counted.as_deref() == Some(name)).map(|(id, _)| *id).collect();
            same.sort_unstable();
            for id in same.iter().take((same.len() + 1).saturating_sub(most)) {
                table.end(*id, Some(COME_BACK_REPLACED));
            }
        }
        self.with(|open| open.counted = Some(name.into()));
        self
    }

    /// Hands on what is told to the topic from now on.
    #[must_use]
    pub fn hearing(self, topic: Topic) -> Self {
        self.hearing_as(topic, |event| Some(event.clone()))
    }

    /// The same, for a reader who is told it in another way, or some of it only. `tells` is asked where the event is, so
    /// it has to be quick.
    #[must_use]
    pub fn hearing_as(self, topic: Topic, tells: impl Fn(&Event) -> Option<Event> + Send + Sync + 'static) -> Self {
        {
            let mut table = self.live.table();
            if let Some(open) = table.open.get_mut(&self.id).filter(|open| !open.last)
                && open.topics.insert(topic.clone())
            {
                table.hears.entry(topic).or_default().push((self.id, Arc::new(tells)));
            }
        }
        self
    }

    /// Keeps something until it is over, such as a place that is taken.
    #[must_use]
    pub fn keeping(self, what: impl Any + Send) -> Self {
        self.with(|open| open.kept.push(Box::new(what)));
        self
    }

    /// For telling this one alone.
    #[must_use]
    pub fn line(&self) -> Line {
        Line { live: self.live.clone(), id: self.id, over: Arc::clone(&self.over) }
    }

    fn with(&self, change: impl FnOnce(&mut Open)) {
        if let Some(open) = self.live.table().open.get_mut(&self.id) {
            change(open);
        }
    }
}

/// The hub's end of one connection. After its end nothing here does anything.
#[derive(Clone)]
pub struct Line {
    live: Live,
    id: u64,
    over: Arc<Notify>,
}

impl Line {
    pub fn tell(&self, event: &Event) {
        let left = self.live.table().send(self.id, event);
        drop(left);
    }

    pub fn end(&self) {
        self.live.end_those(&[self.id], None);
    }

    /// Waits until it is over.
    pub async fn over(&self) {
        loop {
            let over = self.over.notified();
            if self.live.table().open.get(&self.id).is_none_or(|open| open.last) {
                return;
            }
            over.await;
        }
    }
}

impl IntoResponse for Stream {
    fn into_response(self) -> Response {
        let mut alive = interval_at(Instant::now() + ALIVE_EVERY, ALIVE_EVERY);
        alive.set_missed_tick_behavior(MissedTickBehavior::Delay);
        let mut response = Response::new(Body::new(Told { stream: self, alive }));
        let headers = response.headers_mut();
        headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/event-stream; charset=utf-8"));
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        // So that a proxy in front passes each event on at once.
        headers.insert("x-accel-buffering", HeaderValue::from_static("no"));
        response
    }
}

/// It is over when the answer to its request is gone, or never became one (the request asked for the headers alone).
impl Drop for Stream {
    fn drop(&mut self) {
        let left = self.live.table().remove(self.id);
        drop(left);
    }
}

struct Told {
    stream: Stream,
    alive: Interval,
}

impl HttpBody for Told {
    type Data = Bytes;
    type Error = FellBehind;

    fn poll_frame(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, FellBehind>>> {
        {
            let mut table = self.stream.live.table();
            // The error ends the connection, with whatever the reader has not taken.
            let Some(open) = table.open.get_mut(&self.stream.id) else { return Poll::Ready(Some(Err(FellBehind))) };
            if let Some(bytes) = open.waiting.pop_front() {
                open.size = open.size.saturating_sub(bytes.len());
                return Poll::Ready(Some(Ok(Frame::data(bytes))));
            }
            if open.last {
                return Poll::Ready(None);
            }
            open.waker = Some(cx.waker().clone());
        }
        self.alive.poll_tick(cx).map(|_| Some(Ok(Frame::data(ALIVE))))
    }
}

impl fmt::Debug for Live {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Live({} open)", self.table().open.len())
    }
}
