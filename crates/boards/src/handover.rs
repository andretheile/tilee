//! What a workspace sends of its board, and how it takes over the board that the hub kept until there was a workspace.
//!
//! While the hub's board waits to be taken over, nothing that the workspace sends takes its place unless it says that it is
//! made from it. The first published board that does ends the wait: every file that the hub handed over has to be in it, or
//! be named as one that the workspace did not take. What it did not take is kept for the person for a while.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::sync::Arc;
use std::time::Duration;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_disk::sha256;
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Answer, Caller, Everyone, Failed, Kit, Order, Refusal, Time, moment};
use tilee_rules::names::TileName;
use tilee_rules::said::Sentence;
use tilee_rules::say;
use tilee_rules::snapshot::{HandOver, Path};
use tilee_views::Views;

use crate::files::File;
use crate::shelf::Turn;
use crate::space::Notice;
use crate::texts::Texts;
use crate::upload::Upload;
use crate::{Boards, View, aside, fault};

/// So many boards that do not hold what was handed over are refused; the next one is taken and ends the wait all the same.
const TRIES: u32 = 3;
const KEPT: Duration = Duration::from_secs(30 * 24 * 60 * 60);
/// So many files are named or kept at most.
const FILES: usize = 500;

const TRIED: &str = "handover.json";
const LEFT: &str = "handover-left.json";

/// The board that a workspace is to take over.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HandedOver {
    id: String,
    files: BTreeMap<String, String>,
    /// The tiles that are not handed over, each with why.
    left: BTreeMap<TileName, String>,
    /// The tiles that are somebody else's work, as they were taken: the workspace judges them again.
    from_others: BTreeSet<TileName>,
    #[serde(skip)]
    not_given: Vec<LeftFile>,
}

/// The boards that were refused because they did not hold what was handed over.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Tried {
    id: String,
    tries: u32,
    not_held: Vec<NotHeld>,
}

#[derive(Clone, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "HandoverNotHeld")]
struct NotHeld {
    path: String,
    why: Why,
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "HandoverWhy")]
enum Why {
    Missing,
    Different,
}

impl Why {
    fn text(self) -> &'static str {
        match self {
            Self::Missing => "the workspace did not upload it",
            Self::Different => "the workspace uploaded another text of it",
        }
    }
}

/// What a workspace did not take, as it is kept for the person.
#[derive(Serialize, Deserialize)]
pub(crate) struct Left {
    pub id: String,
    pub by: By,
    pub files: Vec<LeftFile>,
    pub at: Time,
    pub until: Time,
}

/// Who left it.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "HandoverLeftBy")]
pub(crate) enum By {
    /// It said so.
    Workspace,
    /// What it sent did not have it, time and again.
    Tries,
    /// Whoever runs the server ended the wait.
    Administrator,
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct LeftFile {
    pub path: String,
    pub reason: String,
    pub text: String,
}

/// How the hand-over of a board stands, as the settings of its person show it.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HandOverStands {
    /// The board waits to be taken over.
    handover: bool,
    /// What the last board that was refused did not hold of it, and how many more are refused.
    handover_not_held: Vec<NotHeld>,
    handover_tries_left: u32,
    /// What the workspace did not take, while it is kept.
    handover_left: Option<LeftNamed>,
}

/// [`Left`] without the texts, which are downloaded.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "HandoverLeft")]
struct LeftNamed {
    at: Time,
    until: Time,
    by: By,
    files: Vec<Named>,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "HandoverLeftFile")]
struct Named {
    path: String,
    reason: String,
}

/// How a wait ends.
struct End {
    by: By,
    left: Vec<LeftFile>,
}

impl Boards {
    /// The board that the workspace is to take over now, if one waits for it.
    pub(crate) async fn hands_over(&self, caller: &Caller) -> Answer<Option<HandedOver>> {
        let turn = self.0.shelf.turn(&caller.account).await?;
        let account = Arc::clone(&caller.account);
        let Some(id) = self.0.kit.look_at_all(move |everyone| Ok(everyone.moving(&account)?.handover)).await? else { return Ok(None) };
        let handed = self.handed_over(&turn, &id).await?;
        if handed.is_none() {
            // Nothing was ever on it.
            let account = Arc::clone(&caller.account);
            self.0.kit.change_all(move |everyone| Ok(everyone.handed_over(&account, &id)?)).await?;
        }
        Ok(handed)
    }

    /// Refuses at once what [`Self::take`] would refuse, before any of it is read.
    pub(crate) async fn is_awaited(&self, caller: &Caller, takes: Option<String>) -> Answer<()> {
        let account = Arc::clone(&caller.account);
        self.0.kit.look_at_all(move |everyone| waits(everyone, &account, takes.as_deref()).map(drop)).await
    }

