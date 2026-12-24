//! What a person's assistants know and how they are to be, as far as it needs no look into the notes themselves: the
//! person's own words for each assistant, and the tile that shows what the assistants know.

use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::{get, post, put};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tilee_boards::{Boards, View};
use tilee_channels::TileChat;
use tilee_kit::limits::Rate;
use tilee_kit::{Account, Answer, Caller, Kit, Refusal, Routes, Sent, Who};
use tilee_rules::manifest;
use tilee_rules::names::TileName;
use tilee_rules::text;
use tilee_storage::{Record, Time};
use tilee_workspaces::{Trigger, Why, Workspaces};

/// How one assistant is to be, in its person's words. It is told them before what it is asked.
#[derive(Clone, Serialize, Deserialize)]
struct Wish {
    /// The tile or folder that its chat is about; `None` for the assistant of the board.
    set: Option<TileName>,
    text: String,
    at: Time,
}

/// How long one is, in characters, and how many an account has.
const LONG: usize = 1000;
const MOST: usize = 200;
const BODY: usize = 16 * 1024;

impl Record for Wish {
    const KIND: &'static str = "wish";

    fn id(&self) -> &str {
        self.set.as_deref().unwrap_or_default()
    }
}

impl Wish {
    /// The board's first, and then by the names of the tiles and folders.
    fn all(own: &Account<'_>) -> Answer<Vec<Self>> {
        let mut all: Vec<Self> = own.all()?;
        all.sort_by(|a, b| a.set.cmp(&b.set));
        Ok(all)
    }
}

/// The lines of a wish, without what does not show.
fn lines(typed: &str) -> String {
    let typed = typed.replace("\r\n", "\n").replace('\r', "\n");
    let shown = |line: &str| line.chars().map(|c| if text::is_control_or_bidi(c) { ' ' } else { c }).collect::<String>().trim_end_matches(text::is_space).to_owned();
    let mut kept: Vec<_> = typed.split('\n').map(shown).collect();
    // One empty line between two is enough.
    kept.dedup_by(|line, before| line.is_empty() && before.is_empty());
    text::trim(&kept.join("\n")).to_owned()
}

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
    let asked = this.workspaces.ask(account, Trigger::new("memory-tile").with("avoid", avoid)).await?;
    Ok((StatusCode::ACCEPTED, Json(json!({ "trigger": asked.id }))))
}

#[derive(Serialize)]
struct Wishes {
    wishes: Vec<Wish>,
}

async fn wishes(State(this): This, caller: Caller) -> Answer<Json<Wishes>> {
    this.may(&caller).await?;
    Ok(Json(Wishes { wishes: this.kit.look(&caller.account, Wish::all).await? }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Wished {
    set: Option<TileName>,
    /// An empty one takes away what was there.
    text: String,
}

async fn wish(State(this): This, caller: Caller, sent: Sent) -> Answer<Json<Wishes>> {
    this.may(&caller).await?;
    let Wished { set, text } = sent.json(BODY).await?;
    let text = lines(&text);
    if text::code_points(&text) > LONG {
        return Err(Refusal::invalid("invalid_body", format!("at most {LONG} characters")));
    }
    let draft = this.boards.board(&caller.account, View::Draft).await?;
    let wishes = this.kit.change_as(&caller, move |own| {
        let wish = Wish { set, text, at: own.now() };
        if wish.text.is_empty() {
            own.delete::<Wish>(wish.id())?;
            return Wish::all(own);
        }
        if let Some(set) = &wish.set {
            let has_assistant = draft.layout.has(set) || draft.layout.folder(set).is_some() || own.get::<TileChat>(set)?.is_some();
            if !has_assistant {
                return Err(Refusal::missing("unknown_widget", format!("there is no tile or folder \"{set}\" on your board")));
            }
        }
        if own.get::<Wish>(wish.id())?.is_none() && own.all::<Wish>()?.len() >= MOST {
            return Err(Refusal::conflict("too_many_wishes", format!("at most {MOST} assistants can have words of their own")));
        }
        own.put(&wish)?;
        Wish::all(own)
    });
    Ok(Json(Wishes { wishes: wishes.await? }))
}
