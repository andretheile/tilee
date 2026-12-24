//! Fetches scripts and keeps them. Whatever decides something here does it on the directory's thread, one after the
//! other, so that no two of them decide on the same script or count past the same bound.

use std::collections::HashSet;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use tempfile::NamedTempFile;
use tilee_kit::{Answer, Everyone, Kit};
use tilee_net::{File, Net, Url};
use tilee_rules::hash::sha256;
use tilee_views::View;
use tokio::sync::Semaphore;
use tokio::time::timeout;

use crate::address::ScriptPath;
use crate::bounds::{Amount, Bound, Bounds, Stock, Whose};
use crate::coming::{Coming, Errand};
use crate::failed::Reason;
use crate::fetched::Parts;
use crate::page::Named;
use crate::problems::{Missing, Problem, Why};
use crate::tables::{State, Tables};
use crate::walk::Walk;
use crate::{Before, Blocked, Found, Page, Script, scripts};

/// How many are fetched at once.
const AT_ONCE: usize = 4;
/// How long a request waits for a script that is being fetched.
const READER_WAITS: Duration = Duration::from_secs(30);
/// How many problems are told of one page, and how many missing parts of one script.
const PROBLEMS_MOST: usize = 10;
const PARTS_TOLD: usize = 3;

pub struct Keeper {
    pub kit: Arc<Kit>,
    net: Net,
    pub bounds: Bounds,
    /// How the scripts are asked for. The hosts learn nothing of the hub, its address or its people.
    asks: File,
    /// Each script's bytes under their hash.
    pub folder: PathBuf,
    coming: Arc<Coming>,
    readers: Semaphore,
    /// While a round goes on: every script that somebody's names were found to reach since it began.
    pub reached: Mutex<Option<HashSet<Arc<str>>>>,
}

/// What an account's names reach.
#[derive(Default)]
pub struct Reach {
    /// What is there or coming.
    pub kept: Amount,
    /// What is neither, and may be asked for now.
    missing: Vec<Arc<str>>,
    /// Everything that is stored, also what could not be had.
    pub stored: Vec<Arc<str>>,
    /// Whether they reach more than an account may.
    pub cut: bool,
}

/// What an account's names reach that is not sent for, and why.
pub struct Held {
    by: Bound,
    left: Vec<Arc<str>>,
}

/// A script that was fetched, on the disk under a name of its own until it is kept.
struct Fresh {
    file: NamedTempFile,
    bytes: i64,
    sha256: String,
    parts: Parts,
}

/// Fetches what is sent for, as long as the hub runs.
pub fn begin(keeper: &Arc<Keeper>) {
    for _ in 0..AT_ONCE {
        let keeper = Arc::clone(keeper);
        keeper.kit.clone().work.stay(async move {
            loop {
                let errand = keeper.coming.next().await;
                let script = Arc::clone(errand.script.path());
                if let Err(error) = keeper.fetch(errand).await {
                    keeper.kit.log.warn("library.error", &[("script", &script), ("error", &error)]);
                }
            }
        });
    }
}

impl Keeper {
    pub fn new(kit: &Arc<Kit>, net: Net, bounds: Bounds) -> Self {
        let within = kit.tuning.wait("library", Duration::from_secs(30));
        Self {
            asks: File { client: "Tilee-libraries/1", accept: "*/*", stays: "a script is", within, most: bounds.script },
            folder: kit.settings.data_dir.join("tile-libraries"),
            coming: Arc::default(),
            readers: Semaphore::new(bounds.readers),
            reached: Mutex::default(),
            kit: Arc::clone(kit),
            net,
            bounds,
        }
    }

    pub fn board(self: &Arc<Self>, all: &Everyone<'_>, account: &Arc<str>, view: View, digest: &str, pages: Vec<Page>) -> Answer<Vec<Problem>> {
        let mut names = Vec::new();
        for script in pages.iter().flat_map(|page| scripts(&page.addresses)) {
            if names.len() < self.bounds.names && !names.contains(script.path()) {
                names.push(Arc::clone(script.path()));
            }
        }
        Tables::of(all).name(account, view, digest, &names)?;
        let held = self.look(all, account, Whose::Own)?.map(|held| held.by);
        let mut problems = Vec::new();
        let mut parts_read = 0;
        for Page { tile, addresses, problems: more } in pages {
            let mut missing = Vec::new();
            for named in &addresses {
                missing.extend(self.missing(all, named, held, &mut parts_read)?);
            }
            let told = missing.into_iter().chain(more).take(PROBLEMS_MOST);
            problems.extend(told.map(|Missing { is_error, said }| Problem { tile: tile.clone(), is_error, said }));
        }
        Ok(problems)
    }

    pub fn shown(self: &Arc<Self>, all: &Everyone<'_>, viewer: &Arc<str>, scripts: &[Arc<str>]) -> Answer<bool> {
        Tables::of(all).name_shown(viewer, scripts, self.bounds.shown_names)?;
        let held = self.look(all, viewer, Whose::Shown)?;
        Ok(held.is_some_and(|held| scripts.iter().any(|script| held.left.contains(script))))
    }

