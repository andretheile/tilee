//! Files that a workspace gives to its person: what an assistant names in the chat, to be looked at or saved, and the
//! pictures of tiles, which their pages show by a key.
//!
//! A workspace may be a stranger's, so nothing is believed that it says of a file. What could be refused is refused before
//! any of it is read, a picture is what this server drew anew of it, and everything else is something to be saved. An
//! account has only so much here, together with all else that its workspace keeps on this server.

mod arriving;
mod kept;
mod lane;
mod name;
mod picture;
mod served;

use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse as _, Response};
use axum::routing::{get, post};
use futures_util::future::BoxFuture;
use schemars::JsonSchema;
use serde::Serialize;
use serde_json::json;
use tilee_boards::{Boards, Part, Shown, Stored, TileId, To, View};
use tilee_channels::{Channels, FileRef, KnownFile};
use tilee_chat::{Chat, FileShown, HasFiles};
use tilee_kit::clients::Client;
use tilee_kit::limits::Rate;
use tilee_kit::live::{Event, Live, Topic};
use tilee_kit::numbers::Count;
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::typed::{self, Done};
use tilee_kit::{Answer, Caller, Everyone, Kit, Refusal, Routes, Sent, Time, Who, secrets};
use tilee_rules::names::{PictureKey, TileName};
use tilee_rules::passed_files::GIVEN_MAX_BYTES;

use crate::ShownAnew;
use crate::sight::Sight;
use arriving::Arriving;
use kept::{File, For, Kept, New, megabytes};
use lane::Lane;
use picture::{Kind, NoPicture, Original};
use served::Sealed;

pub use kept::archive;

/// The program that draws pictures anew, beside this one.
const DRAWS: &str = "tilee-picture";
const MINUTE: Duration = Duration::from_secs(60);
/// So many files a client asks for in a minute, which are the pictures of a large board many times over.
const SERVED: usize = 1200;
/// So many are refused to one.
const REFUSED: usize = 600;
const CLEARS: Duration = Duration::from_secs(10 * 60);

pub(crate) struct Given {
    kit: Arc<Kit>,
    boards: Boards,
    sight: Sight,
    kept: Arc<Kept>,
    arriving: Arriving,
    lane: Lane,
    /// The most bytes that a file has, and those that an account gives in a day.
    largest: u64,
    of_a_day: u64,
    served: Rate<Client>,
    refused: Rate<Client>,
    answers: Answers,
}

/// How often something was answered at the tiles' address.
struct Answers {
    served: Count,
    not_valid: Count,
    not_found: Count,
    too_many: Count,
}

impl HasFiles for Given {
    fn named(&self, everyone: &Everyone<'_>, account: &str, text: &str) -> Answer<Vec<FileShown>> {
        let mut shown = Vec::new();
        for file in FileRef::all_in(text) {
            let found = File::find(everyone, account, file.id())?.filter(|file| file.tile.is_none());
            shown.extend(found.map(|File { id, name, bytes, is_picture, mime, is_over, .. }| FileShown { id, name, size: bytes, is_picture, kind: mime, is_over }));
        }
        Ok(shown)
    }

    fn address(&self, account: &Arc<str>, id: &str, session: &Arc<str>) -> String {
        self.address_of(&Sealed::OfChat { account: Arc::clone(account), id: id.to_owned(), session: Arc::clone(session) })
    }
}

/// Adds the pictures of an account's tiles to their revisions.
struct Revisions(Arc<Kept>);

