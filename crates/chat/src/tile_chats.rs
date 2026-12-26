//! Chats about one tile, or about a folder and its tiles, each beside the one with the board's assistant.

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Json;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_boards::{Board, View};
use tilee_channels::TileChat;
use tilee_kit::live::Event;
use tilee_kit::typed::{Body, Done, delete, get};
use tilee_kit::{Account, Answer, Caller, Own, Refusal, Routes, Who};
use tilee_rules::Language;
use tilee_rules::names::TileName;
use tilee_rules::say;
use tilee_rules::text::{code_points, trim};

use crate::conversation::Conversation;
use crate::ending::End;
use crate::run::{ErrorKind, RunError, Underway};
use crate::{Chat, store};

/// How many an account may have.
pub(crate) const MOST: usize = 32;
/// How long a title may be.
const TITLE: usize = 60;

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

    fn shown(&self, one: TileChat) -> Shown {
        let telegram_link = self.channels.address_of_topic(&one);
        Shown { conversation: Conversation::Tile(one.tile.clone()), telegram_link, title: one.title, widget: one.tile }
    }

    /// What was to be said on the phone in one that is removed goes nowhere.
    fn loses_topic(&self, account: String, one: TileChat) {
        let (channels, log) = (self.channels.clone(), self.kit.log.clone());
        let removed = self.kit.change_all(move |everyone| Ok(channels.tile_chat_removed(everyone, &account, &one)?));
        self.kit.work.begin(async move {
            if let Err(error) = removed.await {
                log.warn("topic-not-removed", &[("error", &error)]);
            }
        });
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
        for file in store::end_conversation(own, conversation)? {
            self.files.delete(own, &file)?;
        }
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

/// One as a page gets it.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "TileChat")]
struct Shown {
    conversation: Conversation,
    /// Where its topic opens in the person's chat in Telegram; null where there is none.
    telegram_link: Option<String>,
    title: String,
    /// The tile, or the folder.
    widget: TileName,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "TileChats")]
struct All {
    tile_chats: Vec<Shown>,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "TileChatOpened")]
struct Opened {
    tile_chat: Shown,
}

async fn list(State(chat): State<Chat>, caller: Caller) -> Answer<Json<All>> {
    let open = chat.kit.look(&caller.account, |own| Ok(own.all::<TileChat>()?)).await?;
    Ok(Json(All { tile_chats: open.into_iter().map(|one| chat.shown(one)).collect() }))
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "TileChatWanted")]
struct Asked {
    #[serde(rename = "widget")]
    tile: TileName,
    /// As the page shows it.
    title: Option<Title>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(try_from = "String")]
#[schemars(inline)]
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
async fn open(State(chat): State<Chat>, caller: Caller, sent: Body<Asked>) -> Answer<(StatusCode, Json<Opened>)> {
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
    let opens = chat.clone();
    let change = chat.kit.change_as(&caller, move |own| {
        if let Some(found) = own.get::<TileChat>(&tile)? {
            return Ok((StatusCode::OK, found));
        }
        if own.all::<TileChat>()?.len() >= MOST {
            return Err(Refusal::conflict("too_many_tile_chats", format!("at most {MOST} tile chats per account; remove one first")));
        }
        let new = TileChat::new(tile, &title, own.now());
        own.put(&new)?;
        opens.tell(own, Event::changed("tile-chats"));
        Ok((StatusCode::CREATED, new))
    });
    let (status, opened) = change.await?;
    Ok((status, Json(Opened { tile_chat: chat.shown(opened) })))
}

/// Removes one with everything that was said in it. One that is opened later for the tile begins anew.
async fn remove(State(chat): State<Chat>, caller: Caller, Path(tile): Path<String>) -> Answer<Json<Done>> {
    chat.take_up().await?;
    let tile = TileName::try_from(tile).map_err(|_| unknown())?;
    let kit = chat.kit.clone();
    let change = kit.change_as(&caller, move |own| {
        let one = own.get::<TileChat>(&tile)?.ok_or_else(unknown)?;
        own.delete::<TileChat>(&tile)?;
        chat.clear(own, &Conversation::Tile(tile))?;
        chat.tell(own, Event::changed("tile-chats"));
        let account = own.id().to_owned();
        own.after(move || chat.loses_topic(account, one));
        Ok(Json(Done::IT_IS))
    });
    change.await
}
