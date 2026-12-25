//! The board as the hub shows it: to its owner as it is in the folder (the draft), and to everybody else as the latest commit
//! has it (published).
//!
//! A file that may not go is left out of the draft, which says why, and never keeps the rest back. A commit with such a file
//! does not go at all: everybody goes on seeing the one before, whole.
//!
//! After a hand-over ([`Held`]) the hub wants the board of the commit that took it first, whatever was committed since, and
//! to know which of its files are not in it. Only then it lets go of its own copy.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use futures_util::FutureExt as _;
use futures_util::future::BoxFuture;
use serde::{Serialize, Serializer};
use serde_json::value::to_raw_value;
use tilee_rules::hash::sha256;
use tilee_rules::manifest;
use tilee_rules::names::TileName;
use tilee_rules::problems::Problem;
use tilee_rules::snapshot::{FILE_MAX_BYTES, LOOKS_MAX, MAX_BYTES, NOT_TAKEN_MAX, Path, TILES_MAX, TileFile};
use tilee_rules::theme::LOOK_MAX_BYTES;
use tilee_rules::{json, playbook};
use tilee_workspace::refusal::{Refusal, Result};

use super::Board;
use super::unsent::error;
use crate::hub::Hub;
use crate::repo::{Held, Place};
use crate::reports::{Kind, NotSent, Report};
use crate::secrets::Values;

const SHOWN: [&str; 5] = ["board.json", "theme.json", "looks/*", "widgets/*/widget.json", "widgets/*/index.html"];
/// Its owner sees these too.
const OWN: [&str; 6] = [SHOWN[0], SHOWN[1], SHOWN[2], SHOWN[3], SHOWN[4], "playbooks/*"];
/// So often the hub's board is taken before a view waits as after any failure.
const TAKES: usize = 2;

/// The files of a board that go to the hub, and those that do not, each with why.
#[derive(Default)]
struct View {
    files: BTreeMap<Path, String>,
    left: BTreeMap<Path, String>,
}

/// A file as it was found: its size, and its text unless it is too large for any.
struct Found {
    size: usize,
    text: Option<String>,
}

impl View {
    async fn of(board: &Board, place: Place<'_>) -> Result<Self> {
        let paths = if matches!(place, Place::Folder) { &OWN[..] } else { &SHOWN };
        let found = board.repository.find(place, paths).await?;
        let mut contents = board.repository.read(place, &found, FILE_MAX_BYTES as u64).await?;
        let files = found.into_iter().filter(tilee_workspace::find::Found::is_file).filter_map(|file| {
            let text = contents.remove(&file.path).map(|content| String::from_utf8_lossy(&content).into_owned());
            let size = text.as_ref().map_or(usize::try_from(file.size).unwrap_or(usize::MAX), String::len);
            // One that is small enough and has no text has gone since.
            (text.is_some() || size > FILE_MAX_BYTES).then_some((Path::read(&file.path)?, Found { size, text }))
        });
        Ok(Self::choose(files, &board.secrets.values()))
    }

    /// A tile goes whole or not at all where there is no room for all of them.
    fn choose(files: impl Iterator<Item = (Path, Found)>, secrets: &Values) -> Self {
        // First the board's own files, and then tile by tile.
        let mut parts = BTreeMap::<Option<TileName>, BTreeMap<Path, Found>>::new();
        for (path, file) in files {
            parts.entry(path.tile().cloned()).or_default().insert(path, file);
        }
        // A playbook is of a tile.
        parts.retain(|tile, files| tile.is_none() || files.keys().any(|path| matches!(path, Path::Tile(..))));
        let (mut view, mut bytes, mut tiles, mut looks) = (Self::default(), 0, 0, 0);
        for (tile, files) in parts {
            tiles += usize::from(tile.is_some());
            if tiles > TILES_MAX {
                view.leave(files.into_keys(), &format!("more than {TILES_MAX} widgets"));
                continue;
            }
            let has_page = has_page(&files);
            let mut part = BTreeMap::new();
            for (path, file) in files.into_iter().filter(|(path, _)| has_page || !matches!(path, Path::Tile(_, TileFile::Page))) {
                match check(&path, file, secrets) {
                    Ok(_) if is_look(&path) && looks == LOOKS_MAX => view.leave([path], &format!("more than {LOOKS_MAX} looks")),
                    Ok(text) => {
                        looks += usize::from(is_look(&path));
                        part.insert(path, text);
                    }
                    Err(why) => view.leave([path], &why),
                }
            }
            let size: usize = part.values().map(String::len).sum();
            if bytes + size > MAX_BYTES {
                let tile = tile.map(|tile| format!(" with widget \"{tile}\"")).unwrap_or_default();
                view.leave(part.into_keys(), &format!("the snapshot would exceed 8 MB{tile}"));
                continue;
            }
            bytes += size;
            view.files.extend(part);
        }
        view
    }

