//! Keeps the vectors as the boards and the library are: a round takes in whatever changed, one text after the other, so that
//! a search never waits for more than one of them at the service.

use std::collections::{BTreeSet, HashSet};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tilee_boards::{Boards, Stored, Tile, View};
use tilee_kit::{Answer, Deleted, Kit, Refusal, aside};
use tilee_rules::names::TileName;
use tilee_search::{Prepared, Vectors, prepare};
use tokio::time::{Instant, sleep};

use crate::kept::{Kept, Of};
use crate::model::{Model, Read};
use crate::service::{Service, Unanswered, Vector};
use crate::waiting::{Next, Waiting};
use crate::{Library, Text, Thing};

const ROUND: &str = "index";
/// How often a round comes by itself. It asks the service which model it has, and the library what it shows: what an operator
/// does there from the command line, nobody tells the hub.
const EVERY: Duration = Duration::from_secs(10 * 60);
/// When a round comes after one that failed, and twice as long after each that fails then, up to [`EVERY`].
const AGAIN: Duration = Duration::from_secs(5);

pub struct Index {
    pub kit: Arc<Kit>,
    pub boards: Boards,
    service: Service,
    library: Box<dyn Library>,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    /// The one that the service had last, also while it is away.
    model: Option<Arc<Model>>,
    /// Whether the service was there in the last round.
    is_there: bool,
    library: Option<TakenIn>,
    library_changes: u64,
    waiting: Waiting,
    /// How many rounds failed since one that did not.
    failed: u32,
}

/// The library with a vector for all that it shows.
struct TakenIn {
    vectors: Arc<Vectors>,
    /// How often the library had changed before.
    changes: u64,
    at: Instant,
}

/// What a request is compared by.
pub struct Ready {
    pub model: Arc<Model>,
    pub library: Arc<Vectors>,
}

/// Why a round did not get to its end.
#[derive(Debug, thiserror::Error)]
enum Stopped {
    #[error(transparent)]
    Unanswered(#[from] Unanswered),
    #[error("{0}")]
    Broke(Refusal),
}

impl From<Refusal> for Stopped {
    fn from(broke: Refusal) -> Self {
        Self::Broke(broke)
    }
}

impl Index {
    /// Begins with the rounds.
    pub fn begin(kit: &Arc<Kit>, boards: &Boards, service: Service, library: Box<dyn Library>) -> Arc<Self> {
        let index = Arc::new(Self { kit: Arc::clone(kit), boards: boards.clone(), service, library, state: Mutex::default() });
        // The kit has what is told here, so this must not have the kit.
        let weak = Arc::downgrade(&index);
        kit.on(move |stored: &Stored| {
            if let Some(index) = weak.upgrade().filter(|_| stored.view == View::Published) {
                index.published(stored);
            }
        });
        let weak = Arc::downgrade(&index);
        kit.on(move |Deleted { account }| {
            if let Some(index) = weak.upgrade() {
                let mut state = index.state();
                state.waiting.forget(account);
                state.model.iter().for_each(|model| model.forget(account));
            }
        });
        kit.numbers.level("tilee_index_accounts_pending", "Accounts whose tiles wait to be found by meaning.", &index, |index| index.state().waiting.len() as f64);
        let of = Arc::clone(&index);
        kit.work.every(ROUND, EVERY, move || Arc::clone(&of).round()).soon();
        index
    }

    /// What a request is compared by, while that is all there is to compare it with.
    pub fn ready(&self) -> Option<Ready> {
        let state = self.state();
        let library = state.library.as_ref().filter(|library| state.is_there && library.changes == state.library_changes)?;
        Some(Ready { model: Arc::clone(state.model.as_ref()?), library: Arc::clone(&library.vectors) })
    }

    /// The vector of a request, if the service has it soon enough.
    pub async fn request(&self, model: &Model, text: &str) -> Option<Vector> {
        let made = self.service.request(text, &model.name).await;
        if let Err(Unanswered::OtherModel) = made {
            // A round finds that out too.
            self.kit.work.soon(ROUND);
        }
        made.ok()
    }

    pub fn library_changed(&self) {
        let mut state = self.state();
        state.library_changes += 1;
        self.wants_round(&state);
    }

    fn published(&self, Stored { account, before, now, .. }: &Stored) {
        let gone: Vec<_> = before.tiles.keys().filter(|tile| !now.tiles.contains_key(*tile)).cloned().collect();
        let is_as_before = |name: &TileName, tile: &Tile| before.tiles.get(name).is_some_and(|before| is_same(before, tile));
        let changed: BTreeSet<_> = now.tiles.iter().filter(|(name, tile)| !is_as_before(name, tile)).map(|(name, _)| name.clone()).collect();
        let mut state = self.state();
        if !gone.is_empty() {
            state.model.iter().for_each(|model| model.forget_tiles(account, &gone));
            // At once, whether the service is there or not.
            let of = Arc::clone(account);
            let dropped = self.kit.change_all(move |all| Ok(Kept::of(all).drop_own(&of, gone.iter().map(|tile| &**tile))?));
            let log = self.kit.log.clone();
            self.kit.work.begin(async move {
                if let Err(error) = dropped.await {
                    log.warn("index.drop-failed", &[("error", &error)]);
                }
            });
        }
        if !changed.is_empty() {
            state.waiting.changed(account, changed);
            self.wants_round(&state);
        }
    }