impl Given {
    pub fn new(kit: &Arc<Kit>, env: &Env, channels: &Channels, boards: &Boards, chat: &Chat, sight: &Sight) -> Result<Arc<Self>, Wrong> {
        let (room, of_a_day) = (env.megabytes("GIVEN_FILES_ARRIVING_MB", 64)?, env.megabytes("GIVEN_FILES_MB_PER_DAY", 1024)?);
        let largest = kit.tuning.most("given-file-bytes", GIVEN_MAX_BYTES);
        let arriving = Arriving::new(kit, room, largest).map_err(|error| Wrong(format!("DATA_DIR has no room for files that are given: {error}")))?;
        let program = std::env::current_exe().map_err(|error| Wrong(format!("the hub does not find itself: {error}")))?.with_file_name(DRAWS);
        let answered =
            |answer| kit.numbers.of("answer", answer).count("tilee_given_file_answers_total", "Requests for given files on the widget origin, by how they were answered.");
        let [served, not_valid, not_found, too_many] = ["served", "not_valid", "not_found", "too_many"].map(answered);
        let of_a_client = |most| Rate::new(most, MINUTE).forgetting();
        let kept = Arc::new(Kept::new(kit));
        boards.adds(Revisions(Arc::clone(&kept)));
        let counted = Arc::clone(&kept);
        boards.space().counts(move |account| {
            let kept = Arc::clone(&counted);
            Box::pin(async move { kept.bytes(account).await })
        });
        let reads = Arc::clone(&kept);
        channels.files(
            |everyone, account, file| Ok(File::find(everyone, account, file.id())?.map(|file| KnownFile { may_go: file.is_in_chat(), name: file.name })),
            move |account, file| {
                let kept = Arc::clone(&reads);
                async move { kept.read(&account, file.id()).await }
            },
        );
        // The kit has what listens, so that must not have the kit.
        let of_tiles = Arc::downgrade(&kept);
        let live = kit.live.clone();
        kit.on(move |stored: &Stored| {
            let Some(kept) = of_tiles.upgrade() else { return };
            let (live, account, now, other) = (live.clone(), Arc::clone(&stored.account), Arc::clone(&stored.now), Arc::clone(&stored.other));
            kept.follow(&stored.account, move |tile| now.has(tile) || other.has(tile), move || tell(&live, &account));
        });
        let (starts, log) = (Arc::clone(&kept), kit.log.clone());
        kit.work.begin(async move {
            if let Err(error) = starts.remove_unknown().await {
                log.warn("given.unknown-left", &[("error", &error)]);
            }
        });
        let clears = Arc::clone(&kept);
        kit.work.every("given-files", CLEARS, move || {
            let kept = Arc::clone(&clears);
            async move { kept.clear_away().await }
        });
        let given = Arc::new(Self {
            kit: Arc::clone(kit),
            boards: boards.clone(),
            sight: sight.clone(),
            kept,
            arriving,
            lane: Lane::new(kit, program),
            largest,
            of_a_day,
            served: of_a_client(SERVED),
            refused: of_a_client(REFUSED),
            answers: Answers { served, not_valid, not_found, too_many },
        });
        chat.shows_files(Arc::clone(&given) as Arc<dyn HasFiles>);
        Ok(given)
    }

    /// Where a workspace gives them, and where it and its person see and remove them.
    pub fn routes(self: &Arc<Self>) -> Routes {
        let here = || Arc::clone(self);
        Routes::new()
            .at("/api/workspace/files", Who::WORKSPACE, post(give).get(all).with_state(here()))
            .at("/api/workspace/files/{id}", Who::WORKSPACE, get(picture).delete(remove).with_state(here()))
            .at("/api/files", Who::PERSON, typed::get(all).with_state(here()))
            .at("/api/files/{id}", Who::PERSON, typed::delete(remove).with_state(here()))
    }

    /// What the revisions of tiles are, with their pictures ([`Kept::revisions`]).
    pub async fn revisions(&self, tiles: Vec<(TileId, String)>) -> Answer<Vec<String>> {
        self.kept.revisions(tiles).await
    }

