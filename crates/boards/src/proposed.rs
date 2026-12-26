//! New contents for a tile that wait for the yes of the person who may change it.
//!
//! What comes from a file, a picture, a mail or a page is never written into a tile by an agent. It is proposed, and only
//! the person puts it there: as a write of their own, which can be undone. What they read of it is what the hub found when
//! it compared the two contents, and never what the agent says of it.
//!
//! A proposal holds for the version of the tile that it was made from. Once the tile is at another one it can only be made
//! again.

use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Answer, Caller, Everyone, Own, Refusal, Time};
use tilee_rules::board::TileRef;
use tilee_rules::data_changes::Changes;
use tilee_rules::intake::Unsure;
use tilee_rules::text;
use tilee_storage::Json;
use tilee_storage::tiles::{self, NewProposal, ProposalAnswer, Proposed as Made, Taken};

use crate::contents::{Base, Data, New, Writer, not_shared};
use crate::{Boards, View};

/// One answer has room for proposals for so many tiles.
const IN_A_RUN: usize = 10;
const FROM_MOST: usize = 80;
/// So much of what a reader was not sure of is named; of the rest it is said how much there is.
const UNSURE_NAMED: usize = 3;

/// The whole new contents of a tile, for its person to take over.
pub struct Proposal {
    /// As the person's board names the tile.
    pub tile: TileRef,
    /// The version of the tile that they were made from.
    pub base: Option<Time>,
    /// What they came from, such as the name of a file.
    pub from: String,
    pub data: Data,
    /// The file, when the tile's own reader read it and no agent.
    pub read: Option<Read>,
}

/// What the tile's own reader read.
#[derive(Serialize, Deserialize)]
pub struct Read {
    /// Where the workspace keeps it, to be read once more.
    pub file: String,
    pub unsure: Option<Unsure>,
}

/// What proposes: a run, or a file that the person gave a tile.
pub struct Proposer {
    pub run: Arc<str>,
    pub routine: Option<Arc<str>>,
    pub conversation: String,
}

/// News: something was proposed.
#[derive(Clone, Debug)]
pub struct Proposed {
    pub account: Arc<str>,
    pub run: Arc<str>,
    pub tile: TileRef,
    pub id: i64,
}

/// A proposal as it stands now.
#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "ProposedContents")]
pub struct Waiting {
    pub id: i64,
    /// As the person's board names it.
    pub tile: String,
    pub at: Time,
    /// What it was made from, such as the name of a file.
    pub from: String,
    pub run: String,
    pub conversation: String,
    /// The one whose run made it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub routine: Option<String>,
    pub state: Stands,
    /// What taking it over changes, or changed; null when that cannot be told, and once the answer was no.
    #[schemars(with = "Option<Changes>")]
    pub changes: Option<Json>,
    /// It was taken over, and what was there before can be put back.
    #[serde(skip_serializing_if = "is_not")]
    #[schemars(extend("const" = true))]
    pub undo: bool,
    /// What the tile's own reader was not sure of in the file.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unsure: Option<Unsure>,
    /// The tile's own reader made it, and can do so again.
    #[serde(skip_serializing_if = "is_not")]
    #[schemars(extend("const" = true))]
    pub reader: bool,
}

/// How it stands with a proposal.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "ProposedState")]
pub enum Stands {
    Open,
    /// It waits still, but the tile changed since, so that it can only be made again.
    Changed,
    Taken,
    /// It was taken over, and that was undone.
    Back,
    No,
    /// The person wants it made again.
    Again,
    /// A newer one took its place.
    Replaced,
    /// It is not kept any longer, or the tile is no longer the person's to change.
    Gone,
}

#[allow(clippy::trivially_copy_pass_by_ref, reason = "serde gives a reference")]
fn is_not(flag: &bool) -> bool {
    !flag
}

pub(crate) const OPEN: &str = "open";
const TAKEN: &str = "taken";

/// A tile as the person may change it now.
struct Now {
    updated_at: Option<Time>,
    form: Option<i64>,
}

impl Now {
    /// Whether it is another one than a proposal was made from.
    fn is_past(&self, base: Option<Time>, form: Option<i64>) -> bool {
        self.updated_at != base || is_other_form(form, self.form)
    }
}

