//! `/api/shares`: whom each of a person's tiles is shared with, and the tile's public link.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Json;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_kit::typed::{Body, Done, get, post, put};
use tilee_kit::{Answer, Caller, Everyone, Refusal, Routes, Who, secrets};
use tilee_rules::manifest::Reach;
use tilee_rules::names::TileName;
use tilee_rules::said::{HUB, Said};
use tilee_storage::sharing::{LISTS, ListShare, PERSONS, Share, Shared};
use tilee_storage::{Access, Named};
use tilee_workbench::Workbench;

use super::no_list;
use crate::tells::{Again, Tells};
use crate::{Sharing, people};
use tilee_boards::{Board, Tile};

/// The most bytes a request here sends.
pub(super) const BODY: usize = 16 * 1024;

/// How many tiles one request shares at most: more than a folder holds.
const TILES: usize = 100;

pub(super) fn routes(sharing: &Arc<Sharing>) -> Routes {
    let this = || Arc::clone(sharing);
    Routes::new()
        .at("/api/shares", Who::PERSON, get(all).post(share_many).with_state(this()))
        .at("/api/shares/log", Who::PERSON, get(log).with_state(this()))
        .at("/api/shares/{tile}", Who::PERSON, put(share).with_state(this()))
        .at("/api/shares/{tile}/people/{handle}", Who::PERSON, put(share_person).delete(stop_person).with_state(this()))
        .at("/api/shares/{tile}/public-link", Who::PERSON, post(create_link).delete(revoke_link).with_state(this()))
        .at("/api/workspace/shares", Who::WORKSPACE | Who::READING_APP, axum::routing::get(for_workspace).with_state(this()))
}

/// Whom a tile is shared with, as its owner sees it.
#[derive(Serialize, JsonSchema)]
struct Audience {
    lists: Vec<ListShare>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    persons: Vec<NamedShare>,
    instance: ForEveryone,
    public: Option<PublicLink>,
    page: bool,
    /// The tile knows its people.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[schemars(extend("const" = true))]
    people: bool,
}

/// Somebody whom a tile is shared with, without a list.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "PersonShare")]
struct NamedShare {
    #[serde(flatten)]
    who: Named,
    access: Access,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct PublicLink {
    url: String,
    created_at: String,
}

/// What everyone on the server may do with a tile.
#[derive(Clone, Copy, Serialize, Deserialize, JsonSchema)]
#[serde(try_from = "Word", into = "Word")]
struct ForEveryone(Option<Access>);

/// The same as it is written: `false`, `"view"` or `"edit"`.
#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(untagged, expecting = "instance is false, \"view\" or \"edit\"")]
enum Word {
    Is(#[schemars(extend("const" = false))] bool),
    May(Access),
}

impl TryFrom<Word> for ForEveryone {
    type Error = &'static str;

