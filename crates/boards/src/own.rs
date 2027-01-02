//! How a board is changed. One whose account has no workspace is the hub's own: the hub changes it here itself. Any other
//! is its workspace's, which is asked.

use std::collections::{BTreeSet, HashMap};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use axum::http::StatusCode;
use schemars::JsonSchema;
use serde::Serialize;
use tilee_history::Head;
use tilee_kit::live::{Event, Topic};
use tilee_kit::secrets::{hash, random_secret};
use tilee_kit::{Answer, Caller, Everyone, Refusal, Time, typed};
use tilee_rules::Language;
use tilee_rules::names::TileName;
use tilee_rules::said::Sentence;
use tilee_rules::say;
use tilee_rules::triggers::LibraryTake;
use tilee_storage::{Back, WorkspaceMode};
use tokio::task::JoinHandle;

use crate::edit::{Brings, Edit, NotMade, Outcome, Plan, Take};
use crate::shelf::Turn;
use crate::space::megabytes;
use crate::texts::Texts;
use crate::upload::{Upload, too_large};
use crate::{Boards, Both, CHANGES_A_MINUTE, View, aside, fault, origins, withheld};

/// A change of a board that was made, or that its workspace was asked for.
pub struct Changed(Made);

enum Made {
    Here {
        outcome: Box<Outcome>,
        /// The new state of the board; `None` when nothing is different.
        revision: Option<String>,
        tile: Option<TileName>,
    },
    Asked {
        trigger: String,
        tile: Option<JoinHandle<Option<TileName>>>,
    },
}

/// What the page is told that changes its board. On a board that the hub keeps it is done at once; of a workspace the page
/// hears later how it went.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "BoardChanged")]
pub struct Answered<'a> {
    /// By this the page hears how it went.
    trigger: &'a str,
    #[serde(flatten)]
    here: Option<Here<'a>>,
}

#[derive(Serialize, JsonSchema)]
struct Here<'a> {
    outcome: &'a Outcome,
    #[serde(flatten)]
    applied: Applied<'a>,
}

/// What the page is told of a change that is made already.
#[derive(Serialize, JsonSchema)]
pub struct Applied<'a> {
    applied: ByHub,
    /// The new state of the board; null when nothing is different.
    #[schemars(extend("null" = true))]
    revision: Option<&'a str>,
    /// The tile that came onto the board.
    #[serde(skip_serializing_if = "Option::is_none")]
    widget: Option<&'a TileName>,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
enum ByHub {
    Hub,
}

impl Changed {
    /// What the page is answered, 202.
    #[must_use]
    pub fn answer(&self) -> (StatusCode, typed::Written<Answered<'static>>) {
        (StatusCode::ACCEPTED, typed::Written::<Answered<'static>>::json(self.told()))
    }

    /// The same for an answer that says more.
    #[must_use]
    pub fn told(&self) -> Answered<'_> {
        match &self.0 {
            Made::Here { outcome, revision, tile } => {
                let applied = Applied { applied: ByHub::Hub, revision: revision.as_deref(), widget: tile.as_ref() };
                Answered { trigger: &outcome.id, here: Some(Here { outcome, applied }) }
            }
            Made::Asked { trigger, .. } => Answered { trigger, here: None },
        }
    }

    /// The name of a tile that was taken, once it is on the board; `None` when it did not get there.
    pub async fn tile(self) -> Option<TileName> {
        match self.0 {
            Made::Here { tile, .. } => tile,
            Made::Asked { tile, .. } => tile?.await.ok()?,
        }
    }
}

/// Tiles that were put on a board a moment ago. A page that sends an arrangement cannot have shown them yet, so that it does
/// not take them off by not naming them.
#[derive(Default)]
pub(crate) struct Placed(Mutex<HashMap<Arc<str>, Vec<JustPlaced>>>);

struct JustPlaced {
    tile: TileName,
    at: Time,
}

const UNSEEN: Duration = Duration::from_secs(3);