impl Boards {
    /// Keeps new contents for one of the account's tiles, or one that is shared with it to change, until the person takes
    /// them over. Nothing is written, so it needs no other yes. 409 `changed` when the tile is not at the version that they
    /// were made from, and `nothing_changes` when it holds just that.
    pub async fn propose(&self, caller: &Caller, by: Proposer, proposal: Proposal) -> Answer<Made> {
        let Proposal { tile: name, base, from, data, read } = proposal;
        let from = text::line(&from, FROM_MOST);
        if from.is_empty() {
            return Err(Refusal::invalid("invalid_body", "from says what the contents came from, such as the name of a file"));
        }
        if by.routine.is_some() && !name.is_own() {
            return Err(Refusal::forbidden("own_tiles_only", "a routine proposes changes of the user's own tiles only"));
        }
        let (writer, tile) = (Writer::of(caller), self.meant(&caller.account, &name).await?.ok_or_else(not_shared)?);
        let (published, form) = self.before(&writer, &tile).await?;
        let draft = self.board(&tile.owner, View::Draft).await?;
        if name.is_own() && draft.tiles.get(&tile.name).is_some_and(|tile| !tile.manifest.kind.has_own_page()) {
            return Err(Refusal::conflict("no_contents", format!("\"{name}\" shows a page and has no data of its own")));
        }
        let of = tile.name.clone();
        let held = self.0.kit.look(&tile.owner, move |own| Ok(own.contents(&of)?)).await?;
        let may = {
            let boards = self.clone();
            move |everyone: &Everyone<'_>| boards.right(everyone, &writer, &tile, published)
        };
        let (kit, account) = (Arc::clone(&self.0.kit), Arc::clone(&caller.account));
        let step = self.0.kit.change_if(&caller.account, may, move |own, right| {
            right.rest.into_iter().flatten().try_for_each(|rest| rest(own))?;
            if base != held.as_ref().map(|held| held.updated_at) {
                return Err(Refusal::conflict("changed", "the tile changed since the version the new contents were made from; read it again"));
            }
            let others: BTreeSet<_> = own.proposed()?.into_iter().filter(|made| *made.run == *by.run && *made.tile != *name).map(|made| made.tile).collect();
            if others.len() >= IN_A_RUN {
                return Err(Refusal::conflict("too_many", "this run proposed changes for as many tiles as one answer can show"));
            }
            let new = NewProposal {
                tile: name.to_string(),
                base,
                before: held.map(|held| held.json),
                from,
                run: by.run.to_string(),
                routine: by.routine.map(|routine| routine.to_string()),
                conversation: by.conversation,
                data_version: form,
                read: read.as_ref().map(Json::of).transpose()?,
            };
            let made = own.propose(&new, data.json())?.ok_or_else(|| Refusal::conflict("nothing_changes", "the tile holds exactly this already"))?;
            let news = Proposed { account: Arc::clone(&account), run: by.run, tile: name, id: made.id };
            tell_pages(own, &kit, &account);
            own.after(move || kit.tell(&news));
            Ok(made)
        });
        step.await
    }

    /// What was proposed to a person and is still kept, the newest first, each as it stands now.
    pub async fn proposed(&self, account: &Arc<str>) -> Answer<Vec<Waiting>> {
        let kept = self.0.kit.look(account, |own| Ok(own.proposed()?)).await?;
        let mut tiles: HashMap<String, Option<Now>> = HashMap::new();
        for made in kept.iter().filter(|made| made.state == OPEN || made.state == TAKEN) {
            if !tiles.contains_key(&made.tile) {
                tiles.insert(made.tile.clone(), self.now(account, &made.tile).await?);
            }
        }
        // What was made from contents that somebody shared does not outlast the share.
        let gone: Vec<_> = kept.iter().filter(|made| made.state == OPEN && made.tile.starts_with('@') && tiles[&made.tile].is_none()).map(|made| made.id).collect();
        if !gone.is_empty() {
            let close = move |own: &Own<'_>| gone.iter().try_for_each(|id| Ok(own.answer_proposal(*id, &ProposalAnswer::Gone).map(drop)?));
            self.0.kit.change(account, close).await?;
        }
        kept.into_iter().map(|made| waiting(tiles.get(&made.tile).and_then(Option::as_ref), made)).collect()
    }

    /// One that still waits, with the contents, for a person who looks at it.
    pub(crate) async fn proposal(&self, account: &Arc<str>, id: i64) -> Answer<(Waiting, Data)> {
        let (_, data) = self.waits(account, id).await?;
        let made = self.proposed(account).await?.into_iter().find(|made| made.id == id && made.state != Stands::Gone);
        Ok((made.ok_or_else(not_kept)?, data))
    }

    /// Puts it into the tile, as the person's own write.
    pub(crate) async fn take_over(&self, caller: &Caller, id: i64) -> Answer<()> {
        let (made, data) = self.waits(&caller.account, id).await?;
        let tile = self.meant(&caller.account, &tile_ref(&made.tile)?).await?.ok_or_else(not_shared)?;
        let writer = Writer::of(caller);
        let written = self.write_new(&writer, &tile, move |_, form| {
            if is_other_form(made.data_version, form) {
                return Err(Refusal::conflict("changed", "the tile changed since this was proposed"));
            }
            Ok(New { data, base: made.base.map_or(Base::Nothing, Base::From), alone: true, back: None })
        });
        let written = written.await?;
        self.answer(caller, id, ProposalAnswer::Taken(Taken { at: written.updated_at, earlier: written.replaced })).await.map(drop)
    }