    fn try_from(word: Word) -> Result<Self, Self::Error> {
        match word {
            Word::Is(false) => Ok(Self(None)),
            Word::May(access) => Ok(Self(Some(access))),
            Word::Is(true) => Err("instance is false, \"view\" or \"edit\""),
        }
    }
}

impl From<ForEveryone> for Word {
    fn from(ForEveryone(may): ForEveryone) -> Self {
        may.map_or(Self::Is(false), Self::May)
    }
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct ToList {
    id: String,
    #[serde(default = "view")]
    access: Access,
}

fn view() -> Access {
    Access::View
}

fn to_lists(lists: Vec<ToList>) -> Vec<Share> {
    lists.into_iter().map(|ToList { id, access }| Share { id, access }).collect()
}

/// A tile with its name, as a request says it.
fn name_of(tile: &str) -> Answer<()> {
    let is_name = TileName::try_from(tile).is_ok();
    if is_name { Ok(()) } else { Err(Refusal::invalid("invalid_widget_name", "widget names are lowercase letters, digits and hyphens, at most 40 characters")) }
}

/// Refuses a tile that others cannot be shown there, and answers with the tile.
fn shareable<'a>(board: &'a Board, name: &str, to: Reach) -> Answer<&'a Tile> {
    let Some(tile) = board.tiles.get(name) else {
        return Err(Refusal::conflict("not_published", format!("\"{name}\" is not in your published board: a widget can be shared once your agent has committed it")));
    };
    match tile.manifest.kind.reach() {
        Reach::Owner => Err(Refusal::conflict("owner_only", format!("\"{name}\" is for you alone: it cannot be shared, put on a page or given a link"))),
        Reach::Page if to != Reach::Page => {
            Err(Refusal::conflict("site_page_only", "a site is shown to others only on your page, at its own public address: put it on your page instead"))
        }
        _ => Ok(tile),
    }
}

/// What the store made of a share, as whoever asked for it is told.
fn accept(shared: Shared, no_person: impl FnOnce(&str) -> Refusal) -> Answer<()> {
    match shared {
        Shared::Done => Ok(()),
        Shared::NoList => Err(no_list()),
        Shared::NoPerson(id) => Err(no_person(&id)),
        Shared::Own => Err(Refusal::invalid("own_tile", "you always see your own widgets; share them with other people")),
        Shared::TooMany => Err(Refusal::conflict("too_many_persons", format!("a tile can be shared with at most {PERSONS} people one by one; make a list of them"))),
    }
}

impl Sharing {
    /// Changes whom these tiles of the caller's are shared with. Whoever saw one of them before or sees it now is told.
    async fn share<T: Send + 'static>(
        self: &Arc<Self>,
        caller: &Caller,
        tiles: Vec<String>,
        work: impl FnOnce(&Everyone<'_>, &str, &Board, &mut Tells) -> Answer<T> + Send + 'static,
    ) -> Answer<T> {
        let (this, owner) = (Arc::clone(self), caller.account.to_string());
        let shared = self.change(caller, &caller.account, move |everyone, board, tells| {
            let viewers = |everyone| this.viewers_of(everyone, &owner, tiles.iter().map(String::as_str));
            tells.shared(viewers(everyone)?);
            let answer = work(everyone, &owner, board, tells)?;
            tells.shared(viewers(everyone)?);
            tells.again(Again::Shares, [owner]);
            tells.page();
            Ok(answer)
        });
        shared.await
    }

    /// Whom these tiles are shared with now, each by its name.
    async fn audiences(self: &Arc<Self>, owner: &str, tiles: Vec<String>) -> Answer<BTreeMap<String, Audience>> {
        let (this, owner) = (Arc::clone(self), owner.to_owned());
        let audiences = self.kit.look_at_all(move |everyone| {
            let knowing = people::switched(everyone, &owner)?;
            let one = |tile: String| Ok((tile.clone(), this.told(everyone.audience(&owner, &tile)?, knowing.contains(&tile))));
            tiles.into_iter().map(one).collect()
        });
        audiences.await
    }

    async fn audience(self: &Arc<Self>, owner: &str, tile: String) -> Answer<Json<Audience>> {
        let one = self.audiences(owner, vec![tile]).await?.into_values().next();
        one.map(Json).ok_or_else(|| Refusal::impossible("a tile that was asked for has no audience, not even an empty one"))
    }

    fn told(&self, audience: tilee_storage::sharing::Audience, people: bool) -> Audience {
        Audience {
            lists: audience.lists,
            persons: audience.persons.into_iter().map(|share| NamedShare { who: share.person.named, access: share.access }).collect(),
            instance: ForEveryone(audience.everyone),
            public: audience.link.map(|link| PublicLink { url: self.link_to(&link.token), created_at: link.created_at }),
            page: audience.page,
            people,
        }
    }

