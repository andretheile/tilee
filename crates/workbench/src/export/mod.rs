//! Taking one's tiles along: an archive of all files of an account's tiles, and of what each tile holds.
//!
//! All files of a tile are in its workspace alone, so that is asked for them. When it does not answer, its person can have
//! what the hub has of them, which is what their pages show. The archive is made here, of those files whose names every
//! system can have, and it goes out while it is made: nothing of it is ever on the disk.

mod making;
mod readme;
mod routes;
mod sending;
mod sent;

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::http::StatusCode;
use tilee_boards::{BoardFiles, Boards};
use tilee_kit::limits::{Opened, Rate, Wait};
use tilee_kit::live::Line;
use tilee_kit::secrets::random_id;
use tilee_kit::{Answer, Caller, Deleted, Kit, Refusal, Sent};
use tilee_rules::clock::Zone;
use tilee_rules::snapshot::{Path, TileFile};
use tilee_rules::tile_files::Unpacked;
use tilee_rules::triggers;
use tilee_workspaces::{Trigger, Workspaces};
use tokio::sync::{Semaphore, oneshot};
use tokio::time::timeout;

use crate::is_on_hub;
use making::Making;
use readme::{Left, Readme, Source, Why};
use sending::Sending;
use sent::Answered;

pub(crate) use routes::routes;

/// So often a person takes tiles along in an hour, those of all accounts that they act for together.
const AN_HOUR: usize = 6;
/// All that is in one archive.
const MOST: u64 = 1024 * 1024 * 1024;
/// What all archives on their way have in memory together.
const ROOM: u64 = 256 * 1024 * 1024;
/// So many parts of archives are made at once, each on a processor of its own.
const MADE_AT_ONCE: usize = 2;
/// How long a workspace may take until it begins to send its files, and until they are here.
const BEGINS: Duration = Duration::from_secs(60);
const ARRIVES: Duration = Duration::from_secs(5 * 60);

pub(crate) struct Exports {
    kit: Arc<Kit>,
    workspaces: Workspaces,
    boards: Boards,
    /// By the person.
    hours: Rate<Arc<str>>,
    /// An account has one archive at a time, from the question for it to its last byte.
    under_way: Opened<Arc<str>>,
    /// What a workspace was asked for and has not begun to send, by its account.
    asked: Mutex<HashMap<Arc<str>, Asked>>,
    /// In bytes.
    room: Arc<Semaphore>,
    makers: Arc<Semaphore>,
}

struct Asked {
    id: String,
    begins: oneshot::Sender<oneshot::Receiver<Answered>>,
}

/// A file on its way into an archive.
#[derive(Debug)]
struct File {
    path: String,
    bytes: Bytes,
    executable: bool,
}

/// What is to be in an archive, as far as it is files.
struct Found {
    source: Source,
    files: Vec<File>,
    left: Left,
}

/// An archive that begins to go out.
struct Download {
    /// Without an ending.
    name: String,
    is_from_workspace: bool,
    /// How many files are not in it that should be.
    left: usize,
    body: Body,
}

/// Why the files of a workspace are not to be had.
#[derive(Clone, Copy)]
enum Unreachable {
    Offline,
    Timeout,
    Failed,
}

impl Exports {
    pub fn new(kit: &Arc<Kit>, workspaces: &Workspaces, boards: &Boards) -> Arc<Self> {
        let room = usize::try_from(kit.tuning.most("export-held-bytes", ROOM)).unwrap_or(Semaphore::MAX_PERMITS);
        let this = Arc::new(Self {
            kit: Arc::clone(kit),
            workspaces: workspaces.clone(),
            boards: boards.clone(),
            hours: Rate::new(AN_HOUR, Duration::from_secs(60 * 60)).forgetting(),
            under_way: Opened::default(),
            asked: Mutex::default(),
            room: Arc::new(Semaphore::new(room)),
            makers: Arc::new(Semaphore::new(MADE_AT_ONCE)),
        });
        let of = Arc::downgrade(&this);
        kit.on(move |Deleted { account }| {
            if let Some(this) = of.upgrade() {
                this.hours.forget(account);
            }
        });
        this
    }

