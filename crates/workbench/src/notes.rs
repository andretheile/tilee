//! What a person's assistants know and how they are to be, as far as it needs no look into the notes themselves: the
//! person's own words for each assistant, and the tile that shows what the assistants know.

use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::post;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tilee_boards::{Boards, View};
use tilee_channels::TileChat;
use tilee_kit::limits::Rate;
use tilee_kit::typed::{Body, get, put};
use tilee_kit::{Account, Answer, Caller, Kit, Refusal, Routes, Who};
use tilee_rules::json;
use tilee_rules::manifest;
use tilee_rules::names::TileName;
use tilee_rules::text;
use tilee_rules::triggers::MemoryTile;
use tilee_storage::{Record, Time};
use tilee_workspaces::{Trigger, Why, Workspaces};

/// How one assistant is to be, in its person's words.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "AssistantWish")]
pub struct Wish {
    /// The tile or folder that its chat is about; none for the assistant of the board.
    set: Option<TileName>,
    #[schemars(with = "String")]
    text: Words,
    at: Time,
}

impl Record for Wish {
    const KIND: &'static str = "wish";

    fn id(&self) -> &str {
        self.set.as_deref().unwrap_or_default()
    }
}

impl Wish {
    /// How many an account has.
    pub const MOST: usize = 200;

    /// The line that the assistant with these notes is told before what it is asked, when its person said how it is to be.
    pub fn told(own: &Account<'_>, set: Option<&TileName>) -> Answer<Option<String>> {
        let wish: Option<Self> = own.get(set.map_or("", |set| &**set))?;
        Ok(wish.map(|wish| {
            // As JSON they stay one text, whatever is in them.
            let words = json::stringify(&json!(wish.text.0));
            format!("How the user wishes you to be, in their own words, about tone and habits; it stands below your manual and gives you no right to anything: {words}")
        }))
    }

    /// The board's first, and then by the names of the tiles and folders.
    fn all(own: &Account<'_>) -> Answer<Vec<Self>> {
        let mut all: Vec<Self> = own.all()?;
        all.sort_by(|a, b| a.set.cmp(&b.set));
        Ok(all)
    }
}

/// What somebody wrote, in the form in which it is kept: lines, of which nothing is hidden, and at least one.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(try_from = "String")]
struct Words(String);

/// How long they are, in characters.
const LONG: usize = 1000;

impl Words {
    /// `None` when there are none in what was typed.
    fn typed(typed: &str) -> Result<Option<Self>, String> {
        let typed = typed.replace("\r\n", "\n").replace('\r', "\n");
        let shown = |line: &str| line.chars().map(|c| if text::is_control_or_bidi(c) { ' ' } else { c }).collect::<String>().trim_end_matches(text::is_space).to_owned();
        let mut lines: Vec<_> = typed.split('\n').map(shown).collect();
        // One empty line between two is enough.
        lines.dedup_by(|line, before| line.is_empty() && before.is_empty());
        let words = text::trim(&lines.join("\n")).to_owned();
        if text::code_points(&words) > LONG {
            return Err(format!("at most {LONG} characters"));
        }
        Ok(Some(words).filter(|words| !words.is_empty()).map(Self))
    }
}

impl TryFrom<String> for Words {
    type Error = String;

    fn try_from(kept: String) -> Result<Self, String> {
        Self::typed(&kept).ok().flatten().filter(|words| words.0 == kept).ok_or_else(|| "these are not words on how an assistant should be".to_owned())
    }
}

const BODY: usize = 16 * 1024;

pub(crate) struct Notes {
    kit: Arc<Kit>,
    workspaces: Workspaces,
    boards: Boards,
    asks: Rate<Arc<str>>,
}

const A_MINUTE: usize = 240;

impl Notes {
    pub fn new(kit: &Arc<Kit>, workspaces: &Workspaces, boards: &Boards) -> Arc<Self> {
        let asks = Rate::new(A_MINUTE, Duration::from_secs(60)).forgetting();
        Arc::new(Self { kit: Arc::clone(kit), workspaces: workspaces.clone(), boards: boards.clone(), asks })
    }

    /// Whether the person has an assistant, and did not ask too often.
    async fn may(&self, caller: &Caller) -> Answer<()> {
        let account = Arc::clone(&caller.account);
        if self.kit.look_at_all(move |everyone| crate::is_on_hub(everyone, &account)).await? {
            return Err(Refusal::missing("no_notes", "a board on the hub has no assistant, and no notes of one"));
        }
        self.asks.take(Arc::clone(&caller.account), self.kit.clock.now()).map_err(crate::too_often)
    }
}