    fn link_to(&self, token: &str) -> String {
        format!("{}/p/{token}", self.kit.settings.origin.as_str())
    }
}

/// Every tile of the account that is shared, or some of them.
#[derive(Serialize, JsonSchema)]
struct Shares {
    widgets: BTreeMap<String, Audience>,
}

async fn all(State(this): State<Arc<Sharing>>, caller: Caller) -> Answer<Json<Shares>> {
    let sharing = Arc::clone(&this);
    let found = this.kit.look_at_all(move |everyone| {
        let knowing = people::switched(everyone, &caller.account)?;
        let audiences = everyone.audiences(&caller.account)?.into_iter();
        Ok(audiences.map(|(tile, audience)| (tile.clone(), sharing.told(audience, knowing.contains(&tile)))).collect::<BTreeMap<_, _>>())
    });
    Ok(Json(Shares { widgets: found.await? }))
}

/// A line of the log as the page has it: the code for its reader's language, and the English for whoever has none.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "ShareLogEntry")]
struct Line {
    at: String,
    widget: String,
    change: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    change_said: Option<Said>,
}

async fn log(State(this): State<Arc<Sharing>>, caller: Caller) -> Answer<Json<Vec<Line>>> {
    let lines = this.kit.look_at_all(move |everyone| Ok(everyone.log(&caller.account)?));
    let lines = lines.await?.into_iter().map(|line| {
        let said: Option<Said> = line.said.and_then(|said| serde_json::from_value(said).ok());
        let again = said.as_ref().and_then(|said| HUB.again(said));
        Line { at: line.at, widget: line.tile, change_said: said.filter(|_| again.is_some()), change: again.unwrap_or(line.text) }
    });
    Ok(Json(lines.collect()))
}

/// Whom a tile is to be shared with, besides the people it is shared with one by one.
#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "AudienceUpdate")]
struct Wanted {
    lists: Vec<ToList>,
    instance: ForEveryone,
    /// On the owner's page; it stays as it is when this is left out.
    page: Option<bool>,
    /// The tile is to know its people; that stays as it is when this is left out.
    people: Option<bool>,
}

async fn share(State(this): State<Arc<Sharing>>, caller: Caller, Path(tile): Path<String>, sent: Body<Wanted>) -> Answer<Json<Audience>> {
    name_of(&tile)?;
    let Wanted { lists, instance: ForEveryone(instance), page, people } = sent.json(BODY).await?;
    if page == Some(true) && !this.kit.settings.pages {
        return Err(Refusal::conflict("pages_off", "this server has no pages (PAGES is off)"));
    }
    let lists = to_lists(lists);
    let (sharing, name) = (Arc::clone(&this), tile.clone());
    let shared = this.share(&caller, vec![tile.clone()], move |everyone, owner, board, tells| {
        // Taking a share away is always possible.
        if !lists.is_empty() || instance.is_some() {
            shareable(board, &name, Reach::Anyone)?;
        } else if page == Some(true) {
            shareable(board, &name, Reach::Page)?;
        }
        if instance.is_some() && people.unwrap_or(people::is_switched(everyone, owner, &name)?) {
            let why = "a tile that knows its people is shared with people by name only: switch that off first, or share it by name";
            return Err(Refusal::conflict("people_named_only", why));
        }
        let page = page.filter(|_| sharing.kit.settings.pages);
        let author = if people == Some(true) { Some(people::offered(&sharing, everyone, owner, board, &name, &lists)?) } else { None };
        accept(everyone.set_audience(owner, &name, &lists, instance, page)?, |_| Refusal::impossible("a list was refused as a person"))?;
        match author {
            Some(author) => people::switch_on(everyone, owner, &name, &author, tells)?,
            None if people == Some(false) => people::switch_off(everyone, owner, &name, tells)?,
            None => (),
        }
        Ok(())
    });
    shared.await?;
    this.audience(&caller.account, tile).await
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "PersonMay")]
struct May {
    access: Access,
}

