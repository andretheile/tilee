//! `/api/lists`: the lists that a person keeps, which are theirs alone to see, and those of others that they are on.

use std::fmt;
use std::ops::Deref;
use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Json;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_kit::typed::{Body, Done, get, patch, put};
use tilee_kit::{Answer, Caller, Refusal, Routes, Who, secrets};
use tilee_rules::text::{code_points, trim};
use tilee_storage::sharing::{Changed, LISTS, List, Lists, MEMBERS, OwnedList};
use tilee_storage::{Known, Named, Visitor};

use super::no_list;
use crate::tells::Again;
use crate::{Sharing, address};

const NAME_MAX: usize = 40;

pub(super) fn routes(sharing: &Arc<Sharing>) -> Routes {
    let this = || Arc::clone(sharing);
    Routes::new().at("/api/lists", Who::PERSON, get(all).post(create).with_state(this())).at("/api/lists/{list}", Who::PERSON, patch(rename).delete(remove).with_state(this())).at(
        "/api/lists/{list}/members/{handle}",
        Who::PERSON,
        put(add_member).delete(remove_member).with_state(this()),
    )
}

/// What a list is called.
#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(try_from = "String")]
#[schemars(inline, with = "String")]
pub(crate) struct ListName(String);

impl Deref for ListName {
    type Target = str;