    /// The archive of the account that `caller` acts for. `from_hub`: of what the hub has, also when it has not all.
    async fn download(&self, caller: Caller, from_hub: bool) -> Answer<Download> {
        let account = Arc::clone(&caller.account);
        // However many accounts they act for.
        let person = Arc::clone(caller.person().unwrap_or(&account));
        self.hours.check(&person, self.kit.clock.now()).map_err(too_many)?;
        let place = self.under_way.open(Arc::clone(&account), 1);
        let place = place.ok_or_else(|| busy("a download of this account is being made right now; try again in a moment"))?;
        // It is over when they may no longer act for the account, and when the hub ends.
        let connection = self.kit.live.open().of(&caller);

        let of = Arc::clone(&account);
        let on_hub = self.kit.look_at_all(move |everyone| is_on_hub(everyone, &of)).await?;
        let found = if on_hub || from_hub {
            self.count(&person)?;
            self.found_here(&account, on_hub).await?
        } else {
            self.found_there(&caller, &person, &connection.line()).await?
        };
        let Found { source, mut files, left } = found.that_unpack();

        let of = Arc::clone(&account);
        let now = self.kit.clock.now();
        let look = self.kit.look_at_all(move |everyone| {
            caller.still(everyone)?;
            let handle = everyone.handle(&of)?.ok_or_else(|| Refusal::impossible("an account without a handle"))?;
            let zone = Zone::named(&everyone.timezone(&of)?).unwrap_or_else(Zone::utc);
            Ok((handle, zone.day(now.0).to_string()))
        });
        let (handle, day) = look.await?;
        let of_files = files.iter().map(|file| file.bytes.len() as u64).sum::<u64>();
        let of_tiles = self.kit.look(&account, |own| Ok(own.size_of_contents()?)).await?;
        let bytes = of_files + u64::try_from(of_tiles).unwrap_or(0);
        if bytes > MOST {
            let message = "the board holds more than one archive takes (1 GB with its data)";
            return Err(Refusal::new(StatusCode::PAYLOAD_TOO_LARGE, "export_too_large", message));
        }
        // Its files, the part that is being made, and the one that goes out.
        let room = of_files + 2 * making::PART.min(bytes + 64 * 1024);
        let room = u32::try_from(room).ok().and_then(|room| Arc::clone(&self.room).try_acquire_many_owned(room).ok());
        let Some(room) = room else {
            self.hours.give_back(&person);
            return Err(busy("the server sends as many downloads as it can at once; try again in a moment"));
        };

        let settings = &self.kit.settings;
        let readme = Readme { server: &settings.name, host: settings.origin.host(), handle: &handle, day: &day, source: &source, left: &left };
        files.insert(0, File { path: "README.txt".to_owned(), bytes: readme.text().into(), executable: false });
        let name = format!("{handle}-tiles-{day}");
        // Each file has its name in the archive twice, and a little beside it.
        let whole = bytes + 1024 * files.len() as u64;
        let mut making = Making::new(&self.kit, &self.makers, account, &name, &day, files)?;
        // What breaks at once can still be told.
        let first = making.next().await?;
        let sending = Sending::new(making, whole, connection, (place, room), &self.kit);
        Ok(Download { name, is_from_workspace: matches!(source, Source::Workspace), left: left.count(), body: sending.begin(first) })
    }

    fn count(&self, person: &Arc<str>) -> Answer<()> {
        self.hours.take(Arc::clone(person), self.kit.clock.now()).map_err(too_many)
    }

    /// What the hub has. `on_hub`: the board is kept here, and this is all there is of it.
    async fn found_here(&self, account: &Arc<str>, on_hub: bool) -> Answer<Found> {
        let BoardFiles { files, damaged } = self.boards.files(account).await?;
        let mut left = Left::default();
        damaged.iter().for_each(|path| left.add(path, Why::Damaged));
        let scripts = files.iter().filter_map(|(path, text)| match path {
            Path::Tile(tile, TileFile::Manifest) if names_a_script(text) => Some(tile.to_string()),
            _ => None,
        });
        let source = if on_hub { Source::Hub } else { Source::HubInstead { scripts: scripts.collect() } };
        let files = files.iter().map(|(path, text)| File { path: path.to_string(), bytes: Bytes::copy_from_slice(text.as_bytes()), executable: false });
        Ok(Found { source, files: files.collect(), left })
    }

