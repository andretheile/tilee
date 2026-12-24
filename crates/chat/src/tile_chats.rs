//! Chats about one tile, or about a folder and its tiles, each beside the one with the board's assistant.

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Json;
use axum::routing::{delete, get};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_boards::{Board, View};
use tilee_kit::live::Event;
use tilee_kit::{Account, Answer, Caller, Own, Record, Refusal, Routes, Sent, Time, Who, secrets};
use tilee_rules::Language;
use tilee_rules::names::TileName;
use tilee_rules::say;
use tilee_rules::text::{code_points, first, is_control_or_invisible, is_space, spaced, trim};

use crate::Chat;
use crate::conversation::Conversation;
use crate::ending::End;
use crate::run::{ErrorKind, RunError, Underway};

/// How many an account may have.
const MOST: usize = 32;
/// How long a title may be.
const TITLE: usize = 60;

/// A chat that somebody opened. It stays when its tile leaves the board, which may come back.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TileChat {
    /// The tile's name, or the folder's.
    #[serde(rename = "widget")]
    pub tile: TileName,
    /// Another one each time that it is opened, so that what was begun for one is never taken for the next.
    id: String,
    pub title: String,
    created_at: Time,
    /// Its topic in the person's chat with the bot, once there is one.
    pub thread_id: Option<i64>,
    /// While there is none: from when on one is made, or `None` as the person has no chat with the bot.
    topic_from: Option<Time>,
    /// The agent session that was told which tile it is about.
    pub introduced_session: Option<String>,
}

impl Record for TileChat {
    const KIND: &'static str = "tile-chat";

    fn id(&self) -> &str {
        &self.tile
    }

    fn due(&self) -> Option<Time> {
        if self.thread_id.is_none() { self.topic_from } else { None }
    }
}

impl TileChat {
    fn new(tile: TileName, title: &str, now: Time) -> Self {
        let title = spaced(title, |c| is_control_or_invisible(c) || is_space(c));
        let title = trim(first(trim(&title), TITLE)).to_owned();
        let title = if title.is_empty() { tile.to_string() } else { title };
        Self { tile, id: format!("tc_{}", secrets::random::<9>()), title, created_at: now, thread_id: None, topic_from: Some(now), introduced_session: None }
    }

    /// As a page gets it.
    fn shown(&self) -> Value {
        json!({ "conversation": Conversation::Tile(self.tile.clone()), "widget": self.tile, "title": self.title, "telegramLink": null })
    }
}

/// Where the assistant says something of a tile: in the chat about its folder or itself, if there is one.
pub(crate) fn about(own: &Account<'_>, board: &Board, tile: &TileName) -> Answer<Conversation> {
    for name in board.layout.folder_of(tile).map(|folder| &folder.key).into_iter().chain([tile]) {
        if own.get::<TileChat>(name)?.is_some() {
            return Ok(Conversation::Tile(name.clone()));
        }
    }
    Ok(Conversation::Assistant)
}

fn unknown() -> Refusal {
    Refusal::missing("unknown_tile_chat", "there is no tile chat of yours for this tile; open one first")
}

impl Chat {
    /// Refuses the chat about a tile that has none.
    pub(crate) fn is_there(&self, own: &Account<'_>, conversation: &Conversation) -> Answer<()> {
        match conversation {
            Conversation::Tile(tile) if own.get::<TileChat>(tile)?.is_none() => Err(unknown()),
            _ => Ok(()),
        }
    }

    /// Ends what waits and goes in a conversation, and leaves nothing of it.
    pub(crate) fn clear(&self, own: &Own<'_>, conversation: &Conversation) -> Answer<()> {
        for kept in Underway::of(own)?.all_in(conversation) {
            let is_there = self.going.was_sent(&kept.run.id);
            if is_there {
                let (workspaces, account, stop) = (self.workspaces.clone(), own.id().to_owned(), crate::turns::stop(&kept.run.id));
                own.after(move || _ = workspaces.tell(&account, stop));
            }
            let why = if is_there { say!("chat.stopped") } else { say!("chat.cancelled_before") };
            self.end(own, kept, Some(RunError::new(ErrorKind::Cancelled, why)), End::default())?;
        }
        own.end_conversation(&conversation.to_string())?;
        Ok(())
    }
}