    /// After a round that failed there is one at its time.
    fn wants_round(&self, state: &State) {
        if state.failed == 0 {
            self.kit.work.soon(ROUND);
        }
    }

    async fn round(self: Arc<Self>) -> Answer<()> {
        let went = self.take_in().await;
        let mut state = self.state();
        let Err(why) = went else {
            state.failed = 0;
            return Ok(());
        };
        state.is_there &= !matches!(why, Stopped::Unanswered(Unanswered::Away(_)));
        let wait = AGAIN.saturating_mul(1 << state.failed.min(10)).min(EVERY);
        state.failed += 1;
        let failed = state.failed;
        drop(state);
        self.kit.log.warn("index.retry", &[("in_seconds", &wait.as_secs()), ("why", &why)]);
        let work = self.kit.work.clone();
        work.stay(async move {
            sleep(wait).await;
            // Unless there was one meanwhile.
            if self.state().failed == failed {
                self.kit.work.soon(ROUND);
            }
        });
        Ok(())
    }

    /// Takes in all that changed, also while this goes on.
    async fn take_in(&self) -> Result<(), Stopped> {
        let model = self.model().await?;
        loop {
            if self.library_is_due() {
                self.take_in_library(&model).await?;
            }
            let next = self.state().waiting.next();
            match next {
                None => return Ok(()),
                Some(Next::Changed(account, tiles)) => {
                    if let Err(why) = self.take_in_tiles(&model, &account, Some(&tiles)).await {
                        self.state().waiting.changed(&account, tiles);
                        return Err(why);
                    }
                }
                Some(Next::After(last)) => {
                    let account = self.kit.look_at_all(move |all| Ok(Kept::of(all).account_after(&last)?)).await?;
                    if let Some(account) = &account {
                        self.take_in_tiles(&model, account, None).await?;
                    }
                    self.state().waiting.went_on_to(account);
                }
            }
        }
    }

    /// The model that the service has now. All is new to one that was not there before.
    async fn model(&self) -> Result<Arc<Model>, Stopped> {
        let known = self.state().model.clone();
        if known.is_none() {
            self.begin_anew().await?;
        }
        let name = self.service.model().await?;
        let model = match known {
            Some(known) if known.name == name => known,
            known => {
                if known.is_some() {
                    self.begin_anew().await?;
                }
                Arc::new(Model::learn(&self.service, name).await?)
            }
        };
        let mut state = self.state();
        (state.model, state.is_there) = (Some(Arc::clone(&model)), true);
        Ok(model)
    }

    async fn begin_anew(&self) -> Answer<()> {
        let accounts = self.kit.look_at_all(|all| Ok(Kept::of(all).accounts()?)).await?;
        let mut state = self.state();
        (state.model, state.library) = (None, None);
        state.waiting.everybody(accounts);
        Ok(())
    }

    fn library_is_due(&self) -> bool {
        let state = self.state();
        // The round that comes by itself finds it due, and few others do.
        state.library.as_ref().is_none_or(|library| library.changes != state.library_changes || library.at.elapsed() >= EVERY / 2)
    }

    async fn take_in_library(&self, model: &Arc<Model>) -> Result<(), Stopped> {
        // What changes from here on is taken in the next time.
        let (changes, at) = (self.state().library_changes, Instant::now());
        let things = self.library.all().await?;
        let shown: HashSet<_> = things.iter().map(Thing::key).collect();
        model.keep_only(&shown);
        let (kept, mut is_other) = self.kit.change_all(move |all| Ok(Kept::of(all).of_library(&shown)?)).await?;
        for thing in &things {
            let key = thing.key();
            let is_done = |read: &Read| read.is_refused || kept.get(&key).is_some_and(|of| of.hash == read.hash && of.model == model.kept_as);
            let before = model.read(&key);
            if before.as_ref().is_some_and(|before| before.mark == thing.mark && is_done(before)) {
                continue;
            }
            let text = match self.library.read(thing).await {
                Ok(Some(text)) => text,
                Ok(None) => continue,
                // One that cannot be read keeps nothing else from being found.
                Err(error) => {
                    self.kit.log.warn("index.unread", &[("thing", &thing.id), ("error", &error)]);
                    continue;
                }
            };
            let id = thing.id.clone();
            let prepared = aside(move || {
                let Text { title, description, page } = &text;
                Ok(prepare(&id, title, description, page.as_deref().unwrap_or_default()))
            });
            let Prepared { text, hash } = prepared.await?;
            let mut read = Read { mark: thing.mark.clone(), is_refused: before.is_some_and(|before| before.is_refused && before.hash == hash), hash };
            if !is_done(&read) {
                match self.vector(model, &text).await? {
                    Ok(vector) => {
                        let (key, of) = (key.clone(), Of { hash: read.hash.clone(), model: Arc::clone(&model.kept_as) });
                        self.kit.change_all(move |all| Ok(Kept::of(all).keep_library(&key, &of, &vector)?)).await?;
                        is_other = true;
                    }
                    Err(code) => {
                        self.kit.log.warn("index.refused", &[("thing", &thing.id), ("code", &code)]);
                        read.is_refused = true;
                    }
                }
            }
            model.has_read(key, read);
        }
        let as_before = self.state().library.as_ref().filter(|_| !is_other).map(|library| Arc::clone(&library.vectors));
        let vectors = if let Some(vectors) = as_before { vectors } else { Arc::new(self.library_vectors(model).await?) };
        self.state().library = Some(TakenIn { vectors, changes, at });
        Ok(())
    }