    /// Puts a board that a workspace sent in the place of the one before. `takes`: the wait whose board it is made from.
    pub(crate) async fn take(&self, caller: &Caller, view: View, mut upload: Upload, takes: Option<String>) -> Answer<()> {
        let (boards, caller) = (self.clone(), caller.clone());
        self.to_its_end(async move {
            let turn = boards.0.shelf.turn(&caller.account).await?;
            let (still, of) = (caller.clone(), takes.clone());
            let look = boards.0.kit.look_at_all(move |everyone| {
                still.still(everyone)?;
                waits(everyone, &still.account, of.as_deref())
            });
            let end = match look.await? {
                Some(id) if view == View::Published => boards.end(&turn, &id, &upload).await?,
                _ => None,
            };
            let no_longer = if view == View::Published { boards.withholds(&turn, &mut upload).await? } else { Vec::new() };
            boards.0.space.fits(&caller.account, turn.size(view).await?, upload.size()?).await?;
            let on = boards.clone();
            let ended = boards.put(&turn, vec![(view, upload)], move |everyone| {
                caller.still(everyone)?;
                on.withholds_no_longer(everyone, &caller.account, &no_longer)?;
                Ok(Some(match waits(everyone, &caller.account, takes.as_deref())? {
                    Some(id) if view == View::Published && everyone.handed_over(&caller.account, &id)? => Some(id),
                    _ => None,
                }))
            });
            if let Some(Some(id)) = ended.await? {
                boards.ended(&turn, id, end).await?;
            }
            Ok(())
        })
        .await
    }

    async fn handed_over(&self, turn: &Turn<'_>, id: &str) -> Answer<Option<HandedOver>> {
        let stored = turn.texts(&self.0.history).await?;
        let Some(board) = stored.published.or(stored.draft).filter(|board| !board.files().is_empty()) else { return Ok(None) };
        let (history, account, id) = (Arc::clone(&self.0.history), Arc::clone(&turn.account), id.to_owned());
        aside(move || {
            let taken = history.taken(&account).map_err(fault)?;
            let taken: HashSet<_> = taken.values().map(|tile| (&*tile.manifest, &*tile.html)).collect();
            // Whatever happened to it meanwhile, such as another name.
            let is_as_taken = |tile: &TileName| {
                let both = board.tile(tile).and_then(|texts| Some((sha256(texts.manifest?.as_bytes()), sha256(texts.page?.as_bytes()))));
                both.is_some_and(|(manifest, page)| taken.contains(&(&*manifest, &*page)))
            };
            let from_others: BTreeSet<_> = board.tiles().into_iter().filter(is_as_taken).collect();
            Ok(Some(HandedOver::of(id, &board, from_others)))
        })
        .await
    }

    /// How the wait ends with this upload; `None` when the hub had no board. 409 `handover_not_held` when it does not end.
    async fn end(&self, turn: &Turn<'_>, id: &str, upload: &Upload) -> Answer<Option<End>> {
        let Some(handed) = self.handed_over(turn, id).await? else { return Ok(None) };
        let (mut left, not_held) = handed.missing_in(upload);
        let mut by = By::Workspace;
        if let Some(first) = not_held.first() {
            let file = File::of(&self.0.kit, &turn.account, TRIED)?;
            let tries = tried(&file, id).await?.map_or(0, |tried| tried.tries);
            if tries < TRIES {
                let tried = Tried { id: id.to_owned(), tries: tries + 1, not_held: not_held.iter().take(FILES).cloned().collect() };
                file.keep(&self.0.kit, tried, stands(&turn.account)).await?;
                if tries == 0 {
                    self.notice(&turn.account, "workspace.handover-waits", not_held.len(), say!("workspace.handover_waits", files = some(not_held.iter().map(|file| &*file.path))));
                }
                self.tells_workspace(&turn.account).await?;
                let more = if not_held.len() > 1 { format!(", and {} more", not_held.len() - 1) } else { String::new() };
                let message = format!(
                    "this upload does not hold the board the hub handed over ({}: {}{more}), and does not say why (notTaken); after {} more such uploads the hand-over ends without these files",
                    first.path,
                    first.why.text(),
                    TRIES - tries - 1
                );
                return Err(Refusal::conflict("handover_not_held", message).with("notHeld", &not_held));
            }
            by = By::Tries;
            left.extend(not_held.into_iter().map(|NotHeld { path, why }| LeftFile { text: handed.files[&path].clone(), path, reason: why.text().to_owned() }));
        }
        left.extend(handed.not_given);
        Ok(Some(End { by, left }))
    }