    fn leave(&mut self, paths: impl IntoIterator<Item = Path>, why: &str) {
        self.left.extend(paths.into_iter().map(|path| (path, why.to_owned())));
    }
}

/// Whether what lies beside a tile's manifest as its page is one: a tile of another kind has none.
fn has_page(files: &BTreeMap<Path, Found>) -> bool {
    let manifest = files.iter().find(|(path, _)| matches!(path, Path::Tile(_, TileFile::Manifest))).and_then(|(_, file)| file.text.as_deref());
    let manifest = manifest.and_then(|text| json::parse(text).ok());
    manifest.as_ref().and_then(|manifest| manifest.as_object()).is_none_or(|manifest| manifest::Kind::of(manifest).has_own_page())
}

fn check(path: &Path, Found { size, text }: Found, secrets: &Values) -> Result<String, String> {
    match path {
        Path::Playbook(_) if size > playbook::MAX_BYTES => return Err(format!("larger than a playbook may be ({size} bytes, at most {})", playbook::MAX_BYTES)),
        Path::Look(_) if size > LOOK_MAX_BYTES => return Err(format!("larger than a look may be ({size} bytes, at most {LOOK_MAX_BYTES})")),
        _ if size > FILE_MAX_BYTES => return Err(format!("larger than 1 MB ({:.2} MB)", size as f64 / FILE_MAX_BYTES as f64)),
        _ => {}
    }
    let text = text.unwrap_or_default();
    match secrets.first_in(&text) {
        Some(name) => Err(format!("it contains the value of the secret {name}, and a secret never goes into a widget file")),
        None => Ok(text),
    }
}

fn is_look(path: &Path) -> bool {
    matches!(path, Path::Look(_))
}

/// Whether the hub knows what a look of the person's own is. One that does not would refuse all of a board because of it. So
/// it is believed to until it refuses one, and again whenever the connection is another, which may be to a newer hub.
pub struct TakesLooks(AtomicBool);

impl Default for TakesLooks {
    fn default() -> Self {
        Self(AtomicBool::new(true))
    }
}

impl TakesLooks {
    pub fn get(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }

    fn set(&self, takes: bool) {
        self.0.store(takes, Ordering::Relaxed);
    }
}

/// A view as it is sent.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Body<'a> {
    commit: &'a str,
    #[serde(serialize_with = "by_path")]
    files: BTreeMap<&'a Path, &'a str>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    problems: Vec<Problem>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    not_taken: Vec<NotTaken>,
}

impl<'a> Body<'a> {
    fn of(commit: &'a str, view: &'a View) -> Self {
        Self { commit, files: view.files.iter().map(|(path, text)| (path, text.as_str())).collect(), problems: Vec::new(), not_taken: Vec::new() }
    }
}

#[derive(Debug, PartialEq, Serialize)]
struct NotTaken {
    path: String,
    reason: String,
}

fn by_path<S: Serializer>(files: &BTreeMap<&Path, &str>, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.collect_map(files.iter().map(|(path, text)| (path.to_string(), text)))
}

/// The board that the hub handed over and the commit that took it, until the hub has that commit's view.
pub struct Awaited(Mutex<Option<Arc<Taken>>>);

struct Taken {
    held: Held,
    commit: String,
}

impl Awaited {
    pub fn new(held: Option<Held>, commit: Option<String>) -> Self {
        Self(Mutex::new(held.zip(commit).map(|(held, commit)| Arc::new(Taken { held, commit }))))
    }

    fn get(&self) -> Option<Arc<Taken>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }

    fn set(&self, taken: Option<Taken>) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = taken.map(Arc::new);
    }
}

/// The commit whose board the hub shows to everybody.
#[derive(Default)]
pub struct Public(Mutex<Option<String>>);

impl Public {
    pub fn commit(&self) -> Option<String> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }

    fn is(&self, commit: &str) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = Some(commit.to_owned());
    }
}

/// What the hub misses of its board in the view of the commit that took it.
fn not_taken(held: &Held, view: &View) -> Vec<NotTaken> {
    let (left, board) = (&held.left, held.board());
    let paths: BTreeSet<_> = left.keys().chain(board.keys()).collect();
    let missed = paths.into_iter().filter_map(|path| {
        let reason = match (left.get(path), view.left.get(path), view.files.get(path)) {
            (Some(why), ..) => format!("the workspace does not take this tile: {why}"),
            (_, _, Some(text)) if Some(text) == board.get(path) => return None,
            (_, Some(why), _) => format!("the workspace cannot publish it: {why}"),
            (_, _, None) => "the workspace does not publish it".to_owned(),
            (_, _, Some(_)) => "the repository holds another text of it".to_owned(),
        };
        Some(NotTaken { path: path.to_string(), reason })
    });
    missed.take(NOT_TAKEN_MAX).collect()
}