    /// Whether a workspace may give a file of so many `bytes`, as far as that is known.
    async fn may(&self, account: &Arc<str>, is_for: &For, bytes: u64) -> Answer<()> {
        let (space, replaced) = (self.boards.space(), self.kept.replaces(account, is_for).await?);
        let Err(refusal) = space.fits(account, replaced, bytes).await else { return Ok(()) };
        if refusal.code() != "workspace_uploads_full" {
            return Err(refusal);
        }
        let used = space.kept(account).await?.saturating_sub(replaced);
        let [most, used, needed] = [space.most(), used, bytes].map(megabytes);
        let says = format!(
            "what this workspace keeps on the hub (its snapshots, sites and history, and the files and pictures it gave) may take {most} ({used} used, {needed} more needed); make room with \
             `bin/board file list` and `bin/board file remove <file:id>`, by replacing a widget picture under its key, by making a site or the board smaller, or ask the person to delete some \
             in Settings, Database, \"Files given to you\"; a file of the chat also goes by itself after 30 days, and so does a picture of a removed widget"
        );
        Err(Refusal::new(refusal.status(), "workspace_uploads_full", says))
    }

    /// Whether the tile has a folder in one of the two views.
    async fn has(&self, account: &Arc<str>, tile: &TileName) -> Answer<bool> {
        for view in View::BOTH {
            if self.boards.board(account, view).await?.has(tile) {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Has everybody who sees it learn of a file that is new or gone.
    fn told(self: &Arc<Self>, account: &Arc<str>, tile: Option<TileName>) -> impl FnOnce() + Send + 'static {
        let (given, account) = (Arc::clone(self), Arc::clone(account));
        move || {
            tell(&given.kit.live, &account);
            let Some(tile) = tile else { return };
            let work = given.kit.work.clone();
            work.begin(async move {
                if let Err(error) = given.shows_anew(&TileId { owner: account, name: tile }).await {
                    given.kit.log.warn("given.not-told", &[("error", &error)]);
                }
            });
        }
    }

    /// A page takes a tile's frame anew when its revision is another one.
    async fn shows_anew(&self, tile: &TileId) -> Answer<()> {
        for view in View::BOTH {
            let board = self.boards.board(&tile.owner, view).await?;
            let Some(about) = board.tiles.get(&tile.name) else { continue };
            for revision in self.revisions(vec![(tile.clone(), about.revision.clone())]).await? {
                let event = Event::new("widget", &json!({ "name": tile.name, "revision": revision, "view": view }));
                self.kit.live.tell(&Topic::Account(Arc::clone(&tile.owner)), &event);
            }
        }
        self.kit.tell(&ShownAnew(tile.clone()));
        Ok(())
    }
}

/// What it says of a tile, which has a revision already.
#[derive(Serialize)]
struct Anew {
    revision: String,
}

impl Part for Revisions {
    fn adds<'a>(&'a self, shown: &'a mut Shown) -> BoxFuture<'a, Answer<()>> {
        Box::pin(async {
            if !matches!(shown.to, To::Page { .. }) {
                return Ok(());
            }
            let owner = &shown.caller.account;
            // Another part may have made one of its own already.
            let said = |name: &TileName| Some(shown.tiles.get(&**name)?.get("revision")?.as_str()?.to_owned());
            let own: Vec<_> = shown.board.tiles.keys().filter_map(|name| Some((TileId { owner: Arc::clone(owner), name: name.clone() }, said(name)?))).collect();
            let names: Vec<_> = own.iter().map(|(tile, _)| tile.name.clone()).collect();
            for (name, revision) in names.iter().zip(self.0.revisions(own).await?) {
                if let Some(fields) = shown.tiles.get_mut(&**name) {
                    fields.add(Anew { revision });
                }
            }
            Ok(())
        })
    }
}

/// Has the pages of an account look for its files again.
fn tell(live: &Live, account: &Arc<str>) {
    live.tell(&Topic::Account(Arc::clone(account)), &Event::changed("given-files"));
}

async fn give(State(given): State<Arc<Given>>, caller: Caller, headers: HeaderMap, sent: Sent) -> Answer<Response> {
    let account = &caller.account;
    let (is_for, name) = said(&headers)?;
    let declared = sent.declared().ok_or_else(|| Refusal::new(StatusCode::LENGTH_REQUIRED, "length_required", "a given file declares its length (Content-Length)"))?;
    if declared > given.largest {
        let says = format!("the file is {}; a given file has at most {}", megabytes(declared), megabytes(given.largest));
        return Err(Refusal::new(StatusCode::PAYLOAD_TOO_LARGE, "file_too_large", says));
    }
    let tile = if let For::Tile(tile, _) = &is_for { Some(tile) } else { None };
    if let Some(tile) = tile
        && !given.has(account, tile).await?
    {
        return Err(Refusal::missing("unknown_widget", format!("there is no widget \"{tile}\" in the workspace")));
    }
    given.may(account, &is_for, declared).await?;
    // Until it is kept: a picture takes as much room while it is drawn.
    let _place = given.arriving.place(account, declared)?;
    given.kept.counts(account, declared, given.of_a_day).await?;
    let arrived = given.arriving.receive(sent, declared).await?;

    let drawn = match Kind::of(&arrived.beginning) {
        Some(kind) => {
            let to = given.arriving.beside()?;
            given.lane.draw(account, &Original { file: &arrived.file, kind, to: &to, most: given.largest }).await?.map(|drawn| (to, drawn))
        }
        None => Err(NoPicture::OtherKind),
    };
    let why = drawn.as_ref().err().copied();
    if let (Some(tile), Some(why)) = (tile, why) {
        let status = if why == NoPicture::Unavailable { StatusCode::SERVICE_UNAVAILABLE } else { StatusCode::BAD_REQUEST };
        return Err(Refusal::new(status, why.code(), format!("not kept as a picture of \"{tile}\": {why}")));
    }
    let new = match drawn {
        Ok((file, drawn)) => New { name, bytes: drawn.bytes, file, picture: Some(drawn), is_for },
        Err(_) => New { name, bytes: declared, file: arrived.file, picture: None, is_for },
    };
    given.may(account, &new.is_for, new.bytes).await?;

    let mut answer = json!({ "name": new.name, "size": new.bytes, "picture": new.picture.is_some(), "type": new.mime() });
    if let Some(drawn) = &new.picture {
        (answer["width"], answer["height"], answer["frames"]) = (drawn.width.into(), drawn.height.into(), drawn.frames.into());
    } else if let Some(why) = why.filter(|why| *why != NoPicture::OtherKind) {
        answer["notPicture"] = format!("kept as a download, not shown as a picture: {why}").into();
    }
    let tile = if let For::Tile(tile, key) = &new.is_for {
        (answer["widget"], answer["key"]) = (json!(tile), json!(key));
        Some(tile.clone())
    } else {
        None
    };
    let of_chat = tile.is_none();
    let id = given.kept.keep(&caller, new, given.told(account, tile)).await?;
    answer["ref"] = of_chat.then(|| reference(&id)).into();
    answer["id"] = id.into();
    Ok((StatusCode::CREATED, Json(answer)).into_response())
}

/// What the workspace says of a file besides its bytes: what it is for, and its name.
fn said(headers: &HeaderMap) -> Answer<(For, String)> {
    // What no header may have is no name either.
    let header = |name| headers.get(name).map_or("", |value| value.to_str().unwrap_or("?").trim());
    let (tile, key, name) = (header("x-file-widget"), header("x-file-key"), header("x-file-name"));
    let is_for = match (tile, key) {
        ("", "") => For::Chat,
        ("", _) | (_, "") => return Err(Refusal::invalid("invalid_body", "x-file-widget and x-file-key must be provided together")),
        (tile, key) => {
            let tile =
                TileName::try_from(tile).map_err(|_| Refusal::invalid("invalid_widget_name", "widget names are lowercase letters, digits and hyphens, at most 40 characters"))?;
            let key = PictureKey::try_from(key)
                .map_err(|_| Refusal::invalid("invalid_key", "picture keys are lowercase letters, digits, dots, hyphens and underscores, at most 64 characters"))?;
            For::Tile(tile, key)
        }
    };
    let name = name::cleaned(if name.is_empty() { key } else { name });
    Ok((is_for, name))
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "GivenFiles")]
struct All {
    /// The bytes of these files.
    used: u64,
    /// What the account's workspace keeps on this server in all: its snapshots, sites and history with these.
    kept: u64,
    /// For all of `kept`.
    limit: u64,
    files: Vec<Listed>,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "GivenFile")]