impl Placed {
    fn note(&self, account: &Arc<str>, tile: TileName, now: Time) {
        let mut placed = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        placed.retain(|_, tiles| {
            tiles.retain(|placed| now < placed.at + UNSEEN);
            !tiles.is_empty()
        });
        placed.entry(Arc::clone(account)).or_default().push(JustPlaced { tile, at: now });
    }

    fn unseen(&self, account: &str, now: Time) -> Vec<TileName> {
        let placed = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        placed.get(account).into_iter().flatten().filter(|placed| now < placed.at + UNSEEN).map(|placed| placed.tile.clone()).collect()
    }

    pub fn forget(&self, account: &str) {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).remove(account);
    }
}

/// Whose board it is that the hub keeps itself.
struct Owner {
    name: String,
    language: Language,
}

impl Boards {
    /// Whether the hub keeps an account's board itself: it has no workspace, and none is there with a token that ended. One
    /// that is merely away has its board all the same.
    pub fn is_on_hub(&self, everyone: &Everyone<'_>, account: &str) -> Answer<bool> {
        if self.0.workspaces.is_there(account) || everyone.workspace_token(account)?.is_some() {
            return Ok(false);
        }
        Ok(everyone.account(account)?.is_some_and(|account| account.workspace_mode == WorkspaceMode::Hub))
    }

    /// Changes a board: the one way for the page and for every area, wherever the board is kept. On the hub it is done when
    /// this answers. Otherwise the workspace was asked: 409 `workspace_offline` when it is not there.
    pub async fn change(&self, caller: &Caller, edit: Edit) -> Answer<Changed> {
        let (boards, account) = (self.clone(), Arc::clone(&caller.account));
        if self.0.kit.look_at_all(move |everyone| boards.is_on_hub(everyone, &account)).await? {
            let counted = self.0.changes.take(Arc::clone(&caller.account), self.0.kit.clock.now());
            counted.map_err(|wait| Refusal::too_many(wait, format!("at most {CHANGES_A_MINUTE} changes a minute to a board on the hub; try again in a moment")))?;
            let still = caller.clone();
            // Its account can have got a workspace while this waited for its turn.
            if let Some(changed) = self.change_here(&caller.account, Some(edit.clone()), move |everyone| still.still(everyone)).await? {
                return Ok(changed);
            }
        }
        self.ask(&caller.account, edit).await
    }

    /// A copy that the account's pages wait for does not come after all: what comes before it did not go well. They hear why.
    pub fn gives_up(&self, account: &Arc<str>, take: &Take, why: Sentence) {
        self.0.workspaces.gives_up::<LibraryTake>(account, &take.id, take.names(), why);
    }

    /// Makes the first board of a new account, with nothing on it yet. Whoever made the account goes on in any case: without
    /// one, the first change begins with it.
    pub async fn begin(&self, account: &str) {
        if let Err(error) = self.change_here(&account.into(), None, |_| Ok(())).await {
            self.0.kit.log.warn("boards.begin-failed", &[("account", &format_args!("@{account}")), ("error", &error)]);
        }
    }

    async fn ask(&self, account: &Arc<str>, edit: Edit) -> Answer<Changed> {
        let edit = match edit {
            Edit::Restore { state, tile } => Edit::Restore { state: self.commit(account, &state, tile.as_ref()).await?, tile },
            edit => edit,
        };
        let kept = if let Edit::Take(_) = edit { self.0.kit.look(account, |own| Ok(own.tiles_with_data()?)).await? } else { Vec::new() };
        let asked = self.0.workspaces.ask(account, edit.trigger(&kept)?).await?;
        let trigger = asked.id.clone();
        let Edit::Take(take) = edit else { return Ok(Changed(Made::Asked { trigger, tile: None })) };
        let (boards, account) = (self.clone(), Arc::clone(account));
        // Where a tile is from is noted also when nobody waits to hear its name.
        let tile = tokio::spawn(async move {
            let outcome = asked.outcome().await;
            let tile: TileName = outcome.said("widget").filter(|_| outcome.ok)?;
            let (of, named) = (Arc::clone(&account), tile.clone());
            if let Err(error) = boards.0.kit.change_all(move |everyone| origins::note(everyone, &of, &named, &take.origin)).await {
                boards.0.kit.log.warn("boards.origin-lost", &[("account", &format_args!("@{account}")), ("tile", &tile), ("error", &error)]);
            }
            Some(tile)
        });
        Ok(Changed(Made::Asked { trigger, tile: Some(tile) }))
    }