/// Shares a tile with one person. Whom else it is shared with stays, so that two pages of the owner cannot undo each
/// other's change.
async fn share_person(State(this): State<Arc<Sharing>>, caller: Caller, Path((tile, handle)): Path<(String, String)>, sent: Body<May>) -> Answer<Json<Audience>> {
    name_of(&tile)?;
    let May { access } = sent.json(BODY).await?;
    let (sharing, name) = (Arc::clone(&this), tile.clone());
    let shared = this.share(&caller, vec![tile.clone()], move |everyone, owner, board, _| {
        // The tile comes first: a refusal of it says nothing of the handle.
        shareable(board, &name, Reach::Anyone)?;
        let person = [sharing.naming.read(everyone, &handle)?];
        sharing.naming.may_name(everyone, owner, &person)?;
        let [person] = person;
        accept(everyone.share_person(owner, &name, &person.id, access)?, |_| sharing.naming.nobody(everyone, owner, &person))
    });
    shared.await?;
    this.audience(&caller.account, tile).await
}

/// It is always possible, and answers the same whoever has the handle.
async fn stop_person(State(this): State<Arc<Sharing>>, caller: Caller, Path((tile, handle)): Path<(String, String)>) -> Answer<Json<Audience>> {
    name_of(&tile)?;
    let (sharing, name) = (Arc::clone(&this), tile.clone());
    let stopped = this.share(&caller, vec![tile.clone()], move |everyone, owner, _, _| {
        let person = sharing.naming.read(everyone, &handle)?;
        Ok(everyone.stop_person(owner, &name, &person.id)?)
    });
    stopped.await?;
    this.audience(&caller.account, tile).await
}

