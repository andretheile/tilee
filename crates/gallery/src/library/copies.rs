//! The copies of a person's tiles that their builder prepared for others, and how one is offered.
//!
//! The copy waits until its owner has seen all of it and said yes. What the owner was shown has a hash, which comes back
//! with the yes, and what is wrong with a copy nobody can wave through: the builder changes the copy.

use std::sync::Arc;

use schemars::JsonSchema;
use serde::Serialize;
use serde_json::{Value, json};
use tilee_boards::TileId;
use tilee_check::{Copy, Problem, ShownProject};
use tilee_kit::{Answer, Caller, Refusal};
use tilee_rules::names::TileName;
use tilee_rules::say;
use tilee_rules::taken::{EXAMPLE, File, PLAYBOOK, Tile};
use tilee_workbench::projects::{Standing, standing};

use super::changes::Changes;
use super::entry::Reader;
use super::offers::{Offer, Offers, Prepared};
use super::{Change, Library};
use crate::ids::Id;

/// What a person says yes to when they offer a tile, and which of its versions they were shown.
const CONSENT: (&str, &str) = (
    "1",
    "I offer this tile's code, its description, the example data shown here and my display name to the other users of this server. My own data and my keys are \
     not included. Others may copy and change it. I can withdraw the offer later; copies others already took stay with them.",
);

/// A copy that was looked through.
pub struct Judged {
    copy: Arc<Copy>,
    problems: Vec<Problem>,
}

/// A copy as its owner is shown it.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "PreparedOffer")]
pub struct ShownCopy {
    widget: TileName,
    commit: String,
    files: Vec<File>,
    example: Value,
    title: String,
    description: String,
    contacts: Vec<String>,
    wants_secrets: Vec<String>,
    has_script: bool,
    /// What names all of it. It comes back with the yes.
    shown: String,
    /// Why it cannot be offered.
    problems: Vec<Problem>,
    /// What would be better, which keeps nobody from offering it.
    warnings: Vec<Problem>,
    preview: Option<String>,
    prepared_at: String,
    #[serde(flatten)]
    stands: Stands,
    /// What it changes in what is offered, if it changes anything.
    changes: Option<CopyChanges>,
    /// The project of packages that goes with it.
    project: Option<ShownProject>,
}

/// What there is of a tile besides its copy.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Stands {
    entry: Option<Offered>,
    /// When something in its folder changed last, if the workspace said so.
    tile_changed_at: Option<String>,
}

/// What its owner offers of it already.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "OwnEntryState")]
pub struct Offered {
    id: String,
    version: u32,
    offered_at: Option<String>,
    /// It is the very copy that is prepared.
    same: bool,
    /// An administrator took it down.
    removed: bool,
}

/// What a copy changes in what is offered.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CopyChanges {
    /// The version that is offered.
    since: u32,
    #[serde(flatten)]
    changes: Changes,
    /// What it is called or described as.
    card: bool,
    example: bool,
    playbook: bool,
}

/// Where a tile stands in this server's gallery.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "CopyStanding")]
pub struct ShownStanding {
    entry: Option<Offered>,
    /// When its copy came, if there is one.
    prepared_at: Option<String>,
}

/// What the builder is told of a copy before it is prepared.
#[derive(Serialize)]
pub struct Checked {
    problems: Vec<Problem>,
    warnings: Vec<Problem>,
    project: Option<ShownProject>,
    /// What the copy would be a new version of.
    offered: Option<Before>,
}

#[derive(Serialize)]
pub struct Before {
    version: u32,
    changes: Option<CopyChanges>,
}

impl Offered {
    fn of(offer: &Offer, hash: Option<&str>) -> Self {
        let Offer { id, facts, is_removed, .. } = offer;
        Self { id: id.clone(), version: facts.version, offered_at: facts.offered_at.clone(), same: hash == Some(&offer.hash), removed: *is_removed }
    }
}

impl CopyChanges {
    /// None when the copy is what is offered.
    fn of(offer: &Offer, copy: &Copy) -> Option<Self> {
        if offer.hash == copy.hash() {
            return None;
        }
        let facts = |files: &[File]| Tile::of_folder(files.iter().cloned()).facts();
        let differs = |name| offer.files.iter().find(|file| file.path == name).map(|file| &*file.content) != copy.file(name);
        let words = &offer.facts.words.en;
        Some(Self {
            since: offer.facts.version,
            changes: Changes::between(&facts(&offer.files), &facts(&copy.files)),
            card: words.title != copy.title || words.description != copy.description,
            example: differs(EXAMPLE),
            playbook: differs(PLAYBOOK),
        })
    }
}

impl Library {
    /// The copy that is kept of a tile, read but not looked through, and how it came.
    pub(super) async fn copy(&self, account: &Arc<str>, tile: &TileName) -> Answer<Option<(Copy, Prepared)>> {
        let (of, name) = (Arc::clone(account), tile.clone());
        let Some(prepared) = self.kit.look_at_all(move |everyone| Ok(Offers::of(everyone).prepared(&of, &name)?)).await? else { return Ok(None) };
        let (copy, prepared) = self.read(account, tile, prepared).await?;
        Ok(Some((copy, prepared)))
    }