    async fn library_vectors(&self, model: &Model) -> Answer<Vectors> {
        let (mut vectors, mut last) = (Vectors::default(), Some(<_>::default()));
        while let Some(after) = last {
            let of = Arc::clone(&model.kept_as);
            let next = self.kit.look_at_all(move |all| {
                let last = Kept::of(all).add_library(&of, &after, &mut vectors)?;
                Ok((vectors, last))
            });
            (vectors, last) = next.await?;
        }
        Ok(vectors)
    }

    /// Takes in these published tiles of an account, or all of them.
    async fn take_in_tiles(&self, model: &Arc<Model>, account: &Arc<str>, only: Option<&BTreeSet<TileName>>) -> Result<(), Stopped> {
        let board = match self.boards.board(account, View::Published).await {
            Ok(board) => board,
            // It keeps nobody else's tiles from being found.
            Err(error) => {
                self.kit.log.warn("index.unread", &[("account", &format_args!("@{account}")), ("error", &error)]);
                return Ok(());
            }
        };
        let (of, on) = (Arc::clone(account), Arc::clone(&board));
        let kept = self.kit.change_all(move |all| {
            let all = Kept::of(all);
            let kept = all.of_own(&of)?;
            all.drop_own(&of, kept.keys().map(String::as_str).filter(|tile| !on.tiles.contains_key(*tile)))?;
            Ok(kept)
        });
        let kept = kept.await?;
        let (on, names) = (Arc::clone(&board), board.tiles.keys().filter(|name| only.is_none_or(|only| only.contains(*name))).cloned().collect::<Vec<_>>());
        let prepared = aside(move || {
            let prepared = names.into_iter().filter_map(|name| {
                let tile = on.tiles.get(&name)?;
                let description = tile.manifest.description.as_deref().unwrap_or_default();
                let prepared = prepare(&name, &tile.manifest.title, description, tile.page().unwrap_or_default());
                Some((name, prepared))
            });
            Ok(prepared.collect::<Vec<_>>())
        });
        for (name, Prepared { text, hash }) in prepared.await? {
            let of = Of { hash, model: Arc::clone(&model.kept_as) };
            if kept.get(&*name) == Some(&of) || model.refused(account, &name).is_some_and(|hash| hash == of.hash) {
                continue;
            }
            match self.vector(model, &text).await? {
                Ok(vector) => {
                    let (boards, account, before) = (self.boards.clone(), Arc::clone(account), Arc::clone(&board));
                    let now = boards.board(&account, View::Published).await?;
                    let keep = self.kit.change_all(move |all| {
                        let now = boards.here(&account, View::Published).unwrap_or(now);
                        // Another text waits already, and one that is gone needs no vector.
                        if before.tiles.get(&name).zip(now.tiles.get(&name)).is_some_and(|(before, now)| is_same(before, now)) {
                            Kept::of(all).keep_own(&account, &name, &of, &vector)?;
                        }
                        Ok(())
                    });
                    keep.await?;
                }
                Err(code) => {
                    // The name of a tile can say what it is about.
                    self.kit.log.warn("index.refused", &[("account", &format_args!("@{account}")), ("code", &code)]);
                    model.refuse(account, name, of.hash);
                }
            }
        }
        Ok(())
    }

    /// The vector of a text, or the service's word for that it does not take it.
    async fn vector(&self, model: &Model, text: &str) -> Result<Result<Vector, String>, Unanswered> {
        match self.service.texts(&[text], &model.name).await {
            Ok(vectors) => vectors.into_iter().next().map(Ok).ok_or_else(|| Unanswered::Failed("invalid_answer".into())),
            Err(Unanswered::Refused(code)) => Ok(Err(code)),
            Err(why) => Err(why),
        }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Whether the text of a tile is the same as before.
fn is_same(before: &Tile, now: &Tile) -> bool {
    (&before.revision, &before.manifest.title, &before.manifest.description) == (&now.revision, &now.manifest.title, &now.manifest.description)
}