    /// Makes a change of a board that the hub keeps itself, or its first state; `None` when the hub does not, or no more.
    /// `may` is asked in the step that does it.
    pub(crate) async fn change_here(&self, account: &Arc<str>, edit: Option<Edit>, may: impl FnOnce(&Everyone<'_>) -> Answer<()> + Send + 'static) -> Answer<Option<Changed>> {
        let (boards, account) = (self.clone(), Arc::clone(account));
        let change = async move {
            let turn = boards.0.shelf.turn(&account).await?;
            let Some(owner) = boards.goes_on_with(&turn).await? else { return Ok(None) };
            let stored = turn.texts(&boards.0.history).await?;
            let is_new = stored.draft.is_none() && stored.published.is_none();
            let begins = |texts: Option<Texts>| if is_new { Texts::first(owner.language) } else { texts.unwrap_or_default() };
            let before = Both { draft: begins(stored.draft), published: begins(stored.published) };
            let author = if let None | Some(Edit::StandardLook(_)) = edit { boards.0.kit.settings.name.clone() } else { owner.name };
            let plan = boards.plan(&account, edit, &before).await?;
            let mut now = before.clone();
            let said = match plan.make(&mut now) {
                Ok(notes) if notes.is_empty() => Sentence::plain(""),
                Ok(notes) => Sentence::joined(notes),
                Err(NotMade::Failed(why)) => return Ok(Some(boards.went(&account, &plan, Err(why)))),
                Err(NotMade::Refused(refusal)) => return Err(refusal),
            };
            whole(&now)?;
            if !is_new && now == before {
                return Ok(Some(boards.went(&account, &plan, Ok((said, None)))));
            }
            let id = new_state();
            let new = [(View::Published, Upload::of(&now.published, &id)?), (View::Draft, Upload::of(&now.draft, &id)?)];
            boards.makes_room(&turn, new.iter().map(|(_, upload)| upload.size()).sum::<Answer<_>>()?, now.published.new_bytes(&before.published)).await?;
            let step = {
                let (boards, account, brings) = (boards.clone(), Arc::clone(&account), plan.brings.clone());
                move |everyone: &Everyone<'_>| {
                    if !boards.is_on_hub(everyone, &account)? {
                        return Ok(None);
                    }
                    may(everyone)?;
                    if let Some(Brings { tile, taken: Some((origin, _)) }) = &brings {
                        origins::note(everyone, &account, tile, origin)?;
                    }
                    Ok(Some(()))
                }
            };
            if boards.put(&turn, new.into(), step).await?.is_none() {
                return Ok(None);
            }
            if let Some(Brings { tile, .. }) = &plan.brings {
                boards.0.placed.note(&account, tile.clone(), boards.0.kit.clock.now());
            }
            boards.keep_state(&turn, &id, now.published, &plan.message, author, plan.brings.clone()).await;
            Ok(Some(boards.went(&account, &plan, Ok((said, Some(id))))))
        };
        self.to_its_end(change).await
    }

    async fn plan(&self, account: &Arc<str>, edit: Option<Edit>, texts: &Both<Texts>) -> Answer<Plan> {
        Ok(match edit {
            None => Plan::first(),
            Some(Edit::Layout(layout)) => Plan::layout(layout, self.0.placed.unseen(account, self.0.kit.clock.now())),
            Some(Edit::Page(order)) => Plan::page(order),
            Some(Edit::Theme(theme)) => Plan::theme(theme),
            Some(Edit::StandardLook(theme)) => Plan::standard_look(theme),
            Some(Edit::Look { name, text, wear }) => Plan::look(name, text, wear),
            Some(Edit::Take(take)) => Plan::take(take, texts, &self.0.kit.look(account, |own| Ok(own.tiles_with_data()?)).await?)?,
            Some(Edit::Remove(tile)) => Plan::remove(tile, texts)?,
            Some(Edit::Restore { state, tile }) => self.back_to(account, state, tile).await?,
        })
    }