    fn deref(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for ListName {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl TryFrom<String> for ListName {
    type Error = String;

    fn try_from(name: String) -> Result<Self, String> {
        let name = trim(&name);
        if name.is_empty() {
            Err("the name must not be empty".to_owned())
        } else if code_points(name) > NAME_MAX {
            Err(format!("the name may have at most {NAME_MAX} characters"))
        } else if name.contains(|c: char| c.is_ascii_control()) {
            Err("the name may not contain control characters".to_owned())
        } else {
            Ok(Self(name.to_owned()))
        }
    }
}

/// The name of a new list, or a new name of one.
#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "ListCalled")]
struct Called {
    name: ListName,
}

async fn called(sent: Body<Called>) -> Answer<String> {
    Ok(sent.json(super::audiences::BODY).await?.name.0)
}

/// A way in which somebody else shares with a person by name.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "MemberOf")]
struct SharesWithMe {
    /// The list they are on; `None` for what is shared with them alone.
    id: Option<String>,
    owner: Named,
    /// What they see through it, so that they know what leaving it ends.
    tiles: Vec<Titled>,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "TitledTile")]
struct Titled {
    #[serde(rename = "ref")]
    address: String,
    title: String,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "Lists")]
struct All {
    owned: Vec<OwnedList>,
    member_of: Vec<SharesWithMe>,
}

async fn all(State(this): State<Arc<Sharing>>, caller: Caller) -> Answer<Json<All>> {
    let account = caller.account.to_string();
    let found = this.kit.look_at_all(move |everyone| {
        let Lists { owned, member_of } = everyone.lists(&account)?;
        let mut ways: Vec<(Option<String>, Known, Vec<String>)> = Vec::new();
        for owner in everyone.person_owners(&account)? {
            let tiles = everyone.person_tiles(&owner.id, &account)?;
            ways.push((None, owner, tiles));
        }
        for list in member_of {
            let tiles = everyone.list_tiles(&list.owner.id, &list.id)?;
            ways.push((Some(list.id), list.owner, tiles));
        }
        Ok((owned, ways))
    });
    let (owned, ways) = found.await?;
    let boards = this.all_published(ways.iter().map(|(_, owner, _)| owner.id.clone())).await?;
    let viewer = caller.account.to_string();
    let member_of = this.kit.look_at_all(move |everyone| {
        let language = everyone.language(&viewer)?;
        let me = Visitor::User { id: viewer.clone() };
        let mut member_of = Vec::new();
        for (id, owner, names) in ways {
            let mut tiles = Vec::new();
            for name in names {
                let Some((board, (name, tile))) = boards.get(&owner.id).and_then(|board| Some((board, board.tiles.get_key_value(name.as_str())?))) else { continue };
                if board.seen(everyone, &me, &owner.id, name)?.is_some() {
                    tiles.push(Titled { address: address(&viewer, &owner.id, &owner.named.handle, name), title: tile.manifest.title_in(language).to_owned() });
                }
            }
            member_of.push(SharesWithMe { id, owner: owner.named, tiles });
        }
        Ok(member_of)
    });
    Ok(Json(All { owned, member_of: member_of.await? }))
}

fn taken(name: &str) -> Refusal {
    Refusal::conflict("list_name_taken", format!("you already have a list called \"{name}\""))
}

async fn create(State(this): State<Arc<Sharing>>, caller: Caller, sent: Body<Called>) -> Answer<(StatusCode, Json<OwnedList>)> {
    let name = called(sent).await?;
    let owner = caller.account.to_string();
    let made = this.change(&caller, &caller.account, move |everyone, _, tells| {
        let id = secrets::random::<12>();
        match everyone.create_list(&owner, &id, &name)? {
            Changed::Taken => return Err(taken(&name)),
            Changed::TooMany => return Err(Refusal::conflict("too_many_lists", format!("you can have at most {LISTS} lists"))),
            _ => tells.again(Again::Shares, [owner]),
        }
        Ok(OwnedList { id, name, members: Vec::new() })
    });
    Ok((StatusCode::CREATED, Json(made.await?)))
}

async fn rename(State(this): State<Arc<Sharing>>, caller: Caller, Path(list): Path<String>, sent: Body<Called>) -> Answer<Json<List>> {
    let name = called(sent).await?;
    let owner = caller.account.to_string();
    let renamed = this.change(&caller, &caller.account, move |everyone, _, tells| {
        match everyone.rename_list(&owner, &list, &name)? {
            Changed::NoList => return Err(no_list()),
            Changed::Taken => return Err(taken(&name)),
            // Its members never learn what it is called, or that it was renamed.
            _ => tells.again(Again::Shares, [owner]),
        }
        Ok(List { id: list, name })
    });
    Ok(Json(renamed.await?))
}

async fn remove(State(this): State<Arc<Sharing>>, caller: Caller, Path(list): Path<String>) -> Answer<Json<Done>> {
    let owner = caller.account.to_string();
    let removed = this.change(&caller, &caller.account, move |everyone, _, tells| {
        let deleted = everyone.delete_list(&owner, &list)?.ok_or_else(no_list)?;
        tells.again(Again::Shares, deleted.members.clone());
        tells.again(Again::Shares, [owner]);
        tells.shared(deleted.members);
        tells.page();
        Ok(())
    });
    removed.await?;
    Ok(Json(Done::IT_IS))
}

async fn add_member(State(this): State<Arc<Sharing>>, caller: Caller, Path((list, handle)): Path<(String, String)>) -> Answer<Json<Done>> {
    let (sharing, owner) = (Arc::clone(&this), caller.account.to_string());
    let added = this.change(&caller, &caller.account, move |everyone, _, tells| {
        let person = [sharing.naming.read(everyone, &handle)?];
        sharing.naming.may_name(everyone, &owner, &person)?;
        let [person] = person;
        match everyone.add_member(&owner, &list, &person.id)? {
            Changed::NoList => return Err(no_list()),
            Changed::NoPerson => return Err(sharing.naming.nobody(everyone, &owner, &person)),
            Changed::Own => return Err(Refusal::invalid("own_list", "you always see your own widgets; add other people to your lists")),
            Changed::Full => return Err(Refusal::conflict("list_full", format!("a list can have at most {MEMBERS} members"))),
            Changed::Done => {
                tells.again(Again::Shares, [&owner, &person.id]);
                tells.shared([person.id]);
                tells.page();
            }
            Changed::Already | Changed::Taken | Changed::TooMany => (),
        }
        Ok(())
    });
    added.await?;
    Ok(Json(Done::IT_IS))
}

/// The list's owner takes anybody off it, and somebody who is on it themself.
async fn remove_member(State(this): State<Arc<Sharing>>, caller: Caller, Path((list, handle)): Path<(String, String)>) -> Answer<Json<Done>> {
    let (sharing, account) = (Arc::clone(&this), caller.account.to_string());
    let named = list.clone();
    let owner = this.kit.look_at_all(move |everyone| Ok(everyone.owner_of_list(&named)?)).await?.ok_or_else(no_list)?;
    let removed = this.change(&caller, &owner, move |everyone, _, tells| {
        let person = sharing.naming.read(everyone, &handle)?.id;
        let left = everyone.remove_member(&account, &list, &person)?.ok_or_else(no_list)?;
        if left.removed {
            if person == account {
                // Whoever left by themself is not told that the owner stopped.
                everyone.forget_titles(&account, &left.owner)?;
            }
            tells.again(Again::Shares, [&left.owner, &person]);
            tells.shared([person]);
            tells.page();
        }
        Ok(())
    });
    removed.await?;
    Ok(Json(Done::IT_IS))
}