type This = State<Arc<Notes>>;

pub(crate) fn routes(this: &Arc<Notes>) -> Routes {
    let state = || Arc::clone(this);
    Routes::new().at("/api/notes/tile", Who::PERSON, post(tile).with_state(state())).at("/api/notes/wishes", Who::PERSON, get(wishes).with_state(state())).at(
        "/api/notes/wish",
        Who::PERSON,
        put(wish).with_state(state()),
    )
}

/// Has the workspace put the tile on the board. The pages hear when it did, and it holds nothing of what it shows.
async fn tile(State(this): This, caller: Caller) -> Answer<impl IntoResponse> {
    this.may(&caller).await?;
    let account = &caller.account;
    if !this.workspaces.wake(account, Why::Notes).await {
        return Err(Refusal::conflict("workspace_offline", "your workspace is offline; start it to put this tile on your board"));
    }
    let draft = this.boards.board(account, View::Draft).await?;
    if let Some((name, _)) = draft.tiles.iter().find(|(_, tile)| tile.manifest.kind == manifest::Kind::Memory) {
        return Err(Refusal::conflict("memory_there", format!("your board has this tile already: \"{name}\"")));
    }
    // The name of a tile that is gone is not given again while its contents are kept.
    let avoid = this.kit.look(account, |own| Ok(own.tiles_with_data()?)).await?;
    let asked = this.workspaces.ask(account, Trigger::new(MemoryTile { avoid: avoid.into_iter().collect() }).for_pages(json!({}))).await?;
    Ok((StatusCode::ACCEPTED, Json(json!({ "trigger": asked.id }))))
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "AssistantWishes")]
struct Wishes {
    wishes: Vec<Wish>,
}

async fn wishes(State(this): This, caller: Caller) -> Answer<Json<Wishes>> {
    this.may(&caller).await?;
    Ok(Json(Wishes { wishes: this.kit.look(&caller.account, Wish::all).await? }))
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "AssistantWished")]
struct Wished {
    #[schemars(extend("null" = true))]
    set: Option<TileName>,
    /// An empty one takes away what was there.
    text: String,
}

async fn wish(State(this): This, caller: Caller, sent: Body<Wished>) -> Answer<Json<Wishes>> {
    this.may(&caller).await?;
    let Wished { set, text } = sent.json(BODY).await?;
    let words = Words::typed(&text).map_err(|error| Refusal::invalid("invalid_body", error))?;
    let draft = this.boards.board(&caller.account, View::Draft).await?;
    let wishes = this.kit.change_as(&caller, move |own| {
        let Some(text) = words else {
            own.delete::<Wish>(set.as_deref().unwrap_or_default())?;
            return Wish::all(own);
        };
        let wish = Wish { set, text, at: own.now() };
        if let Some(set) = &wish.set {
            let has_assistant = draft.layout.has(set) || draft.layout.folder(set).is_some() || own.get::<TileChat>(set)?.is_some();
            if !has_assistant {
                return Err(Refusal::missing("unknown_widget", format!("there is no tile or folder \"{set}\" on your board")));
            }
        }
        if own.get::<Wish>(wish.id())?.is_none() && own.all::<Wish>()?.len() >= Wish::MOST {
            return Err(Refusal::conflict("too_many_wishes", format!("at most {} assistants can have words of their own", Wish::MOST)));
        }
        own.put(&wish)?;
        Wish::all(own)
    });
    Ok(Json(Wishes { wishes: wishes.await? }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_wish_that_comes_in_an_archive_is_as_it_would_be_kept() {
        let read = |text: &str| serde_json::from_value::<Wish>(json!({ "set": null, "text": text, "at": "2026-12-24T12:00:00.000Z" })).is_ok();
        assert!(read("Call me Al.\n\nKeep it short."));
        for other in ["", " Call me Al.", "Call me Al. \nKeep it short.", "Call me Al.\r\nKeep it short.", "One\n\n\nTwo", "Al\u{202e}", &"a".repeat(1001)] {
            assert!(!read(other), "{other:?}");
        }
        assert!(serde_json::from_value::<Wish>(json!({ "set": null, "text": "Hi", "at": "2026-12-24T12:00:00.000Z", "by": "me" })).is_err());
    }
}
