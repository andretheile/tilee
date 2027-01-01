//! Who waits for a model, and who goes first. A model writes few answers at once, mostly one. What somebody reads as it is
//! written goes before what an agent does by itself, and a short question has a place of its own where a model has one
//! ([`Places::beside`]), so that nobody waits for minutes until a tile is built to hear how long an egg is boiled.
//!
//! An account has one answer at a time of each kind, so that nobody who asks for much keeps the others waiting: what it
//! asks next comes after those who waited meanwhile.

use std::collections::HashSet;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tokio::sync::watch;
use tokio::time::Instant;

/// For so long an agent that works by itself lets those go first who came after it.
const PATIENCE: Duration = Duration::from_secs(2 * 60);

/// How many answers a model writes at once.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Places {
    /// For whatever is asked.
    pub all: usize,
    /// For short questions alone, beside those.
    pub beside: usize,
    /// How many tokens all of them have together.
    pub room: usize,
}

/// What is asked, as far as its turn depends on it.
#[derive(Clone, Debug)]
pub(crate) struct Asks {
    pub account: Arc<str>,
    /// Somebody waits for the answer, and reads it as it comes.
    pub is_read: bool,
    /// It takes little of what the model reads at once, and may go beside a long one.
    pub is_short: bool,
    /// How many tokens it is, guessed with caution, so that the answer has room in it too.
    pub tokens: usize,
}

/// How long it is until somebody's turn: how many other people come before them. None once it is their turn.
pub(crate) type Before = Option<usize>;

/// The queue before one model.
#[derive(Debug)]
pub(crate) struct Queue(Mutex<Now>);

#[derive(Debug)]
struct Now {
    places: Places,
    last: u64,
    /// In the order in which they came.
    waits: Vec<Waits>,
    goes: Vec<Goes>,
}

#[derive(Debug)]
struct Waits {
    id: u64,
    asks: Asks,
    /// When nothing of its account was before it any more, and the place of that among all such moments.
    since: Option<(Instant, u64)>,
    before: watch::Sender<Before>,
}

#[derive(Debug)]
struct Goes {
    id: u64,
    asks: Asks,
    is_beside: bool,
}

/// A place in the queue, and then at the model, until it is dropped.
#[derive(Debug)]
pub(crate) struct Ticket {
    queue: Arc<Queue>,
    id: u64,
    before: watch::Receiver<Before>,
}

impl Default for Queue {
    fn default() -> Self {
        Self(Mutex::new(Now { places: Places { all: 1, beside: 0, room: 0 }, last: 0, waits: Vec::new(), goes: Vec::new() }))
    }
}

impl Queue {
    /// Somebody asks a model that has so many places now. `before` is told whenever more or fewer come before them.
    pub fn joins(self: &Arc<Self>, places: Places, asks: Asks, before: watch::Sender<Before>) -> Ticket {
        let mut now = self.now();
        now.places = places;
        now.last += 1;
        let (id, hears) = (now.last, before.subscribe());
        // Until it is known otherwise it is nobody's turn.
        before.send_replace(Some(0));
        now.waits.push(Waits { id, asks, since: None, before });
        now.calls();
        drop(now);
        Ticket { queue: Arc::clone(self), id, before: hears }
    }

    fn now(&self) -> MutexGuard<'_, Now> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Ticket {
    /// Waits until it is its turn.
    pub async fn comes(&mut self) {
        // The queue has the other end until then.
        _ = self.before.wait_for(Option::is_none).await;
    }
}

impl Drop for Ticket {
    fn drop(&mut self) {
        let mut now = self.queue.now();
        now.waits.retain(|waits| waits.id != self.id);
        now.goes.retain(|goes| goes.id != self.id);
        now.calls();
    }
}

impl Now {
    /// Whether this takes the place beside the others, where the model has one.
    fn is_short(&self, asks: &Asks) -> bool {
        asks.is_short && self.places.beside > 0
    }

    /// Lets everybody go for whom there is a place, and tells the others how many are before them.
    fn calls(&mut self) {
        let at = Instant::now();
        while let Some((next, is_beside)) = self.next(at) {
            let Waits { id, asks, before, .. } = self.waits.remove(next);
            self.goes.push(Goes { id, asks, is_beside });
            before.send_replace(None);
        }
        for waits in &self.waits {
            let before = self.before(waits, at);
            waits.before.send_if_modified(|told| told.replace(before) != Some(before));
        }
    }

