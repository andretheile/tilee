//! The tiles: which there are, and what they hold.

use std::collections::HashMap;
use std::fmt;

use axum::http::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_boards::View;
use tilee_rules::Language;
use tilee_rules::addresses;
use tilee_rules::manifest::{Kind, Manifest, Reach};
use tilee_rules::names::TileName;
use tilee_rules::problems::Problems;
use url::form_urlencoded::byte_serialize;

use super::schema::object;
use super::text::{MOST, as_many_as_fit, length, notes, outline, page, part, shorter};
use super::{Call, Does, Done, NotDone, Told, Tool, runs, runs_alone};

/// So many items, fields or characters of a part are told at the most.
const MOST_OF_PART: usize = 200;
const LONGEST_POINTER: u32 = 500;
const LONGEST_DESCRIPTION: usize = 200;

pub(super) fn tools() -> [Tool; 3] {
    [
        Tool {
            name: "list_tiles",
            title: "List tiles",
            about: "The tiles of the person's board: their own (name, title, description, kind, whether it is on the board, whether it holds data, and with whom it is shared) and those other people \
                    share with them (as \"@owner/name\", with what they may do).",
            right: "board:read",
            does: Does::Reads,
            takes: object(&[], []),
            run: runs_alone(list),
        },
        Tool {
            name: "read_tile_data",
            title: "Read a tile's data",
            about: "A tile's data, with its title, description and notes on its data's shape, its updated_at (pass it as base when you write) and who changed it. Large data: read a part with pointer \
                    (RFC 6901), and offset and limit for a list.",
            right: "board:read",
            does: Does::Reads,
            takes: object(
                &["tile"],
                [
                    ("tile", named()),
                    ("pointer", json!({ "type": "string", "maxLength": LONGEST_POINTER, "description": "a JSON Pointer (RFC 6901) to a part of the data, such as /items" })),
                    ("offset", json!({ "type": "integer", "minimum": 0, "description": "the first item, key or character of the part to return" })),
                    ("limit", json!({ "type": "integer", "minimum": 1, "maximum": MOST_OF_PART, "description": "at most this many items, keys or characters" })),
                ],
            ),
            run: runs(read),
        },
        Tool {
            name: "write_tile_data",
            title: "Replace a tile's data",
            about: "Replaces a tile's whole data. Read it first; keep its shape exactly and change only what the person asked for; pass the updated_at you read as base (null when the tile had no \
                    data). When someone changed it meanwhile, nothing is written and the current data comes back: apply the change to it and try again.",
            right: "board:write",
            does: Does::Replaces,
            takes: object(
                &["tile", "data", "base"],
                [
                    ("tile", named()),
                    ("data", json!({ "description": "the tile's new data, whole: any JSON value of at most 1 MB" })),
                    (
                        "base",
                        json!({ "type": ["string", "null"], "maxLength": 40, "description": "the updated_at of the data this change is based on, or null when the tile had none" }),
                    ),
                ],
            ),
            run: runs(write),
        },
    ]
}

/// The schema of a tile's name.
pub(super) fn own() -> Value {
    json!({ "type": "string", "pattern": "^[a-z0-9][a-z0-9-]{0,39}$" })
}

/// That of a tile's name or the address of a shared one.
pub(super) fn named() -> Value {
    let pattern = r"^(?:[a-z0-9][a-z0-9-]{0,39}|@([a-z0-9][a-z0-9_-]{0,39}(?:@[a-z0-9_.-]{1,253}(?::[1-9][0-9]{0,4})?)?)\/([a-z0-9][a-z0-9-]{0,39}))$";
    json!({ "type": "string", "pattern": pattern, "description": "a tile of the person's own by its name, such as \"todo\", or one another person shares, as \"@owner/name\"" })
}

#[derive(Deserialize)]
pub(super) struct Only {
    pub tile: String,
}

/// A tile that an app names. One of the person's own is that, however it is named.
pub(super) enum Tile {
    Own(TileName),
    Shared(addresses::Tile),
}