    /// Reads a copy. Whether the project that it names goes with it is on record with its owner.
    async fn read(&self, account: &str, tile: &TileName, prepared: Prepared) -> Answer<(Copy, Prepared)> {
        let tile = tile.clone();
        let read = self.kit.look(account, move |own| {
            let mut failed = None;
            let copy = Copy::read(prepared.files.clone(), &prepared.left, &tile, |name| match standing(own, name) {
                Ok(Standing::Packages { ready: true, project }) => Ok(Some(*project)),
                Ok(Standing::Packages { ready: false, .. }) => Err(say!("library.problem.project_not_ready", name = &**name)),
                Ok(Standing::Repository) => Err(say!("library.problem.project_repository", name = &**name)),
                Ok(Standing::None) => Err(say!("library.problem.project_unknown", name = &**name)),
                Err(error) => {
                    failed = Some(error);
                    Ok(None)
                }
            });
            failed.map_or(Ok((copy, prepared)), Err)
        });
        read.await
    }

    async fn judged(&self, account: &Arc<str>, tile: &TileName, copy: Copy) -> Answer<Judged> {
        let copy = Arc::new(copy);
        let held = self.boards.contents(&TileId { owner: Arc::clone(account), name: tile.clone() }, false).await?;
        let private = self.judge.private_lines(account, Arc::clone(&copy), held.data, held.updated_at, self.kit.clock.now()).await?;
        let problems = copy.problems(&private);
        Ok(Judged { copy, problems })
    }

    async fn offer(&self, account: &Arc<str>, tile: &TileName) -> Answer<Option<Offer>> {
        let (account, tile) = (Arc::clone(account), tile.clone());
        self.kit.look_at_all(move |everyone| Ok(Offers::of(everyone).of_tile(&account, &tile)?)).await
    }

    /// What there is of a tile, beside a copy with this hash.
    async fn stands(&self, account: &Arc<str>, tile: &TileName, offer: Option<&Offer>, hash: Option<&str>) -> Answer<Stands> {
        let tile = TileId { owner: Arc::clone(account), name: tile.clone() };
        Ok(Stands { entry: offer.map(|offer| Offered::of(offer, hash)), tile_changed_at: self.boards.changed_at(&tile).await? })
    }

    async fn show_copy(&self, reader: &Reader, tile: &TileName, judged: &Judged, prepared: Prepared) -> Answer<ShownCopy> {
        let Judged { copy, problems } = judged;
        let offer = self.offer(&reader.account, tile).await?;
        let hash = copy.hash();
        Ok(ShownCopy {
            widget: tile.clone(),
            commit: prepared.commit,
            files: copy.files.clone(),
            example: copy.example.clone(),
            title: copy.title.clone(),
            description: copy.description.clone(),
            contacts: copy.contacts.iter().cloned().collect(),
            wants_secrets: copy.wants_secrets.iter().cloned().collect(),
            has_script: copy.has_script(),
            problems: problems.clone(),
            warnings: copy.warnings(),
            preview: self.preview_of_copy(reader, tile, &hash),
            prepared_at: prepared.at,
            stands: self.stands(&reader.account, tile, offer.as_ref(), Some(&hash)).await?,
            changes: offer.and_then(|offer| CopyChanges::of(&offer, copy)),
            project: copy.project.as_ref().map(|project| project.shown()),
            shown: hash,
        })
    }

    /// The copy of a tile for its owner, or what there is of the tile when nothing is prepared.
    pub async fn prepared(&self, reader: &Reader, tile: &TileName) -> Answer<ShownCopy> {
        let account = &reader.account;
        let Some((copy, prepared)) = self.copy(account, tile).await? else {
            let offer = self.offer(account, tile).await?;
            let Stands { entry, tile_changed_at } = self.stands(account, tile, offer.as_ref(), None).await?;
            let why = format!("nothing is prepared for \"{tile}\": the builder makes offers/{tile}/ with bin/board library prepare");
            return Err(Refusal::missing("not_prepared", why).beside("entry", entry).beside("tileChangedAt", tile_changed_at));
        };
        let judged = self.judged(account, tile, copy).await?;
        self.show_copy(reader, tile, &judged, prepared).await
    }

    /// What is offered of a tile, and when the copy came. Nothing is looked through for that.
    pub async fn standing(&self, account: &Arc<str>, tile: &TileName) -> Answer<ShownStanding> {
        let copy = self.copy(account, tile).await?;
        let hash = copy.as_ref().map(|(copy, _)| copy.hash());
        let offer = self.offer(account, tile).await?;
        Ok(ShownStanding { entry: offer.map(|offer| Offered::of(&offer, hash.as_deref())), prepared_at: copy.map(|(_, prepared)| prepared.at) })
    }