    /// Looks at what an account's names reach, and sends for what is missing as far as the bounds let it.
    pub fn look(self: &Arc<Self>, all: &Everyone<'_>, account: &Arc<str>, whose: Whose) -> Answer<Option<Held>> {
        let tables = Tables::of(all);
        let mut reach = self.reach(&tables, account, whose)?;
        if let Some(reached) = &mut *self.reached.lock().unwrap_or_else(PoisonError::into_inner) {
            reached.extend(reach.stored);
        }
        if (reach.missing.is_empty() && !reach.cut) || !tables.is_served(account)? {
            return Ok(None);
        }
        let mut its = Stock { kept: reach.kept, today: tables.today(account, whose)? };
        let mut hubs = tables.hub()?;
        hubs.kept.scripts += self.coming.count() as i64;
        let room = self.bounds.waiting.saturating_sub(self.coming.count());
        let mut sent = Vec::new();
        let mut bound = None;
        for path in reach.missing.iter().take(room) {
            bound = self.bounds.hold(whose, its, hubs);
            if bound.is_some() {
                break;
            }
            // What stands in the tables was a path when it was written there.
            sent.extend(ScriptPath::read(path));
            its.count();
            hubs.count();
        }
        let left = reach.missing.split_off(sent.len());
        if !sent.is_empty() {
            tables.count(account, whose, Amount { scripts: sent.len() as i64, bytes: 0 })?;
            let (coming, work, account) = (Arc::clone(&self.coming), self.kit.work.clone(), Arc::clone(account));
            all.after(move || coming.send(&account, whose, sent, || work.going()));
        }
        let held = bound.or(reach.cut.then_some(Bound::Kept)).map(|by| Held { by, left });
        if let Some(held) = &held {
            self.kit.log.seldom("library.bound", &[("bound", &format_args!("{:?}", held.by)), ("whose", &format_args!("{whose:?}")), ("account", account)]);
        }
        Ok(held)
    }

    /// Goes along what an account's names reach, to one script more than it may have.
    pub fn reach(&self, tables: &Tables<'_>, account: &str, whose: Whose) -> Answer<Reach> {
        let most = self.bounds.of(whose).kept.scripts as u32 + 1;
        let mut walk = Walk::from(tables.names(account, whose, most)?, most as usize);
        let mut reach = Reach::default();
        while let Some(script) = walk.next() {
            let state = tables.state(&script)?;
            if state.is_some() {
                reach.stored.push(Arc::clone(&script));
            }
            match state {
                Some(State::Kept { bytes, .. }) => {
                    reach.kept.scripts += 1;
                    reach.kept.bytes += bytes;
                    tables.parts(&script, |part| walk.on_to(part))?;
                }
                _ if self.coming.has(&script) => reach.kept.scripts += 1,
                Some(State::Blocked) => {}
                Some(State::Failed { again, .. }) if again > self.kit.clock.now() => {}
                _ => reach.missing.push(script),
            }
        }
        reach.cut = walk.is_cut();
        Ok(reach)
    }

    /// What is missing of an address that a page names, when `held` keeps the account's scripts from being fetched.
    /// `parts_read` counts what was read of all addresses, up to the bound.
    fn missing(&self, all: &Everyone<'_>, named: &Named, held: Option<Bound>, parts_read: &mut usize) -> Answer<Vec<Missing>> {
        let address = &named.address;
        let named = match &named.script {
            Err(fault) => return Ok(vec![Missing::not_served(address, *fault)]),
            Ok(script) => script.path(),
        };
        let tables = Tables::of(all);
        let mut missing = Vec::new();
        let mut walk = Walk::from([Arc::clone(named)], usize::MAX);
        let mut lost = 0;
        while let Some(script) = walk.next() {
            let part = (script != *named).then_some(&*script);
            let why = match tables.state(&script)? {
                Some(State::Kept { more, .. }) => {
                    if more && part.is_none() {
                        missing.push(Missing::parts_cut(address));
                    }
                    if *parts_read < self.bounds.parts_read {
                        tables.parts(&script, |part| {
                            *parts_read += 1;
                            walk.on_to(part);
                        })?;
                    }
                    continue;
                }
                _ if self.coming.has(&script) => continue,
                Some(State::Blocked) => Why::Blocked,
                Some(State::Failed { reason, .. }) => Why::Failed(reason),
                None => match held {
                    Some(bound) => Why::Held(bound),
                    None => continue,
                },
            };
            missing.push(Missing::script(address, part, why, &self.bounds));
            lost += 1;
            if lost == PARTS_TOLD {
                break;
            }
        }
        Ok(missing)
    }

    pub async fn find(self: &Arc<Self>, path: &Arc<str>) -> Answer<Found> {
        let (mut found, is_coming) = self.stored(path).await?;
        if is_coming {
            let Ok(_reads) = self.readers.try_acquire() else { return Ok(Found::Busy) };
            let _ = timeout(READER_WAITS, self.coming.over(path)).await;
            found = self.stored(path).await?.0;
        }
        Ok(found)
    }