impl Tile {
    pub async fn read(call: &Call, named: &str) -> Result<Self, NotDone> {
        if let Ok(name) = named.try_into() {
            return Ok(Self::Own(name));
        }
        let nowhere = || NotDone::new("not_found", format!("there is no tile {named}"));
        let shared = addresses::Tile::read(named, &call.apps.settings.server).ok_or_else(nowhere)?;
        let account = call.account().to_owned();
        let own = call.apps.kit.look_at_all(move |everyone| Ok(everyone.handle(&account)?)).await?;
        let is_own = shared.owner.server.is_none() && own.is_some_and(|own| own == *shared.owner.handle);
        Ok(if is_own { Self::Own(shared.name) } else { Self::Shared(shared) })
    }

    /// Where the board has what it holds.
    fn data(&self) -> String {
        match self {
            Self::Own(name) => format!("/api/data/{name}"),
            Self::Shared(addresses::Tile { owner, name }) => format!("/api/shared/{owner}/{name}/data"),
        }
    }
}

impl fmt::Display for Tile {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Own(name) => name.fmt(f),
            Self::Shared(tile) => tile.fmt(f),
        }
    }
}

/// The tiles that others share with the person.
#[derive(Deserialize)]
struct SharedWithMe {
    widgets: Vec<Theirs>,
}

#[derive(Deserialize)]
struct Theirs {
    #[serde(rename = "ref")]
    tile: String,
    owner: Owner,
    manifest: Value,
    access: String,
}

#[derive(Deserialize, Serialize)]
struct Owner {
    handle: String,
    name: String,
}

/// With whom the person shares each of their own.
#[derive(Deserialize)]
struct Shares {
    widgets: HashMap<String, Share>,
}

#[derive(Deserialize)]
struct Share {
    lists: Vec<String>,
    instance: bool,
    public: bool,
    page: bool,
    edit: Vec<String>,
    #[serde(default)]
    push: bool,
}

impl Theirs {
    async fn all(call: &Call) -> Result<Vec<Self>, NotDone> {
        Ok(call.ask::<SharedWithMe>(Method::GET, "/api/workspace/shared-with-me", None).await?.widgets)
    }

    fn words(&self, language: Language) -> (String, String) {
        words(Manifest::of(&self.manifest, "", &mut Problems::default()).as_ref(), language).unwrap_or_else(|| (self.tile.clone(), String::new()))
    }
}

/// What a tile is called and what it says of itself.
fn words(manifest: Option<&Manifest>, language: Language) -> Option<(String, String)> {
    manifest.map(|manifest| (manifest.title_in(language).to_owned(), shorter(manifest.description_in(language).unwrap_or_default(), LONGEST_DESCRIPTION)))
}

async fn language(call: &Call) -> Result<Language, NotDone> {
    let account = call.account().to_owned();
    Ok(call.apps.kit.look_at_all(move |everyone| Ok(everyone.language(&account)?)).await?)
}

async fn list(call: Call) -> Done {
    let shares = call.ask::<Shares>(Method::GET, "/api/workspace/shares", None).await?.widgets;
    let theirs = Theirs::all(&call).await?;
    let language = language(&call).await?;
    let board = call.apps.boards.board(call.account(), View::Draft).await?;
    let filled = call.apps.kit.look(call.account(), |own| Ok(own.tiles_with_data()?)).await?;
    // What the assistant knows is for the person alone, so an app does not learn that there is a tile for it.
    let mut own: Vec<_> = board.tiles.iter().filter(|(_, tile)| tile.manifest.kind.reach() != Reach::Owner).collect();
    let place = |name: &TileName| None::<usize>.filter(|_| name.is_empty()); // board.layout.tiles().position(|on_board| *on_board.name == **name);
    own.sort_by_key(|(name, _)| place(name).unwrap_or(usize::MAX));
    let own = own.into_iter().map(|(name, tile)| {
        let (title, description) = words(Some(&tile.manifest), language).unwrap_or_default();
        let kind = if tile.manifest.kind == Kind::Widget { "tile".into() } else { json!(tile.manifest.kind) };
        let shared = shares.get(&**name).map(|Share { lists, instance, public, page, edit, push }| {
            json!({ "lists": lists, "everyone_on_server": instance, "public_link": public, "page": page, "others_can_edit": !edit.is_empty(), "written_by_push": push })
        });
        json!({
            "tile": name,
            "title": title,
            "description": description,
            "kind": kind,
            "on_board": place(name).is_some(),
            "has_data": filled.iter().any(|filled| *filled == **name),
            "shared": shared,
        })
    });
    let own: Vec<_> = own.collect();
    let theirs = theirs.iter().map(|tile| {
        let (title, description) = tile.words(language);
        json!({ "tile": tile.tile, "title": title, "description": description, "owner": tile.owner, "access": tile.access })
    });
    let theirs: Vec<_> = theirs.collect();
    Ok(Told::of_board(as_many_as_fit(own.len() + theirs.len(), |kept| {
        let kept_own = kept.min(own.len());
        json!({ "tiles": own[..kept_own], "shared_with_me": theirs[..kept - kept_own], "left_out": own.len() + theirs.len() - kept })
    })))
}