    /// What the account's workspace has, which is asked for it. It is waited for until `line` is over.
    async fn found_there(&self, caller: &Caller, person: &Arc<str>, line: &Line) -> Answer<Found> {
        if !self.workspaces.is_there(&caller.account) {
            return Err(unreachable(Unreachable::Offline, ""));
        }
        // Whatever the workspace makes of it: one that never answers is not asked again and again.
        self.count(person)?;
        let id = random_id();
        let begun = self.asks(&caller.account, &id);
        if !self.workspaces.tell(&caller.account, Trigger::new(triggers::Export {}).known_as(&id)) {
            return Err(unreachable(Unreachable::Offline, ""));
        }
        let answers = async {
            let arrives = timeout(self.kit.tuning.wait("export", BEGINS), begun).await;
            let Ok(Ok(arrives)) = arrives else { return Err(unreachable(Unreachable::Timeout, "")) };
            let answered = arrives.await.unwrap_or_else(|_| Err("its answer broke off".to_owned()));
            answered.map_err(|why| unreachable(Unreachable::Failed, &why))
        };
        let (files, left) = tokio::select! {
            answered = answers => answered?,
            () = line.over() => {
                let caller = caller.clone();
                self.kit.look_at_all(move |everyone| caller.still(everyone)).await?;
                return Err(busy("the server is stopping; try again in a moment"));
            }
        };
        Ok(Found { source: Source::Workspace, files, left })
    }

    /// Waits for the account's workspace to begin with its files for `id`. There is one at a time.
    fn asks(&self, account: &Arc<str>, id: &str) -> oneshot::Receiver<oneshot::Receiver<Answered>> {
        let (begins, begun) = oneshot::channel();
        let mut asked = self.asked.lock().unwrap_or_else(PoisonError::into_inner);
        asked.retain(|_, asked| !asked.begins.is_closed());
        asked.insert(Arc::clone(account), Asked { id: id.to_owned(), begins });
        begun
    }

    /// Takes the files that a workspace was asked for, once. 404 `unknown_export`, before any of them is read, when nobody
    /// waits for them.
    async fn takes(&self, account: &Arc<str>, id: &str, sent: Sent) -> Answer<()> {
        let nobody = || Refusal::missing("unknown_export", "nothing waits for these files (the person may have stopped waiting)");
        let asked = {
            let mut asked = self.asked.lock().unwrap_or_else(PoisonError::into_inner);
            asked.get(account).is_some_and(|asked| asked.id == id).then(|| asked.remove(account)).flatten()
        };
        let (tells, arrives) = oneshot::channel();
        asked.and_then(|asked| asked.begins.send(arrives).ok()).ok_or_else(nobody)?;
        let sent = sent.within(self.kit.tuning.wait("export-body", ARRIVES));
        let (answered, done) = match self.boards.space().take_in(account, sent, sent::MOST, sent::read).await.map_err(sent::refused) {
            Ok(answered) => (answered, Ok(())),
            Err(refusal) => (Err(format!("the server did not take what the workspace sent: {refusal:#}")), Err(refusal)),
        };
        let heard = tells.send(answered).map_err(|_| nobody());
        done.and(heard)
    }
}

impl Found {
    /// Without those files that cannot be unpacked with the others everywhere, and in the archive's order: first the
    /// board's own.
    fn that_unpack(mut self) -> Self {
        self.files.sort_by(|a, b| a.path.cmp(&b.path));
        let mut unpacked = Unpacked::default();
        self.files.retain(|file| {
            let clash = unpacked.add(&file.path).err();
            clash.inspect(|clash| self.left.add(&file.path, (*clash).into())).is_none()
        });
        self
    }
}

/// Whether a tile has something that only a workspace runs, as its description says, which need not be right.
fn names_a_script(manifest: &str) -> bool {
    let manifest = serde_json::from_str::<serde_json::Map<_, _>>(manifest).unwrap_or_default();
    ["refresh", "connect", "jobs", "actions"].iter().any(|name| manifest.contains_key(*name))
}

fn too_many(wait: Wait) -> Refusal {
    let message =
        "a person downloads tiles at most 6 times an hour, for every account they act for together; one whose workspace did not answer in time counts too; try again later";
    Refusal::new(StatusCode::TOO_MANY_REQUESTS, "too_many_exports", message).retry_after(wait)
}

fn busy(message: &'static str) -> Refusal {
    Refusal::new(StatusCode::SERVICE_UNAVAILABLE, "busy", message).retry_after(Wait(Duration::from_secs(10)))
}

/// By the reason the page knows that it can offer what the hub has.
fn unreachable(why: Unreachable, detail: &str) -> Refusal {
    let (reason, message) = match why {
        Unreachable::Offline => ("offline", "the workspace is not connected"),
        Unreachable::Timeout => ("timeout", "the workspace did not send its files in time"),
        Unreachable::Failed => ("failed", "the workspace could not give its files"),
    };
    let message = if detail.is_empty() { message.to_owned() } else { format!("{message}: {detail}") };
    Refusal::conflict("workspace_unreachable", message).beside("reason", reason)
}