    /// Puts back what was in the tile before a proposal was taken over.
    pub(crate) async fn undo_proposal(&self, caller: &Caller, id: i64, other_form: bool) -> Answer<()> {
        let (made, _) = self.0.kit.look(&caller.account, move |own| Ok(own.proposal(id)?)).await?.ok_or_else(not_kept)?;
        let Some(Taken { at, earlier: Some(earlier) }) = made.taken.filter(|_| made.state == TAKEN) else { return Err(not_kept()) };
        let tile = self.meant(&caller.account, &tile_ref(&made.tile)?).await?.ok_or_else(not_shared)?;
        self.put_back(&Writer::of(caller), &tile, earlier, Base::From(at), other_form).await?;
        self.answer(caller, id, ProposalAnswer::Back).await.map(drop)
    }

    /// The person does not want it, or wants it made again.
    pub(crate) async fn close(&self, caller: &Caller, id: i64, answer: ProposalAnswer) -> Answer<()> {
        if self.0.kit.look(&caller.account, move |own| Ok(own.proposal(id)?)).await?.is_none() {
            return Err(not_kept());
        }
        if self.answer(caller, id, answer).await? { Ok(()) } else { Err(answered()) }
    }

    /// Whether it still waited for this answer.
    async fn answer(&self, caller: &Caller, id: i64, answer: ProposalAnswer) -> Answer<bool> {
        let (kit, still) = (Arc::clone(&self.0.kit), caller.clone());
        let account = Arc::clone(&caller.account);
        let step = self.0.kit.change_if(
            &caller.account,
            move |everyone| still.still(everyone),
            move |own, ()| {
                let waited = own.answer_proposal(id, &answer)?;
                if waited {
                    tell_pages(own, &kit, &account);
                }
                Ok(waited)
            },
        );
        step.await
    }

    async fn waits(&self, account: &Arc<str>, id: i64) -> Answer<(tiles::Proposal, Data)> {
        let (made, contents) = self.0.kit.look(account, move |own| Ok(own.proposal(id)?)).await?.ok_or_else(not_kept)?;
        Ok((made, Data::kept(contents.ok_or_else(answered)?)?))
    }

    /// `None` when the tile is gone, or no longer the person's to change.
    async fn now(&self, account: &Arc<str>, tile: &str) -> Answer<Option<Now>> {
        let name = tile_ref(tile)?;
        let Some(tile) = self.changeable(account, &name).await? else { return Ok(None) };
        let form = self.form(&tile, if name.is_own() { View::Draft } else { View::Published }).await?;
        let held = self.0.kit.look(&tile.owner, move |own| Ok(own.contents(&tile.name)?)).await?;
        Ok(Some(Now { updated_at: held.map(|held| held.updated_at), form }))
    }
}

fn waiting(now: Option<&Now>, made: tiles::Proposal) -> Answer<Waiting> {
    let read: Option<Read> = made.read.as_ref().map(Json::read).transpose()?;
    let state = match (&*made.state, now) {
        (OPEN, Some(now)) if now.is_past(made.base, made.data_version) => Stands::Changed,
        (OPEN, Some(_)) => Stands::Open,
        (TAKEN, _) => Stands::Taken,
        ("back", _) => Stands::Back,
        ("no", _) => Stands::No,
        ("again", _) => Stands::Again,
        ("replaced", _) => Stands::Replaced,
        _ => Stands::Gone,
    };
    let is_there_still = |taken: Taken| taken.earlier.is_some() && now.is_some_and(|now| now.updated_at == Some(taken.at));
    let unsure = |Unsure { mut names, count }| {
        names.truncate(UNSURE_NAMED);
        Unsure { names, count }
    };
    Ok(Waiting {
        id: made.id,
        at: made.at,
        undo: state == Stands::Taken && made.taken.is_some_and(is_there_still),
        changes: made.changes.filter(|_| state != Stands::Gone),
        state,
        reader: read.is_some(),
        unsure: read.and_then(|read| read.unsure).map(unsure),
        tile: made.tile,
        from: made.from,
        run: made.run,
        conversation: made.conversation,
        routine: made.routine,
    })
}

/// The person's pages show what waits, and how much.
fn tell_pages(own: &Own<'_>, kit: &Arc<tilee_kit::Kit>, account: &Arc<str>) {
    let (kit, pages) = (Arc::clone(kit), Topic::Account(Arc::clone(account)));
    own.after(move || {
        for what in ["proposed", "notices"] {
            kit.live.tell(&pages, &Event::changed(what));
        }
    });
}

/// Whether the tile reads another form now than when something was made for it.
fn is_other_form(then: Option<i64>, now: Option<i64>) -> bool {
    then.zip(now).is_some_and(|(then, now)| then != now)
}

/// What was proposed for a tile is kept by the name that was right then.
pub(crate) fn tile_ref(kept: &str) -> Answer<TileRef> {
    TileRef::try_from(kept).map_err(|_| Refusal::impossible("a proposal is kept for something that names no tile"))
}

pub(crate) fn not_kept() -> Refusal {
    Refusal::missing("not_kept", "this proposed change is no longer kept")
}

fn answered() -> Refusal {
    Refusal::conflict("answered", "this proposed change was answered already")
}