    /// Whose turn it is, and whether beside the others.
    fn next(&mut self, at: Instant) -> Option<(usize, bool)> {
        let (beside, all) = self.goes.iter().fold((0, 0), |(beside, all), goes| if goes.is_beside { (beside + 1, all) } else { (beside, all + 1) });
        let (is_free_beside, is_free) = (beside < self.places.beside, all < self.places.all);
        let mut has: HashSet<(Arc<str>, bool)> = self.goes.iter().map(|Goes { asks, .. }| (Arc::clone(&asks.account), self.is_short(asks))).collect();
        let mut first: Option<((Instant, u64), usize, bool)> = None;
        for n in 0..self.waits.len() {
            let is_short = self.is_short(&self.waits[n].asks);
            if !has.insert((Arc::clone(&self.waits[n].asks.account), is_short)) {
                continue;
            }
            let (waits, last) = (&mut self.waits[n], &mut self.last);
            waits.since.get_or_insert_with(|| {
                *last += 1;
                (at, *last)
            });
            let (due, is_beside) = (waits.due(at), is_short && is_free_beside);
            if (is_beside || is_free) && first.is_none_or(|(before, ..)| due < before) {
                first = Some((due, n, is_beside));
            }
        }
        // Two that do not fit together take the room from each other again and again, and both are many times slower. So the
        // next one waits until there is room, and nobody goes before it meanwhile, or that might never be.
        let (_, n, is_beside) = first?;
        let has = self.goes.iter().map(|goes| self.size(&goes.asks)).sum::<usize>();
        (self.goes.is_empty() || has + self.size(&self.waits[n].asks) <= self.places.room).then_some((n, is_beside))
    }

    /// How much of the room this takes. However long a conversation is guessed to be, it fits where nothing is beside it.
    fn size(&self, asks: &Asks) -> usize {
        asks.tokens.min(self.places.room / self.places.all)
    }

    /// How many other people come before this one: those who wait for the same place and go first, and who has it now.
    fn before(&self, waits: &Waits, at: Instant) -> usize {
        let is_short = self.is_short(&waits.asks);
        let is_before = |of: &&Waits| (!is_short || self.is_short(&of.asks)) && of.due(at) < waits.due(at);
        let mut others: HashSet<&str> = self.waits.iter().filter(is_before).map(|of| &*of.asks.account).collect();
        // One of those who have a place has to be done first. With several nobody knows who that will be.
        let is_same = |goes: &&Goes| goes.is_beside == is_short;
        // Where nobody has a place of its kind, it waits for the room that the others have.
        let is_for_room = !self.goes.iter().any(|goes| is_same(&goes));
        let mut have = self.goes.iter().filter(|goes| is_for_room || is_same(goes)).map(|goes| &*goes.asks.account);
        others.remove(&*waits.asks.account);
        if let Some(has) = have.find(|has| *has != &*waits.asks.account && !others.contains(has)) {
            others.insert(has);
        }
        others.len()
    }
}

