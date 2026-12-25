//! The queue of the pictures that wait to be drawn. Each takes a processor for up to some seconds, so half of them draw and
//! the others are for everything else; and no account can hold up the pictures of the others.

use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tilee_kit::numbers::{Count, Numbers, Times};
use tilee_kit::{Answer, Kit, Log};
use tokio::sync::oneshot;
use tokio::time::Instant;

use super::arriving::busy;
use super::picture::{self, Drawn, NoPicture, Original};

/// So many wait at once, of all accounts.
const WAIT: usize = 8;
/// So many of an account are here at once, waiting or being drawn.
const OF_AN_ACCOUNT: usize = 2;

pub struct Lane {
    /// The program that draws one.
    program: PathBuf,
    time: Duration,
    log: Log,
    line: Arc<Mutex<Line>>,
    counts: Counts,
}

struct Counts {
    full: Count,
    account_full: Count,
    waited: Times,
    drawn: Count,
    no_picture: Count,
    timed_out: Count,
    memory: Count,
    failed: Count,
}

struct Line {
    /// So many are drawn at once.
    at_once: usize,
    drawing: usize,
    /// Those that have something here. Of two that wait, the one goes first whose last picture was begun longer ago.
    accounts: HashMap<Arc<str>, Account>,
    /// One more for each that comes or begins.
    time: u64,
}

#[derive(Default)]
struct Account {
    here: usize,
    began: u64,
    waits: VecDeque<Waits>,
}

struct Waits {
    since: u64,
    begins: oneshot::Sender<()>,
}

/// The place of one picture, until it is drawn or nobody wants it any more.
struct Place {
    line: Arc<Mutex<Line>>,
    account: Arc<str>,
    since: u64,
}

impl Lane {
    pub fn new(kit: &Kit, program: PathBuf) -> Self {
        let processors = std::thread::available_parallelism().map_or(1, usize::from);
        Self::with(program, (processors / 2).max(1), picture::TIME, &kit.numbers, &kit.log)
    }

    fn with(program: PathBuf, at_once: usize, time: Duration, numbers: &Numbers, log: &Log) -> Self {
        let line = Arc::new(Mutex::new(Line { at_once, drawing: 0, accounts: HashMap::new(), time: 0 }));
        numbers.level("tilee_picture_lane_waiting", "Pictures waiting in the lane to be drawn anew.", &line, |line| lock(line).waiting() as f64);
        numbers.level("tilee_picture_lane_drawing", "Pictures being drawn anew now.", &line, |line| lock(line).drawing as f64);
        let refused = |why| numbers.of("reason", why).count("tilee_picture_lane_refused_total", "Pictures refused: the lane was full, or the account had its places in it.");
        let [full, account_full] = ["lane_full", "account"].map(refused);
        let waited = numbers.times("tilee_picture_lane_wait_ms", "How long a picture waited in the lane before its drawing began, in milliseconds.");
        let ended = |how| numbers.of("outcome", how).count("tilee_pictures_total", "Pictures the lane took, by how their drawing ended.");
        let [drawn, no_picture, timed_out, memory, failed] = ["drawn", "not_picture", "timed_out", "memory", "failed"].map(ended);
        Self { program, time, log: log.clone(), line, counts: Counts { full, account_full, waited, drawn, no_picture, timed_out, memory, failed } }
    }

    /// Draws a picture of an account in its turn: 503 `busy` when too many wait. It ends when nobody waits for the answer.
    pub async fn draw(&self, account: &Arc<str>, given: &Original<'_>) -> Answer<Result<Drawn, NoPicture>> {
        let (place, begins) = self.enter(account)?;
        let came = Instant::now();
        // The other end is only dropped with the place.
        _ = begins.await;
        self.counts.waited.took(came.elapsed());
        let drawn = picture::draw(&self.program, given, self.time).await.unwrap_or_else(|error| {
            self.log.warn("pictures.not-started", &[("error", &error)]);
            Err(NoPicture::Unavailable)
        });
        drop(place);
        match &drawn {
            Ok(_) => self.counts.drawn.up(),
            Err(NoPicture::TooSlow) => self.counts.timed_out.up(),
            Err(NoPicture::TooMuchMemory) => self.counts.memory.up(),
            Err(NoPicture::Broke | NoPicture::Unavailable) => self.counts.failed.up(),
            Err(_) => self.counts.no_picture.up(),
        }
        if let Err(why @ (NoPicture::TooSlow | NoPicture::TooMuchMemory | NoPicture::Broke)) = &drawn {
            self.log.warn("pictures.not-drawn", &[("account", &format_args!("@{account}")), ("why", why)]);
        }
        Ok(drawn)
    }