/// What the board says a tile holds.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Held {
    data: Value,
    updated_at: Option<String>,
    by: Option<By>,
}

#[derive(Deserialize, Serialize)]
struct By {
    #[serde(rename(deserialize = "id"))]
    handle: String,
    name: String,
}

#[derive(Deserialize)]
struct Read {
    tile: String,
    pointer: Option<String>,
    offset: Option<usize>,
    limit: Option<usize>,
}

async fn read(call: Call, Read { tile, pointer, offset, limit }: Read) -> Done {
    let tile = Tile::read(&call, &tile).await?;
    let Held { data, updated_at, by } = call.ask(Method::GET, &tile.data(), None).await?;
    let language = language(&call).await?;
    let (words, notes) = match &tile {
        Tile::Own(name) => {
            let board = call.apps.boards.board(call.account(), View::Draft).await?;
            let there = board.tiles.get(name);
            (words(there.map(|tile| &tile.manifest), language), there.and_then(|tile| notes(tile.page()?)))
        }
        Tile::Shared(_) => {
            let address = tile.to_string();
            (Theirs::all(&call).await?.iter().find(|theirs| theirs.tile == address).map(|theirs| theirs.words(language)), None)
        }
    };
    let (title, description) = words.unwrap_or_else(|| (tile.to_string(), String::new()));
    let mut says = json!({ "tile": tile.to_string(), "about": { "title": title, "description": description, "data_notes": notes }, "updated_at": updated_at, "changed_by": by });
    let data = if pointer.is_none() && offset.is_none() && limit.is_none() {
        data
    } else {
        let (pointer, offset) = (pointer.unwrap_or_default(), offset.unwrap_or_default());
        let part = part(&data, &pointer).map_err(|why| NotDone::new("invalid_pointer", why))?;
        let page = page(part, offset, limit.unwrap_or(usize::MAX));
        says["part"] = json!({ "pointer": pointer, "offset": offset, "returned": page.returned, "total": page.total });
        page.value
    };
    Ok(Told::of_board(with_data(says, data)))
}

/// `says` with the data, or with what there is to know of it when it is too much.
fn with_data(mut says: Value, data: Value) -> Value {
    if length(&says) + length(&data) + "\"data\":,".len() <= MOST {
        says["data"] = data;
    } else {
        says["too_large"] = json!({
            "chars": length(&data),
            "outline": outline(&data),
            "how": format!("read a part: pass pointer (RFC 6901, such as /items or /items/0), and offset and limit (at most {MOST_OF_PART}) for a list, an object's keys or a text"),
        });
    }
    says
}

#[derive(Deserialize)]
struct Write {
    tile: String,
    data: Value,
    base: Option<String>,
}

async fn write(call: Call, Write { tile, data, base }: Write) -> Done {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Kept {
        updated_at: Option<String>,
    }
    let tile = Tile::read(&call, &tile).await?;
    let base: String = byte_serialize(base.unwrap_or_default().as_bytes()).collect();
    match call.ask(Method::PUT, &format!("{}?base={base}", tile.data()), Some(&data)).await {
        Ok(Kept { updated_at }) => Ok(Told::done(json!({ "tile": tile.to_string(), "updated_at": updated_at }))),
        Err(NotDone::Refused { code, answer: Value::Object(mut answer), .. }) if code == "changed" => {
            let mut there = |what: &str| answer.remove(what).unwrap_or_default();
            let current = with_data(json!({ "updated_at": there("updatedAt") }), there("data"));
            Ok(Told { says: json!({ "error": "changed", "current": current }), is_of_board: true, has_failed: true })
        }
        Err(why) => Err(why),
    }
}