    /// The workspace has the board now: the hub's history of it goes, and what the workspace did not take is kept.
    async fn ended(&self, turn: &Turn<'_>, id: String, end: Option<End>) -> Answer<()> {
        let account = &turn.account;
        let (history, of) = (Arc::clone(&self.0.history), Arc::clone(account));
        let cleared = aside(move || history.clear(&of).map_err(fault)).await.and(File::of(&self.0.kit, account, TRIED)?.remove().await);
        if let Err(error) = cleared {
            self.0.kit.log.warn("workspace.handover-remains", &[("account", &format_args!("@{account}")), ("error", &error)]);
        }
        if let Some(End { by, left: files }) = end.filter(|end| !end.left.is_empty()) {
            let (names, count) = (some(files.iter().map(|file| &*file.path)), files.len());
            let what = match keep_left(&self.0.kit, account, id, by, files).await {
                Ok(until) => say!("workspace.handover_left", files = names, until = &until.to_string()[..10]),
                Err(error) => {
                    self.0.kit.log.warn("workspace.handover-left-lost", &[("account", &format_args!("@{account}")), ("error", &error)]);
                    say!("workspace.handover_left_lost", files = names)
                }
            };
            self.notice(account, "workspace.handover-left", count, what);
        }
        self.0.kit.live.tell(&Topic::Account(Arc::clone(account)), &Event::changed("history"));
        self.tells_workspace(account).await
    }

    fn notice(&self, account: &Arc<str>, event: &str, files: usize, what: Sentence) {
        self.0.kit.log.info(event, &[("account", &format_args!("@{account}")), ("files", &files)]);
        self.0.kit.tell(&Notice { account: Arc::clone(account), what });
    }

    /// The pages show how the hand-over stands with their workspace.
    async fn tells_workspace(&self, account: &Arc<str>) -> Answer<()> {
        let (workspaces, of) = (self.0.workspaces.clone(), Arc::clone(account));
        let status = self.0.kit.look_at_all(move |everyone| workspaces.status(everyone, &of)).await?;
        self.0.kit.live.tell(&Topic::Account(Arc::clone(account)), &Event::new("workspace", &status));
        Ok(())
    }

    /// How the hand-over of this account's board stands; `waits`: the one that is not taken over yet.
    pub(crate) async fn hand_over_stands(&self, account: &str, waits: Option<String>) -> Answer<HandOverStands> {
        let tried = match &waits {
            Some(id) => tried(&File::of(&self.0.kit, account, TRIED)?, id).await?,
            None => None,
        };
        let left = self.left(account).await?.map(|Left { at, until, by, files, .. }| {
            let files = files.into_iter().map(|LeftFile { path, reason, .. }| Named { path, reason }).collect();
            LeftNamed { at, until, by, files }
        });
        let (tries_left, not_held) = tried.map_or_else(Default::default, |tried| (TRIES.saturating_sub(tried.tries), tried.not_held));
        Ok(HandOverStands { handover: waits.is_some(), handover_not_held: not_held, handover_tries_left: tries_left, handover_left: left })
    }

    /// What a workspace did not take, for as long as it is kept.
    pub(crate) async fn left(&self, account: &str) -> Answer<Option<Left>> {
        let file = File::of(&self.0.kit, account, LEFT)?;
        let Some(left) = file.read::<Left>().await? else { return Ok(None) };
        if left.until <= self.0.kit.clock.now() {
            file.remove().await?;
            return Ok(None);
        }
        Ok(Some(left))
    }
}

/// The boards that were refused for this hand-over, and not for an earlier one.
async fn tried(file: &File, id: &str) -> Answer<Option<Tried>> {
    Ok(file.read::<Tried>().await?.filter(|tried| tried.id == id))
}

async fn keep_left(kit: &Kit, account: &str, id: String, by: By, mut files: Vec<LeftFile>) -> Answer<Time> {
    files.truncate(FILES);
    let at = kit.clock.now();
    let left = Left { id, by, files, at, until: at + KEPT };
    File::of(kit, account, LEFT)?.keep(kit, &left, stands(account)).await?;
    Ok(left.until)
}

impl HandedOver {
    fn of(id: String, board: &Texts, from_others: BTreeSet<TileName>) -> Self {
        let files = board.files().iter().map(|(path, text)| (path.clone(), String::from(&**text)));
        let HandOver { files, left } = HandOver::of(files, |tile| from_others.contains(tile));
        let not_given = board.files().iter().filter_map(|(path, text)| {
            let reason = left.get(path.tile()?)?;
            Some(LeftFile { path: path.to_string(), reason: reason.clone(), text: String::from(&**text) })
        });
        let mut not_given: Vec<_> = not_given.collect();
        not_given.sort_unstable_by(|a, b| a.path.cmp(&b.path));
        Self { id, not_given, files: files.into_iter().map(|(path, text)| (path.to_string(), text)).collect(), left, from_others }
    }