    fn enter(&self, account: &Arc<str>) -> Answer<(Place, oneshot::Receiver<()>)> {
        let mut line = lock(&self.line);
        if line.accounts.get(account).is_some_and(|account| account.here >= OF_AN_ACCOUNT) {
            self.counts.account_full.up();
            return Err(busy(format!("{OF_AN_ACCOUNT} pictures of this account are being drawn or wait for it; give it again when one is done")));
        }
        if line.waiting() >= WAIT {
            self.counts.full.up();
            return Err(busy(format!("{WAIT} pictures wait to be drawn already; give it again in a moment")));
        }
        let (begins, turn) = oneshot::channel();
        let since = line.tick();
        let own = line.accounts.entry(Arc::clone(account)).or_default();
        own.here += 1;
        own.waits.push_back(Waits { since, begins });
        line.go_on();
        Ok((Place { line: Arc::clone(&self.line), account: Arc::clone(account), since }, turn))
    }
}

impl Line {
    fn waiting(&self) -> usize {
        self.accounts.values().map(|account| account.waits.len()).sum()
    }

    fn tick(&mut self) -> u64 {
        self.time += 1;
        self.time
    }

    /// Has begin what may.
    fn go_on(&mut self) {
        while self.drawing < self.at_once {
            let now = self.tick();
            let waiting = self.accounts.values_mut().filter_map(|account| Some(((account.began, account.waits.front()?.since), account)));
            let Some((_, account)) = waiting.min_by_key(|(turn, _)| *turn) else { return };
            let Some(next) = account.waits.pop_front() else { return };
            account.began = now;
            self.drawing += 1;
            // Whoever went away meanwhile gives the place back at once.
            _ = next.begins.send(());
        }
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        let mut line = lock(&self.line);
        let Some(own) = line.accounts.get_mut(&self.account) else { return };
        own.here -= 1;
        let waited = own.waits.iter().position(|waits| waits.since == self.since);
        if let Some(at) = waited {
            own.waits.remove(at);
        }
        if own.here == 0 {
            line.accounts.remove(&self.account);
        }
        if waited.is_none() {
            line.drawing -= 1;
            line.go_on();
        }
    }
}