    /// What is at a path now, and whether it is still coming.
    async fn stored(self: &Arc<Self>, path: &Arc<str>) -> Answer<(Found, bool)> {
        let (keeper, path) = (Arc::clone(self), Arc::clone(path));
        let look = self.kit.look_at_all(move |all| {
            Ok(match Tables::of(all).state(&path)? {
                Some(State::Kept { bytes, sha256, .. }) => (Found::Script(Script { file: keeper.folder.join(&sha256), bytes, sha256 }), false),
                _ => (Found::Nothing, keeper.coming.has(&path)),
            })
        });
        look.await
    }

    async fn fetch(self: &Arc<Self>, errand: Errand) -> Answer<()> {
        let (keeper, account, whose) = (Arc::clone(self), Arc::clone(&errand.account), errand.whose);
        if !self.kit.look_at_all(move |all| keeper.may_go(all, &account, whose)).await? {
            return Ok(());
        }
        let script = errand.script.clone();
        let log = &self.kit.log;
        let fresh = match self.net.file(&script.address().parse::<Url>().expect("a script's address is one"), &self.asks).await {
            Err(failure) => {
                log.info("library.failed", &[("script", script.path()), ("why", &failure)]);
                Err(Reason::from(&failure))
            }
            Ok(bytes) => {
                let (folder, of) = (self.folder.clone(), script.clone());
                let fresh = tokio::task::spawn_blocking(move || Fresh::put_aside(&folder, &bytes, &of)).await;
                fresh.map_err(io::Error::from).flatten().map_err(|error| {
                    log.warn("library.not-written", &[("script", script.path()), ("error", &error)]);
                    Reason::Unreachable
                })
            }
        };
        let keeper = Arc::clone(self);
        self.kit
            .change_all(move |all| match fresh {
                Ok(fresh) => keeper.keep(all, errand, fresh),
                Err(reason) => Ok(Tables::of(all).fail(&errand.script, reason)?),
            })
            .await
    }

    /// Whether something that was sent for may still be fetched: the account may be gone by now, and what others weighed
    /// that were sent for with it shows only now.
    fn may_go(&self, all: &Everyone<'_>, account: &str, whose: Whose) -> Answer<bool> {
        let tables = Tables::of(all);
        let its = Stock { kept: self.reach(&tables, account, whose)?.kept, today: tables.today(account, whose)? };
        Ok(tables.is_served(account)? && self.bounds.hold(whose, its.bytes_alone(), tables.hub()?.bytes_alone()).is_none())
    }

    /// Keeps what was fetched, and sends for what it names before anybody is given it.
    fn keep(self: &Arc<Self>, all: &Everyone<'_>, errand: Errand, fresh: Fresh) -> Answer<()> {
        let (tables, log) = (Tables::of(all), &self.kit.log);
        let Fresh { file, bytes, sha256, parts } = fresh;
        if !tables.keep(&errand.script, bytes, &sha256, &parts.paths, parts.more)? {
            log.info("library.blocked", &[("script", errand.script.path())]);
            return Ok(());
        }
        // Here, and not before: whoever removes bytes that no script has does that on this thread too.
        file.persist(self.folder.join(&sha256)).map_err(|error| error.error)?;
        tables.count(&errand.account, errand.whose, Amount { scripts: 0, bytes })?;
        log.info("library.kept", &[("script", errand.script.path()), ("bytes", &bytes), ("parts", &parts.paths.len())]);
        // It is there now and not coming any more, but what it loads is still to be sent for.
        let (going, account, whose) = (self.kit.work.going(), Arc::clone(&errand.account), errand.whose);
        drop(errand);
        self.look(all, &account, whose)?;
        all.after(move || drop(going));
        Ok(())
    }

    pub fn block(&self, all: &Everyone<'_>, script: &str, known: Option<&str>) -> Answer<Blocked> {
        let tables = Tables::of(all);
        let was = match tables.state(script)? {
            Some(State::Kept { .. }) => Before::Kept,
            Some(State::Blocked) => Before::Blocked,
            _ => Before::Absent,
        };
        let known = known.filter(|known| is_hash(known));
        let (sha256, also) = tables.block(script, known)?;
        if let Some(bytes) = sha256.as_ref().map(|sha256| self.folder.join(sha256)) {
            // What cannot be removed now goes with the next round, as no script has it any more.
            all.after(move || _ = tilee_disk::remove(&bytes));
        }
        Ok(Blocked { was, sha256, also })
    }
}

impl Fresh {
    fn put_aside(folder: &Path, bytes: &[u8], script: &ScriptPath) -> io::Result<Self> {
        std::fs::create_dir_all(folder)?;
        let mut file = tempfile::Builder::new().prefix(".fetched-").tempfile_in(folder)?;
        file.write_all(bytes)?;
        Ok(Self { file, bytes: bytes.len() as i64, sha256: sha256(bytes), parts: Parts::of(bytes, script) })
    }
}

fn is_hash(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}