/// One of the two views, as the hub has it.
pub struct Shown {
    board: Board,
    kind: Kind,
    /// The hash of what the hub has.
    has: Option<String>,
}

impl Shown {
    pub fn draft(board: Board) -> Self {
        Self { board, kind: Kind::Draft, has: None }
    }

    pub fn published(board: Board) -> Self {
        Self { board, kind: Kind::Published, has: None }
    }

    async fn try_to_send(&mut self, hub: &Hub, anew: bool) -> Result<bool, NotSent> {
        if self.kind == Kind::Draft { self.send_draft(hub, anew).await } else { self.send_published(hub, anew).await }
    }

    async fn send_draft(&mut self, hub: &Hub, anew: bool) -> Result<bool, NotSent> {
        let Board { repository, unsent, awaited, .. } = &self.board;
        let commit = repository.latest().await?.unwrap_or_default();
        let view = View::of(&self.board, Place::Folder).await?;
        unsent.say(Kind::Draft, view.left.iter().map(|(path, why)| error(path.to_string(), format!("Not uploaded: {why}"))).collect());
        let body = Body { problems: unsent.list(), ..Body::of(&commit, &view) };
        let taken = awaited.get();
        let sent = self.put(hub, body, taken.as_ref().map(|taken| taken.held.id.as_str()), anew).await?;
        self.board.edits.draft_went_up(view.files.get(&Path::Board).map(String::as_str));
        Ok(sent)
    }

    async fn send_published(&mut self, hub: &Hub, anew: bool) -> Result<bool, NotSent> {
        let Board { repository, unsent, awaited, log, .. } = &self.board;
        if let Some(taken) = awaited.get() {
            let Taken { held, commit } = &*taken;
            if repository.commit_named(commit).await?.is_some() {
                let view = View::of(&self.board, Place::Commit(commit)).await?;
                let not_taken = not_taken(held, &view);
                for NotTaken { path, reason } in &not_taken {
                    log.warn("handover.file-not-taken", &[("path", path), ("reason", reason)]);
                }
                log.info("handover.ending", &[("commit", commit), ("files", &view.files.len())]);
                self.put(hub, Body { not_taken, ..Body::of(commit, &view) }, Some(&held.id), true).await?;
                self.board.awaited.set(None);
                self.board.reports.changed(Kind::Published);
                return Ok(true);
            }
            log.warn("handover.commit-gone", &[("commit", commit), ("effect", &"the latest commit goes instead")]);
            awaited.set(None);
        }
        let Some(commit) = repository.latest().await? else { return Ok(false) };
        let view = View::of(&self.board, Place::Commit(&commit)).await?;
        let short = &commit[..commit.len().min(7)];
        let withheld = |why| format!("Commit {short} was not published because this file could not be uploaded ({why}); viewers still see the last published version");
        unsent.say(Kind::Published, view.left.iter().map(|(path, why)| error(path.to_string(), withheld(why))).collect());
        if !view.left.is_empty() {
            return Ok(false);
        }
        self.put(hub, Body::of(&commit, &view), None, anew).await
    }

    /// Sends a view unless the hub has the same: without the looks to one that knows none, which shows their base then.
    async fn put(&mut self, hub: &Hub, mut view: Body<'_>, handed_over: Option<&str>, anew: bool) -> Result<bool, NotSent> {
        let takes_looks = Arc::clone(&self.board.takes_looks);
        if view.files.keys().any(|path| is_look(path)) && (anew || takes_looks.get()) {
            let sent = self.put_as_it_is(hub, &view, handed_over, anew).await;
            let is_refused = matches!(&sent, Err(NotSent::Hub(failure)) if failure.is("invalid_path"));
            takes_looks.set(!is_refused);
            if !is_refused {
                return sent;
            }
            self.board.log.warn("snapshot.looks-refused", &[("effect", &"the hub is older than this workspace and gets the board without the looks of the person's own")]);
        }
        view.files.retain(|path, _| !is_look(path));
        self.put_as_it_is(hub, &view, handed_over, anew).await
    }

    async fn put_as_it_is(&mut self, hub: &Hub, view: &Body<'_>, handed_over: Option<&str>, anew: bool) -> Result<bool, NotSent> {
        let body = to_raw_value(view).map_err(|error| Refusal::new("EIO", error.to_string()))?;
        let hash = sha256(body.get());
        if !anew && self.has.as_ref() == Some(&hash) {
            return Ok(false);
        }
        let path = if self.kind == Kind::Draft { "/api/workspace/snapshot/draft" } else { "/api/workspace/snapshot/published" };
        hub.put_taking(path, &body, handed_over).await?;
        self.has = Some(hash);
        if self.kind == Kind::Published {
            self.board.public.is(view.commit);
            self.board.reports.changed(Kind::TileRuns);
        }
        Ok(true)
    }