fn lock(line: &Mutex<Line>) -> MutexGuard<'_, Line> {
    line.lock().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use tempfile::TempDir;
    use tilee_kit::numbers::Value;

    use super::super::picture::Kind;
    use super::*;

    /// A lane in which a stand-in draws, which does what the picture says.
    struct Drawing {
        lane: Lane,
        folder: TempDir,
        numbers: Numbers,
        log: Arc<Mutex<Vec<String>>>,
    }

    impl Drawing {
        fn new(program: &str, at_once: usize, time: Duration) -> Arc<Self> {
            let (numbers, log) = (Numbers::default(), Arc::new(Mutex::new(Vec::new())));
            let lines = Arc::clone(&log);
            let writes = Log::new(Box::new(move |line: String| lines.lock().unwrap().push(line.split_once(' ').unwrap().1.to_owned())));
            Arc::new(Self { lane: Lane::with(program.into(), at_once, time, &numbers, &writes), folder: tempfile::tempdir().unwrap(), numbers, log })
        }

        /// Has the account's picture be drawn, which is already in the line when this answers.
        async fn draws(self: &Arc<Self>, account: &str, picture: &str) -> tokio::task::JoinHandle<Result<Result<Drawn, NoPicture>, String>> {
            let (this, account, picture) = (Arc::clone(self), Arc::<str>::from(account), picture.to_owned());
            let drawing = tokio::spawn(async move {
                let name = super::super::new_id();
                let (file, to) = (this.folder.path().join(&name), this.folder.path().join(format!("{name}.picture")));
                std::fs::write(&file, picture).unwrap();
                let drawn = this.lane.draw(&account, &Original { file: &file, kind: Kind::Png, to: &to, most: 20 << 20 }).await;
                drawn.map_err(|refusal| refusal.to_string())
            });
            tokio::task::yield_now().await;
            drawing
        }

        fn number(&self, name: &str, label: &str) -> f64 {
            let all = self.numbers.read();
            let values = &all.iter().find(|number| number.name == name).unwrap().values;
            match values.iter().find(|(labels, _)| label.is_empty() || labels[0].1 == label).unwrap().1 {
                Value::Level(level) => level,
                Value::Count(count) => count as f64,
                Value::Times(times) => times.count() as f64,
            }
        }

        fn log(&self) -> Vec<String> {
            std::mem::take(&mut self.log.lock().unwrap())
        }
    }

    const STAND_IN: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/tiles/draws-pictures.sh");
    const LONG: Duration = Duration::from_secs(60);

    #[tokio::test]
    async fn accounts_take_turns_and_only_so_many_wait() {
        let drawing = Drawing::new(STAND_IN, 1, LONG);
        let order = Arc::new(Mutex::new(Vec::new()));
        let mut all = Vec::new();
        for (account, picture) in [("ann", "sleep 0.3"), ("ann", ""), ("bob", ""), ("bob", ""), ("cyd", ""), ("dan", ""), ("eve", ""), ("fay", ""), ("gus", "")] {
            let (drawn, order) = (drawing.draws(account, picture).await, Arc::clone(&order));
            all.push(tokio::spawn(async move {
                drawn.await.unwrap().unwrap().unwrap();
                order.lock().unwrap().push(account);
            }));
        }
        assert_eq!([drawing.number("tilee_picture_lane_waiting", ""), drawing.number("tilee_picture_lane_drawing", "")], [8.0, 1.0]);
        let refused = drawing.draws("ann", "").await.await.unwrap().unwrap_err();
        assert!(refused.starts_with("busy: 2 pictures of this account"), "{refused}");
        let refused = drawing.draws("hal", "").await.await.unwrap().unwrap_err();
        assert!(refused.starts_with("busy: 8 pictures wait"), "{refused}");
        for one in all {
            one.await.unwrap();
        }
        // After ann's first come those who had none yet.
        assert_eq!(*order.lock().unwrap(), ["ann", "bob", "cyd", "dan", "eve", "fay", "gus", "ann", "bob"]);
        assert!(lock(&drawing.lane.line).accounts.is_empty());
        assert_eq!(["lane_full", "account"].map(|why| drawing.number("tilee_picture_lane_refused_total", why)), [1.0, 1.0]);
        assert_eq!([drawing.number("tilee_picture_lane_wait_ms", ""), drawing.number("tilee_pictures_total", "drawn")], [9.0, 9.0]);
        assert_eq!([drawing.number("tilee_picture_lane_waiting", ""), drawing.number("tilee_picture_lane_drawing", "")], [0.0, 0.0]);
    }

    #[tokio::test]
    async fn one_that_nobody_waits_for_gives_its_place_back() {
        let drawing = Drawing::new(STAND_IN, 2, LONG);
        let (first, second) = (drawing.draws("ann", "spin").await, drawing.draws("bob", "spin").await);
        let (third, fourth) = (drawing.draws("ann", "spin").await, drawing.draws("cyd", "").await);
        third.abort();
        assert!(third.await.unwrap_err().is_cancelled());
        assert_eq!([drawing.number("tilee_picture_lane_waiting", ""), drawing.number("tilee_picture_lane_drawing", "")], [1.0, 2.0]);
        first.abort();
        assert!(fourth.await.unwrap().unwrap().is_ok());
        second.abort();
        _ = second.await;
        assert!(lock(&drawing.lane.line).accounts.is_empty());
    }

    #[tokio::test]
    async fn a_picture_beyond_its_time_is_ended_and_the_next_one_drawn() {
        let drawing = Drawing::new(STAND_IN, 1, Duration::from_millis(500));
        let (slow, next) = (drawing.draws("ann", "spin").await, drawing.draws("bob", "").await);
        assert_eq!(slow.await.unwrap(), Ok(Err(NoPicture::TooSlow)));
        assert_eq!(next.await.unwrap(), Ok(Ok(Drawn { mime: "image/png", bytes: 6, width: 1, height: 1, frames: 1 })));
        assert_eq!([drawing.number("tilee_pictures_total", "timed_out"), drawing.number("tilee_pictures_total", "drawn")], [1.0, 1.0]);
        assert_eq!(drawing.log().len(), 1);
    }

    #[tokio::test]
    async fn the_program_is_told_nothing_and_what_it_says_is_understood() {
        let drawing = Drawing::new(STAND_IN, 1, LONG);
        // How many names its environment has.
        for (picture, no_picture, outcome) in [
            ("env", NoPicture::Frames(0), "not_picture"),
            ("say {\"refusal\":\"invalid\"}", NoPicture::Invalid, "not_picture"),
            ("say {\"refusal\":\"size\",\"found\":30000000}", NoPicture::Size(20 << 20), "not_picture"),
            ("say {\"refusal\":\"frame_pixels\",\"found\":400000000}", NoPicture::FramePixels(400_000_000), "not_picture"),
            ("end ABRT", NoPicture::TooMuchMemory, "memory"),
            ("end XCPU", NoPicture::TooSlow, "timed_out"),
            ("end SEGV", NoPicture::Broke, "failed"),
            ("say what?", NoPicture::Broke, "failed"),
        ] {
            let before = drawing.number("tilee_pictures_total", outcome);
            assert_eq!(drawing.draws("ann", picture).await.await.unwrap(), Ok(Err(no_picture)), "{picture}");
            assert_eq!(drawing.number("tilee_pictures_total", outcome), before + 1.0, "{picture}");
        }
        // What is wrong with a picture is no news for the operator.
        assert_eq!(drawing.log().len(), 4);
    }

    #[tokio::test]
    async fn without_the_program_there_are_no_pictures() {
        let drawing = Drawing::new("/nowhere/tilee-picture", 1, LONG);
        assert!(!Path::new("/nowhere").exists());
        assert_eq!(drawing.draws("ann", "").await.await.unwrap(), Ok(Err(NoPicture::Unavailable)));
        assert_eq!(drawing.log(), ["warn  pictures.not-started error=\"No such file or directory (os error 2)\""]);
    }
}