struct Listed {
    id: String,
    /// How an assistant names it in the chat; none for a tile's picture.
    r#ref: Option<String>,
    kind: ListedKind,
    name: String,
    size: u64,
    picture: bool,
    r#type: String,
    widget: Option<String>,
    key: Option<String>,
    created_at: Time,
    expires_at: Option<Time>,
    expired: bool,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
enum ListedKind {
    Chat,
    Widget,
}

async fn all(State(given): State<Arc<Given>>, caller: Caller) -> Answer<Json<All>> {
    let space = given.boards.space();
    let (files, kept) = (given.kept.all(&caller.account).await?, space.kept(&caller.account).await?);
    let used: u64 = files.iter().map(|file| file.bytes).sum();
    Ok(Json(All { used, kept, limit: space.most(), files: files.into_iter().map(Listed::from).collect() }))
}

impl From<File> for Listed {
    fn from(file: File) -> Self {
        let (widget, key) = file.tile.unzip();
        Self {
            r#ref: widget.is_none().then(|| reference(&file.id)),
            kind: if widget.is_none() { ListedKind::Chat } else { ListedKind::Widget },
            id: file.id,
            name: file.name,
            size: file.bytes,
            picture: file.is_picture,
            r#type: file.mime,
            widget,
            key,
            created_at: file.created_at,
            expires_at: file.expires_at,
            expired: file.is_over,
        }
    }
}

/// A picture that a tile has, for the runner, which has the tile drawn for whoever builds it.
async fn picture(State(given): State<Arc<Given>>, caller: Caller, Path(id): Path<String>, asked: HeaderMap) -> Answer<Response> {
    let id = known_id(&id)?;
    let file = given.kept.find(&caller.account, id).await?.filter(|file| file.is_picture && file.tile.is_some()).ok_or_else(none)?;
    tilee_web::send(&asked, &given.kept.path(&caller.account, id)?, served::headers(&file)).await
}

fn none() -> Refusal {
    Refusal::missing("not_found", "there is no such file")
}

/// An id as it is kept, of what somebody calls a file.
fn known_id(said: &str) -> Answer<&str> {
    let id = said.strip_prefix("file:").unwrap_or(said);
    if id.len() == 24 && id.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')) { Ok(id) } else { Err(none()) }
}

async fn remove(State(given): State<Arc<Given>>, caller: Caller, Path(id): Path<String>) -> Answer<Json<Done>> {
    let id = known_id(&id)?;
    let file = given.kept.find(&caller.account, id).await?.ok_or_else(none)?;
    let tile = file.tile.map(|(tile, _)| TileName::try_from(tile)).transpose().map_err(|_| Refusal::impossible("a tile that has a picture has a name"))?;
    // One of a tile that is gone is nobody's any more.
    if let Some(tile) = &tile
        && given.has(&caller.account, tile).await?
    {
        given.boards.change_for(&caller, tile, |_, _| Ok(())).await?;
    }
    if given.kept.remove(&caller, id, given.told(&caller.account, tile)).await? { Ok(Json(Done::IT_IS)) } else { Err(none()) }
}

/// How an assistant names a file in the chat.
fn reference(id: &str) -> String {
    format!("file:{id}")
}

fn new_id() -> String {
    tilee_disk::sha256(secrets::random::<32>().as_bytes())[..24].to_owned()
}