    /// The pages hear how a change went as they do of one that a workspace made, also when whoever asked is told it first.
    fn went(&self, account: &Arc<str>, plan: &Plan, went: Result<(Sentence, Option<String>), Sentence>) -> Changed {
        let ok = went.is_ok();
        let (said, revision) = went.unwrap_or_else(|why| (why, None));
        let outcome = Outcome { id: plan.id.clone(), kind: plan.kind, ok, message: said.text, message_said: said.said, names: plan.names.clone() };
        self.0.kit.live.tell(&Topic::Account(Arc::clone(account)), &Event::new("trigger", &outcome));
        let tile = plan.brings.as_ref().filter(|_| ok).map(|brings| brings.tile.clone());
        Changed(Made::Here { outcome: Box::new(outcome), revision, tile })
    }

    /// Whether what the hub keeps of a board of its own, its two views and its history, may become so large. The earliest
    /// states go when that is enough. A change that makes the board no larger is always taken, so that an account can come
    /// down. `views` is what the two will take on the disk, and `more` what comes into the history.
    async fn makes_room(&self, turn: &Turn<'_>, views: u64, more: u64) -> Answer<()> {
        let before = turn.size(View::Draft).await? + turn.size(View::Published).await?;
        let (history, account, most) = (Arc::clone(&self.0.history), Arc::clone(&turn.account), self.0.space.most());
        let board = views + more;
        aside(move || {
            let kept = || history.size(&account).map_err(fault);
            if board <= before || board + kept()? <= most {
                return Ok(());
            }
            if board <= most {
                history.trim(&account, most - board).map_err(fault)?;
            }
            let would_be = board + kept()?;
            if would_be <= most {
                return Ok(());
            }
            let message = format!(
                "a board on the hub (its tiles and its history) may keep at most {}, and this change would make it {}; remove a tile to make room",
                megabytes(most),
                megabytes(would_be)
            );
            Err(too_large("board_full", message))
        })
        .await
    }

    /// Adds a state to the history of a board on the hub. The board itself is stored already, so a history that cannot be
    /// written is only told in the log.
    async fn keep_state(&self, turn: &Turn<'_>, id: &str, board: Texts, message: &str, author: String, brings: Option<Brings>) {
        let (history, account) = (Arc::clone(&self.0.history), Arc::clone(&turn.account));
        let (id, message, at) = (id.to_owned(), message.to_owned(), self.0.kit.clock.now().to_string());
        let kept = aside(move || {
            let files: Vec<_> = board.files().iter().map(|(path, text)| (path.to_string(), text)).collect();
            let head = Head { id: &id, at: &at, message: &message, author: &author };
            history.record(&account, &head, files.iter().map(|(path, text)| (path.as_str(), &***text))).map_err(fault)?;
            if let Some(Brings { tile, taken: Some((origin, texts)) }) = brings {
                let text = |text: &Option<Arc<str>>| text.as_deref().unwrap_or_default().to_owned();
                history.note_taken(&account, &tile, origin.reference(), &text(&texts.page), &text(&texts.manifest)).map_err(fault)?;
            }
            Ok(())
        });
        if let Err(error) = kept.await {
            self.0.kit.log.warn("boards.history-lost", &[("account", &format_args!("@{}", turn.account)), ("error", &error)]);
        }
        self.0.kit.live.tell(&Topic::Account(Arc::clone(&turn.account)), &Event::changed("history"));
    }