    /// Of what was handed over, what the workspace says that it did not take, and what is neither said nor there.
    fn missing_in(&self, upload: &Upload) -> (Vec<LeftFile>, Vec<NotHeld>) {
        // The repository of a workspace may keep a text with other ends of its lines.
        let same = |a: &str, b: &str| a == b || a.replace("\r\n", "\n") == b.replace("\r\n", "\n");
        let (mut said, mut not_held) = (Vec::new(), Vec::new());
        for (name, text) in &self.files {
            let Some(path) = Path::read(name) else { continue };
            let there = upload.files.get(&path);
            if there.is_some_and(|there| same(there, text)) {
                continue;
            }
            match upload.not_taken.get(&path) {
                Some(reason) => said.push(LeftFile { path: name.clone(), reason: reason.clone(), text: text.clone() }),
                None => not_held.push(NotHeld { path: name.clone(), why: if there.is_some() { Why::Different } else { Why::Missing } }),
            }
        }
        (said, not_held)
    }
}

/// The wait for which an upload is, when it says so: 409 `handover_pending` when it does not and there is one.
fn waits(everyone: &Everyone<'_>, account: &str, takes: Option<&str>) -> Answer<Option<String>> {
    let id = everyone.moving(account)?.handover;
    if id.is_some() && id.as_deref() != takes {
        return Err(Refusal::conflict(
            "handover_pending",
            "the board this account had on the hub must first be taken into the workspace: the runner takes it at its start (GET /api/workspace/handover) and names it in its uploads (X-Board-Handover); start the runner again, or update it",
        ));
    }
    Ok(id)
}

/// Nothing is kept for an account that is being deleted.
fn stands(account: &str) -> impl FnOnce(&Everyone<'_>) -> Answer<()> + Send + 'static {
    let account = account.to_owned();
    move |everyone| match everyone.account(&account)? {
        Some(_) => Ok(()),
        None => Err(Refusal::missing("not_found", "this account is gone")),
    }
}

/// At most five of them, and how many more there are: a notice stays short.
fn some<'a>(paths: impl ExactSizeIterator<Item = &'a str>) -> String {
    let more = paths.len().saturating_sub(5);
    let shown = paths.take(5).collect::<Vec<_>>().join(", ");
    if more > 0 { format!("{shown} (and {more} more)") } else { shown }
}

/// The wait of this account is over, although its workspace did not take what the hub handed over.
pub(crate) async fn end_handover(order: Order) -> Result<(), Failed> {
    let account = order.account().await?;
    let (handle, id) = (&account.handle, account.id.clone());
    let of = id.clone();
    let Some(handover) = order.kit.look_at_all(move |everyone| Ok(everyone.moving(&of)?.handover)).await? else {
        order.say(format!("\"{handle}\" has no board that waits for its workspace; nothing to end."));
        return Ok(());
    };
    let (data, of) = (order.kit.settings.data_dir.clone(), id.clone());
    // The hub may be running, so this only looks.
    let files = aside(move || {
        let views = Views::new(data);
        let board = match views.peek(&of, View::Published).map_err(fault)? {
            None => views.peek(&of, View::Draft).map_err(fault)?,
            published => published,
        };
        let kept = |path: &str| !matches!(Path::read(path), None | Some(Path::Playbook(_)));
        let files = board.into_iter().flat_map(|board| board.files).filter(|file| kept(&file.path));
        let reason = "the hand-over was ended by the person who runs this server";
        Ok(files.filter_map(|file| Some(LeftFile { path: file.path, reason: reason.to_owned(), text: file.text? })).collect::<Vec<_>>())
    });
    let files = files.await?;
    let (of, ends) = (id.clone(), handover.clone());
    if !order.kit.change_all(move |everyone| Ok(everyone.handed_over(&of, &ends)?)).await? {
        order.say(format!("The hand-over of \"{handle}\" ended meanwhile; nothing to end."));
        return Ok(());
    }
    order.say(format!("Ended the hand-over of \"{handle}\": its workspace's next upload is taken as it is, and its board takes the place of the one the hub held."));
    if files.is_empty() {
        order.say("The hub held no board for it, so nothing is kept.");
        return Ok(());
    }
    let count = files.len();
    match keep_left(&order.kit, &id, handover, By::Administrator, files).await {
        Ok(until) => {
            let until = moment(Some(&until.to_string()));
            order.say(format!("The board the hub held ({count} files) is kept for \"{handle}\" until {until}: Settings, Where your AI runs, downloads it."));
            Ok(())
        }
        Err(error) => Err(Failed::Because(format!(
            "the board the hub held could not be kept for \"{handle}\" ({error:#}); its files stay in the hub's views until the workspace's next upload."
        ))),
    }
}