    async fn take_over(&self, hub: &Hub) -> Result<(), NotSent> {
        let Board { repository, awaited, .. } = &self.board;
        let taken = match Held::ask(hub).await? {
            Some(held) => repository.turn().await.take_over(&held).await?.map(|commit| Taken { held, commit }),
            None => None,
        };
        awaited.set(taken);
        self.board.committed();
        Ok(())
    }
}

impl Report for Shown {
    fn send<'a>(&'a mut self, hub: &'a Hub, anew: bool) -> BoxFuture<'a, Result<bool, NotSent>> {
        async move {
            for _ in 0..TAKES {
                match self.try_to_send(hub, anew).await {
                    // The hub holds a board for the workspace that nobody took.
                    Err(NotSent::Hub(failure)) if failure.is("handover_pending") => self.take_over(hub).await?,
                    done => return done,
                }
            }
            self.try_to_send(hub, anew).await
        }
        .boxed()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn found(path: &str, text: &str) -> (Path, Found) {
        (Path::read(path).unwrap(), Found { size: text.len(), text: Some(text.into()) })
    }

    /// The files that go, and those that do not with the beginning of why.
    fn chosen(files: Vec<(Path, Found)>) -> (Vec<String>, Vec<(String, String)>) {
        let view = View::choose(files.into_iter(), &Values::one("KEY", "s3cret-value"));
        let why = |why: &str| why.split([':', '(', ',']).next().unwrap_or_default().trim().to_owned();
        (view.files.keys().map(ToString::to_string).collect(), view.left.iter().map(|(path, reason)| (path.to_string(), why(reason))).collect())
    }

    #[test]
    fn a_file_that_may_not_go_is_left_out_by_itself() {
        let large = (Path::read("widgets/b/index.html").unwrap(), Found { size: FILE_MAX_BYTES + 1, text: None });
        let files = vec![
            found("board.json", "{}"),
            found("widgets/a/widget.json", "{}"),
            found("widgets/a/index.html", "the key is s3cret-value"),
            found("widgets/b/widget.json", "{ not yet"),
            large,
            found("widgets/c/widget.json", r#"{"kind":"site","site":"blog"}"#),
            found("widgets/c/index.html", "no page of such a tile"),
            found("playbooks/a.md", &"x".repeat(playbook::MAX_BYTES + 1)),
            found("playbooks/gone.md", "of no tile"),
        ];
        let (go, stay) = chosen(files);
        assert_eq!(go, ["board.json", "widgets/a/widget.json", "widgets/b/widget.json", "widgets/c/widget.json"]);
        let of = |file: &str, why: &str| (file.to_owned(), why.to_owned());
        let secret = "it contains the value of the secret KEY";
        assert_eq!(
            stay.iter().cloned().collect::<BTreeSet<_>>(),
            [of("widgets/a/index.html", secret), of("playbooks/a.md", "larger than a playbook may be"), of("widgets/b/index.html", "larger than 1 MB")].into()
        );
    }

    #[test]
    fn a_tile_goes_whole_where_there_is_no_room_for_all() {
        let text = "x".repeat(FILE_MAX_BYTES);
        let tile = |n: usize| [found(&format!("widgets/t{n:03}/widget.json"), "{}"), found(&format!("widgets/t{n:03}/index.html"), &text)];
        let (go, stay) = chosen((0..9).flat_map(tile).collect());
        assert_eq!((go.len(), stay.len()), (14, 4));
        assert_eq!(stay[0], ("widgets/t007/widget.json".to_owned(), "the snapshot would exceed 8 MB with widget \"t007\"".to_owned()));
        let looks = (10..=10 + LOOKS_MAX).map(|n| found(&format!("looks/l{n}.json"), "{}"));
        let (go, stay) = chosen(looks.chain([found("theme.json", "{}"), found("looks/a.json", &" ".repeat(LOOK_MAX_BYTES + 1))]).collect());
        assert_eq!((go.len(), &stay[0].1[..], &stay[1]), (1 + LOOKS_MAX, "larger than a look may be", &("looks/l22.json".to_owned(), "more than 12 looks".to_owned())));
        let (go, stay) = chosen((0..=TILES_MAX).map(|n| found(&format!("widgets/t{n:03}/widget.json"), "{}")).collect());
        assert_eq!((go.len(), stay), (TILES_MAX, vec![("widgets/t200/widget.json".to_owned(), "more than 200 widgets".to_owned())]));
    }
}