    /// Whose board the hub keeps itself, once one that came back from a workspace is the hub's again; `None` for a board
    /// that the hub does not keep.
    async fn goes_on_with(&self, turn: &Turn<'_>) -> Answer<Option<Owner>> {
        let (boards, account) = (self.clone(), Arc::clone(&turn.account));
        let look = self.0.kit.look_at_all(move |everyone| {
            let Some(profile) = everyone.account(&account)? else { return Ok(None) };
            if !boards.is_on_hub(everyone, &account)? {
                return Ok(None);
            }
            Ok(Some((Owner { name: profile.name, language: everyone.language(&account)? }, everyone.moving(&account)?.back)))
        });
        let Some((owner, back)) = look.await? else { return Ok(None) };
        if let Some(back) = back {
            self.bring_back(turn, back, owner.language).await?;
        }
        Ok(Some(owner))
    }

    /// Goes on with a board that came back from a workspace, from what is published: what the builder there had not
    /// published yet never gets out by a change on the hub.
    async fn bring_back(&self, turn: &Turn<'_>, back: Back, language: Language) -> Answer<()> {
        let was_taken = back == Back::Taken;
        let (stored, boards) = (turn.texts(&self.0.history).await?, turn.boards().await?);
        let id = new_state();
        let (board, new, message) = match (stored.published, stored.draft) {
            (Some(published), draft) => {
                let new = if draft.is_some() && boards.are_same() { vec![] } else { vec![(View::Draft, Upload::of(&published, &id)?)] };
                (published, new, "The board as it was published by the workspace")
            }
            // The workspace never published anything, and what is there is not to get out.
            (None, Some(_)) if was_taken => {
                let first = Texts::first(language);
                let new = vec![(View::Published, Upload::of(&first, &id)?), (View::Draft, Upload::of(&first, &id)?)];
                (first, new, "Initial board")
            }
            (None, _) => (Texts::default(), vec![], ""),
        };
        if was_taken {
            // What was kept is of the time before the workspace had it.
            let (history, account) = (Arc::clone(&self.0.history), Arc::clone(&turn.account));
            aside(move || history.clear(&account).map_err(fault)).await?;
        }
        let account = Arc::clone(&turn.account);
        let brought = self.put(turn, new, move |everyone| {
            // It may have moved again.
            if everyone.moving(&account)?.back != Some(back) {
                return Ok(None);
            }
            everyone.brought_back(&account, back)?;
            withheld::end_all(everyone, &account)?;
            Ok(Some(()))
        });
        if brought.await?.is_some() {
            if was_taken && !board.files().is_empty() {
                self.keep_state(turn, &id, board, message, self.0.kit.settings.name.clone(), None).await;
            } else {
                self.0.kit.live.tell(&Topic::Account(Arc::clone(&turn.account)), &Event::changed("history"));
            }
        }
        Ok(())
    }

    /// Goes on with a board that came back from a workspace, when nobody else changes it.
    pub(crate) async fn comes_back(&self, account: Arc<str>) {
        let (boards, of) = (self.clone(), Arc::clone(&account));
        let brought = self.to_its_end(async move { boards.goes_on_with(&boards.0.shelf.turn(&of).await?).await.map(drop) });
        // It is tried again before its next change, and when the hub starts.
        if let Err(error) = brought.await {
            self.0.kit.log.warn("boards.not-brought-back", &[("account", &format_args!("@{account}")), ("error", &error)]);
        }
    }

    /// The same for all that came back while there was no hub to do it.
    pub(crate) async fn all_come_back(&self) {
        match self.0.kit.look_at_all(|everyone| Ok(everyone.boards_back()?)).await {
            Ok(back) => {
                for came in back {
                    self.comes_back(came.user.into()).await;
                }
            }
            Err(error) => self.0.kit.log.warn("boards.not-brought-back", &[("error", &error)]),
        }
    }
}

/// 409 `board_damaged` while files of the board are lost: they would be so for good with a change.
fn whole(texts: &Both<Texts>) -> Answer<()> {
    let lost: BTreeSet<_> = texts.draft.lost().union(texts.published.lost()).map(String::as_str).collect();
    if lost.is_empty() {
        return Ok(());
    }
    let files = lost.into_iter().take(10).collect::<Vec<_>>().join(", ");
    Err(Refusal::conflict("board_damaged", say!("hubboard.damaged", files = files).text))
}

/// A state is named as a commit is.
fn new_state() -> String {
    hash(&random_secret())[..40].to_owned()
}