impl Waits {
    /// Of two, the one goes first for which this is less.
    fn due(&self, at: Instant) -> (Instant, u64) {
        let (since, order) = self.since.unwrap_or((at, u64::MAX));
        (since + if self.asks.is_read { Duration::ZERO } else { PATIENCE }, order)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ONE: Places = Places { all: 1, beside: 0, room: 100 };
    const BESIDE: Places = Places { all: 1, beside: 1, room: 100 };

    /// Whoever asks in a test: what they read is written with a question mark, and a short one with two.
    struct Asked {
        ticket: Ticket,
        before: watch::Receiver<Before>,
    }

    fn asks(queue: &Arc<Queue>, places: Places, what: &str) -> Asked {
        asks_much(queue, places, what, 1)
    }

    fn asks_much(queue: &Arc<Queue>, places: Places, what: &str, tokens: usize) -> Asked {
        let account = what.trim_end_matches('?').into();
        let (tells, before) = watch::channel(None);
        Asked { ticket: queue.joins(places, Asks { account, is_read: what.ends_with('?'), is_short: what.ends_with("??"), tokens }, tells), before }
    }

    fn stand<const N: usize>(all: [&Asked; N]) -> [Before; N] {
        all.map(|asked| *asked.before.borrow())
    }

    #[tokio::test(start_paused = true)]
    async fn what_somebody_reads_goes_before_what_an_agent_does_by_itself() {
        let queue = Arc::default();
        let build = asks(&queue, ONE, "ben");
        let other = asks(&queue, ONE, "carl");
        tokio::time::advance(Duration::from_secs(60)).await;
        let chat = asks(&queue, ONE, "anna?");
        assert_eq!(stand([&build, &other, &chat]), [None, Some(2), Some(1)]);
        drop(build);
        assert_eq!(stand([&other, &chat]), [Some(1), None]);
        // But not for ever.
        tokio::time::advance(Duration::from_secs(90)).await;
        let late = asks(&queue, ONE, "ben?");
        assert_eq!(stand([&other, &late]), [Some(1), Some(2)]);
        drop(chat);
        assert_eq!(stand([&other, &late]), [None, Some(1)]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_short_question_has_a_place_beside_a_long_answer() {
        let queue = Arc::default();
        let build = asks(&queue, BESIDE, "ben");
        // Also where the long one is their own.
        let [first, second, third] = ["ben??", "anna??", "carl??"].map(|what| asks(&queue, BESIDE, what));
        let waits = asks(&queue, BESIDE, "anna");
        assert_eq!(stand([&build, &first, &second, &third, &waits]), [None, None, Some(1), Some(2), Some(2)]);
        drop(first);
        assert_eq!(stand([&second, &third, &waits]), [None, Some(1), Some(2)]);
        // Nobody has anything long to ask, so two short ones go at once.
        drop((build, waits));
        assert_eq!(stand([&second, &third]), [None, None]);
        // One that is long has the same place as what agents ask.
        let (long, short) = (asks(&queue, BESIDE, "dora?"), asks(&queue, BESIDE, "emil??"));
        drop(second);
        assert_eq!(stand([&third, &long, &short]), [None, Some(1), None]);
    }

    #[tokio::test(start_paused = true)]
    async fn what_does_not_fit_beside_the_others_waits_until_it_does() {
        let queue = Arc::default();
        let build = asks_much(&queue, BESIDE, "ben", 500);
        let chat = asks_much(&queue, BESIDE, "anna??", 10);
        assert_eq!(stand([&build, &chat]), [None, Some(1)]);
        drop(build);
        let build = asks_much(&queue, BESIDE, "ben", 95);
        assert_eq!(stand([&chat, &build]), [None, Some(1)]);
        // Short ones that come after it go first for a while, and then no longer.
        let second = asks_much(&queue, BESIDE, "carl??", 10);
        assert_eq!(stand([&second, &build]), [None, Some(1)]);
        tokio::time::advance(PATIENCE).await;
        drop(second);
        let late = asks_much(&queue, BESIDE, "dora??", 10);
        assert_eq!(stand([&chat, &build, &late]), [None, Some(1), Some(1)]);
        drop(chat);
        assert_eq!(stand([&build, &late]), [None, Some(1)]);
    }

    #[tokio::test(start_paused = true)]
    async fn an_account_has_one_answer_at_a_time() {
        let queue = Arc::default();
        let two = Places { all: 2, beside: 0, room: 200 };
        let [first, second, third] = [(); 3].map(|()| asks(&queue, two, "anna"));
        let ben = asks(&queue, two, "ben");
        assert_eq!(stand([&first, &second, &third, &ben]), [None, Some(1), Some(1), None]);
        let carl = asks(&queue, two, "carl");
        // Her next one comes after him, who came after it.
        drop(first);
        assert_eq!(stand([&second, &carl]), [Some(1), None]);
        drop(ben);
        assert_eq!(stand([&second, &third]), [None, Some(1)]);
        drop((second, carl));
        assert_eq!(stand([&third]), [None]);
    }

    #[tokio::test(start_paused = true)]
    async fn nobody_else_is_before_whoever_waits_for_themselves() {
        let queue = Arc::default();
        let (build, chat) = (asks(&queue, ONE, "anna"), asks(&queue, ONE, "anna?"));
        assert_eq!(stand([&build, &chat]), [None, Some(0)]);
    }

    #[tokio::test(start_paused = true)]
    async fn whoever_leaves_lets_the_next_one_go() {
        let queue = Arc::default();
        let (ben, anna, mut carl) = (asks(&queue, ONE, "ben?"), asks(&queue, ONE, "anna?"), asks(&queue, ONE, "carl?"));
        assert_eq!(stand([&anna, &carl]), [Some(1), Some(2)]);
        drop(anna);
        assert_eq!(stand([&carl]), [Some(1)]);
        drop(ben);
        carl.ticket.comes().await;
        // A model that has more places now has them at once.
        let (next, more) = (asks(&queue, ONE, "ben?"), asks(&queue, BESIDE, "dora??"));
        assert_eq!(stand([&carl, &next, &more]), [None, Some(1), None]);
    }
}