#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "ManyShares")]
struct Many {
    widgets: Vec<TileName>,
    lists: Vec<ToList>,
    #[serde(default)]
    persons: Vec<ToPerson>,
    instance: ForEveryone,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct ToPerson {
    handle: String,
    access: Access,
}

impl Many {
    fn check(&self) -> Answer<()> {
        let wrong = |what: String| Err(Refusal::invalid("invalid_body", what));
        if self.widgets.is_empty() {
            wrong("name at least one widget".to_owned())
        } else if self.widgets.len() > TILES {
            wrong(format!("at most {TILES} widgets at once"))
        } else if self.lists.len() > LISTS as usize {
            wrong(format!("at most {LISTS} lists"))
        } else if self.persons.len() > PERSONS {
            wrong(format!("at most {PERSONS} people"))
        } else if self.lists.is_empty() && self.persons.is_empty() && self.instance.0.is_none() {
            Err(Refusal::invalid("nobody", "name a person, a list or everyone on the server"))
        } else {
            Ok(())
        }
    }
}

/// Several tiles at once, such as those of a folder: each gets these besides whom it has, all at the same moment, or none
/// does. That they are together is kept nowhere.
async fn share_many(State(this): State<Arc<Sharing>>, caller: Caller, sent: Body<Many>) -> Answer<Json<Shares>> {
    let many = sent.json(BODY).await?;
    many.check()?;
    let Many { widgets, lists, persons, instance: ForEveryone(instance) } = many;
    let tiles: Vec<String> = widgets.into_iter().map(String::from).collect::<BTreeSet<_>>().into_iter().collect();
    let (lists, names, sharing) = (to_lists(lists), tiles.clone(), Arc::clone(&this));
    let shared = this.share(&caller, tiles.clone(), move |everyone, owner, board, _| {
        for name in &names {
            shareable(board, name, Reach::Anyone)?;
            if instance.is_some() && people::is_switched(everyone, owner, name)? {
                return Err(Refusal::conflict("people_named_only", format!("\"{name}\" knows its people, so it is shared with people by name only")));
            }
        }
        // Whoever is named twice gets what they were named with last.
        let (mut named, mut shares) = (Vec::new(), Vec::new());
        for ToPerson { handle, access } in persons.into_iter().rev() {
            let person = sharing.naming.read(everyone, &handle)?;
            if !named.iter().any(|other: &crate::naming::Named| other.handle == person.handle) {
                shares.push(Share { id: person.id.clone(), access });
                named.push(person);
            }
        }
        named.reverse();
        shares.reverse();
        sharing.naming.may_name(everyone, owner, &named)?;
        accept(everyone.share_many(owner, &names, &lists, &shares, instance)?, |id| {
            let missing = named.iter().find(|person| person.id == id);
            missing.map_or_else(|| Refusal::impossible("a person was refused who was not named"), |person| sharing.naming.nobody(everyone, owner, person))
        })
    });
    shared.await?;
    Ok(Json(Shares { widgets: this.audiences(&caller.account, tiles).await? }))
}

#[derive(Serialize, JsonSchema)]
struct NewLink {
    url: String,
}

async fn create_link(State(this): State<Arc<Sharing>>, caller: Caller, Path(tile): Path<String>) -> Answer<(StatusCode, Json<NewLink>)> {
    name_of(&tile)?;
    let owner = caller.account.to_string();
    let token = secrets::random_secret();
    let url = this.link_to(&token);
    let created = this.change(&caller, &caller.account, move |everyone, board, tells| {
        shareable(board, &tile, Reach::Anyone)?;
        if let Some(replaced) = everyone.create_link(&owner, &tile, &token, &secrets::hash(&token))? {
            tells.link_ended(replaced.hash);
        }
        tells.again(Again::Shares, [owner]);
        Ok(())
    });
    created.await?;
    Ok((StatusCode::CREATED, Json(NewLink { url })))
}

async fn revoke_link(State(this): State<Arc<Sharing>>, caller: Caller, Path(tile): Path<String>) -> Answer<Json<Done>> {
    name_of(&tile)?;
    let owner = caller.account.to_string();
    let revoked = this.change(&caller, &caller.account, move |everyone, _, tells| {
        if let Some(revoked) = everyone.revoke_link(&owner, &tile)? {
            tells.link_ended(revoked.hash);
            tells.again(Again::Shares, [owner]);
        }
        Ok(())
    });
    revoked.await?;
    Ok(Json(Done::IT_IS))
}

/// Whom a tile is shared with, as an agent in the owner's workspace is told: how many people, and never who.
#[derive(Default, Serialize)]
struct Counted {
    lists: Vec<String>,
    instance: bool,
    public: bool,
    page: bool,
    /// Those of all these who may change it.
    edit: Vec<String>,
    /// Another system writes its contents.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    push: bool,
}

impl From<tilee_storage::sharing::Audience> for Counted {
    fn from(audience: tilee_storage::sharing::Audience) -> Self {
        let named = |only: Option<Access>| {
            let lists = audience.lists.iter().filter(|share| only.is_none_or(|only| share.access == only)).map(|share| share.list.name.clone());
            let persons = match audience.persons.iter().filter(|share| only.is_none_or(|only| share.access == only)).count() {
                0 => None,
                1 => Some("1 person by name".to_owned()),
                many => Some(format!("{many} people by name")),
            };
            lists.chain(persons).collect::<Vec<String>>()
        };
        let mut edit = named(Some(Access::Edit));
        if audience.everyone == Some(Access::Edit) {
            edit.push("instance".to_owned());
        }
        Self { lists: named(None), instance: audience.everyone.is_some(), public: audience.link.is_some(), page: audience.page, edit, push: false }
    }
}

async fn for_workspace(State(this): State<Arc<Sharing>>, caller: Caller) -> Answer<Json<Value>> {
    let found = this.kit.look_at_all(move |everyone| {
        let mut tiles: BTreeMap<String, Counted> = everyone.audiences(&caller.account)?.into_iter().map(|(tile, audience)| (tile, audience.into())).collect();
        for tile in Workbench::pushed(everyone, &caller.account)? {
            tiles.entry(tile).or_default().push = true;
        }
        Ok(tiles)
    });
    Ok(Json(json!({ "widgets": found.await? })))
}