    /// What the builder has to know of a copy that is not prepared yet.
    pub async fn check(&self, account: &Arc<str>, tile: &TileName, copy: Prepared) -> Answer<Checked> {
        let (copy, _) = self.read(account, tile, copy).await?;
        let Judged { copy, problems } = self.judged(account, tile, copy).await?;
        let offer = self.offer(account, tile).await?.filter(|offer| !offer.is_removed);
        Ok(Checked {
            problems,
            warnings: copy.warnings(),
            project: copy.project.as_ref().map(|project| project.shown()),
            offered: offer.map(|offer| Before { version: offer.facts.version, changes: CopyChanges::of(&offer, &copy) }),
        })
    }

    /// Offers the copy of a tile to everybody on this server, and gives the id of the entry. The person saw the text of
    /// this name and the copy with this hash.
    pub async fn put(&self, caller: &Caller, reader: &Reader, tile: &TileName, (consent, seen): (&str, &str)) -> Answer<Id> {
        if consent != CONSENT.0 {
            let current = json!({ "version": CONSENT.0, "text": CONSENT.1 });
            return Err(Refusal::conflict("consent_outdated", "the consent text has changed; show the current one").beside("consent", current));
        }
        let account = &caller.account;
        let Some((copy, prepared)) = self.copy(account, tile).await? else {
            return Err(Refusal::missing("not_prepared", format!("nothing is prepared for \"{tile}\"")));
        };
        // Nothing is looked through for somebody who may not offer it anyway.
        let (of, name) = (Arc::clone(account), tile.clone());
        self.kit.look_at_all(move |everyone| Offers::of(everyone).may_offer(&of, &name)).await?;
        let judged = self.judged(account, tile, copy).await?;
        if judged.copy.hash() != seen {
            let shown = self.show_copy(reader, tile, &judged, prepared).await?;
            return Err(Refusal::conflict("changed", "the prepared copy changed since it was shown; look at it again").beside("prepared", shown));
        }
        let Judged { copy, problems } = judged;
        if !problems.is_empty() {
            let why = "the copy has faults; the builder changes the copy, nobody can wave a fault through";
            return Err(Refusal::new(axum::http::StatusCode::UNPROCESSABLE_ENTITY, "not_offerable", why).beside("problems", problems));
        }
        let (by, tile) = (caller.clone(), tile.clone());
        let put = self.kit.change_all(move |everyone| {
            by.still(everyone)?;
            let offers = Offers::of(everyone);
            offers.may_offer(&by.account, &tile)?;
            offers.put(&by.account, &tile, &copy, (by.person().unwrap_or(&by.account), CONSENT.0))
        });
        let id = Id::Offer(put.await?);
        self.changed(&Change::Offer(id.clone(), Arc::clone(account))).await;
        self.kit.happened("library.offered", [("account", json!(**account))]);
        Ok(id)
    }

    /// Takes back what somebody offered.
    pub async fn withdraw(&self, caller: &Caller, id: &str) -> Answer<()> {
        let unknown = || Refusal::missing("unknown_entry", "there is no such entry in the library");
        let id = id.parse().ok().filter(|id| matches!(id, Id::Offer(_))).ok_or_else(unknown)?;
        let (by, name) = (caller.clone(), id.to_string());
        let withdraw = self.kit.change_all(move |everyone| {
            by.still(everyone)?;
            Ok(Offers::of(everyone).withdraw(&by.account, &name)?)
        });
        if !withdraw.await? {
            return Err(unknown());
        }
        self.changed(&Change::Offer(id, Arc::clone(&caller.account))).await;
        Ok(())
    }

    /// The copies that are kept of an account's tiles, with the workspace's name for the state of each.
    pub async fn copies(&self, account: &Arc<str>) -> Answer<Vec<(String, String)>> {
        let account = Arc::clone(account);
        self.kit.look_at_all(move |everyone| Ok(Offers::of(everyone).all_prepared(&account)?)).await
    }

    /// Keeps what a workspace prepared of a tile, or nothing any more.
    pub async fn keep(&self, caller: &Caller, tile: TileName, copy: Option<Prepared>) -> Answer<()> {
        let (by, name) = (caller.clone(), tile.clone());
        let keep = self.kit.change_all(move |everyone| {
            by.still(everyone)?;
            let offers = Offers::of(everyone);
            match copy {
                Some(copy) => offers.prepare(&by.account, &name, &copy),
                None => Ok(offers.unprepare(&by.account, &name)?),
            }
        });
        if keep.await? {
            self.tell_owner(&caller.account, &tile);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::*;

    #[test]
    fn the_page_shows_what_a_person_says_yes_to() {
        let cases: Value = serde_json::from_str(include_str!("../../../../docs/test-vectors/gallery.json")).unwrap();
        assert_eq!(cases["offer"], json!({ "version": CONSENT.0, "text": CONSENT.1 }));
    }
}