pub(crate) fn routes(chat: &Chat) -> Routes {
    Routes::new().at("/api/chat/tiles", Who::PERSON, get(list).post(open).with_state(chat.clone())).at(
        "/api/chat/tiles/{tile}",
        Who::PERSON,
        delete(remove).with_state(chat.clone()),
    )
}

async fn list(State(chat): State<Chat>, caller: Caller) -> Answer<Json<Value>> {
    let chats = chat.kit.look(&caller.account, |own| Ok(own.all::<TileChat>()?.iter().map(TileChat::shown).collect::<Vec<_>>()));
    Ok(Json(json!({ "tileChats": chats.await? })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Asked {
    #[serde(rename = "widget")]
    tile: TileName,
    /// As the page shows it.
    title: Option<Title>,
}

#[derive(Deserialize)]
#[serde(try_from = "String")]
struct Title(String);

impl TryFrom<String> for Title {
    type Error = String;

    fn try_from(title: String) -> Result<Self, String> {
        match trim(&title) {
            "" => Err("title must not be empty".to_owned()),
            title if code_points(title) > TITLE => Err(format!("title may have at most {TITLE} characters")),
            title => Ok(Self(title.to_owned())),
        }
    }
}

/// Opens the chat about a tile or a folder of the board, or finds it open. A tile in a folder has the folder's.
async fn open(State(chat): State<Chat>, caller: Caller, sent: Sent) -> Answer<(StatusCode, Json<Value>)> {
    let Asked { tile, title } = sent.json(4 * 1024).await?;
    let board = chat.boards.board(&caller.account, View::Draft).await?;
    let layout = &board.layout;
    let folder = layout.folder(&tile).or_else(|| layout.folder_of(&tile));
    if folder.is_none() && !board.tiles.contains_key(&tile) {
        return Err(Refusal::missing("unknown_widget", format!("there is no tile or folder \"{tile}\" on your board")));
    }
    let title = title.filter(|_| folder.is_none_or(|folder| folder.key == tile));
    let title = match title {
        Some(Title(title)) => title,
        None => {
            let account = caller.account.clone();
            let language = chat.kit.look_at_all(move |everyone| Ok(everyone.choices(&account)?.and_then(|choices| choices.language))).await?;
            let language = language.and_then(|language| language.parse().ok()).unwrap_or(Language::En);
            let title_of = |tile: &str| board.tiles.get(tile).map(|tile| tile.manifest.title_in(language));
            match folder {
                Some(folder) => folder.title(|cover| title_of(cover)).to_owned(),
                None => title_of(&tile).unwrap_or(&tile).to_owned(),
            }
        }
    };
    let tile = folder.map_or(tile, |folder| folder.key.clone());
    let kit = chat.kit.clone();
    let change = kit.change_as(&caller, move |own| {
        if let Some(found) = own.get::<TileChat>(&tile)? {
            return Ok((StatusCode::OK, found));
        }
        if own.all::<TileChat>()?.len() >= MOST {
            return Err(Refusal::conflict("too_many_tile_chats", format!("at most {MOST} tile chats per account; remove one first")));
        }
        let new = TileChat::new(tile, &title, own.now());
        own.put(&new)?;
        chat.tell(own, Event::changed("tile-chats"));
        Ok((StatusCode::CREATED, new))
    });
    let (status, opened) = change.await?;
    Ok((status, Json(json!({ "tileChat": opened.shown() }))))
}

/// Removes one with everything that was said in it. One that is opened later for the tile begins anew.
async fn remove(State(chat): State<Chat>, caller: Caller, Path(tile): Path<String>) -> Answer<Json<Value>> {
    chat.take_up().await?;
    let tile = TileName::try_from(tile).map_err(|_| unknown())?;
    let kit = chat.kit.clone();
    let change = kit.change_as(&caller, move |own| {
        if !own.delete::<TileChat>(&tile)? {
            return Err(unknown());
        }
        chat.clear(own, &Conversation::Tile(tile))?;
        chat.tell(own, Event::changed("tile-chats"));
        Ok(Json(json!({ "ok": true })))
    });
    change.await
}
