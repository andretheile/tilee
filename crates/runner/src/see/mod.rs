//! What a builder sees of the tile that it makes: the tile as its files are in the folder now, with what the hub has in it,
//! drawn as its person meets it on a phone and on a computer.
//!
//! A browser draws it in a helper of the image (`tilee_workspace::fenced`), as a user that reaches no network and nothing of
//! the workspace, since the tile's script may be a stranger's. What the page asks for goes line by line through here. The
//! picture comes from that browser too, so it is drawn anew before an agent opens it.

mod fonts;
mod frames;
mod loads;
mod tile;

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tilee_log::Log;
use tilee_pictures::{Bounds, Kind};
use tilee_rules::Language;
use tilee_rules::names::TileName;
use tilee_workspace::fenced::{Load, ScriptError, Seen, Showing};
use tilee_workspace::request::Failure;
use tokio::io::{AsyncBufReadExt as _, AsyncReadExt as _, AsyncWriteExt as _, BufReader};
use tokio::sync::{Mutex, Semaphore};
use tokio::time::{Instant, timeout};

use self::loads::{Loads, Missing};
use self::tile::Tile;
use crate::hub::{Hub, HubFailure};
use crate::person::Person;
use crate::repo::{Files, Repository, Write};
use crate::reports::{self, Reports};
use crate::secrets::Secrets;
use crate::users::{Command, Running, User, Users, last_of, no_answer, read_answer, unreadable};

/// Two addresses that nobody has. The browser asks here for what is there.
const BOARD: &str = "https://board.tilee.invalid";
const TILES: &str = "https://tiles.tilee.invalid";

const HELPER: &str = "/opt/board/runner/exec/board-see";
/// Seconds that a look may take, with the browser's start and all that the tile loads.
const LIMIT: u64 = 15;
/// What the helper has beyond that, to end what is left of the browser and to answer.
const GRACE: Duration = Duration::from_secs(20);
/// The picture in base64, and what went wrong in the tile's scripts.
const LINE: u64 = 32 << 20;
const ERRORS: usize = 8 * 1024;
/// So many at once: one is drawn, and the others wait.
const WAITING: usize = 4;
/// Four frames beside each other, of the largest that a tile has.
const BOUNDS: Bounds = Bounds { frame_pixels: 16_000_000, frames: 1, total_pixels: 16_000_000, bytes: 8 << 20 };
/// Where the commands of a builder's run and its agent both have their files.
const PASSING: &str = "/tmp/board/builder";

/// What of the runner it needs.
pub struct Parts {
    pub repository: Arc<Repository>,
    pub secrets: Secrets,
    pub users: Users,
    pub person: Person,
    pub reports: Reports,
    pub hub: Hub,
    pub log: Log,
}

/// A copy of it is the same one.
#[derive(Clone)]
pub struct Sees(Arc<Inner>);

struct Inner {
    parts: Parts,
    looks: Semaphore,
    /// The helper ends every process of its user, so one tile is drawn at a time.
    turn: Mutex<()>,
}

/// What a builder gets to know of its tile.
#[derive(Debug, Serialize)]
pub struct Look {
    /// The file with the picture, by its whole path.
    pub picture: String,
    pub width: u32,
    pub height: u32,
    /// Whether the tile has any data yet.
    #[serde(rename = "hasData")]
    pub has_data: bool,
    /// What went wrong in its scripts.
    pub errors: Vec<ScriptError>,
    /// What it asked for and did not get.
    pub missing: Vec<Missing>,
}

/// What the hub has in a tile.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Holds {
    data: Value,
    updated_at: Option<String>,
}

impl Sees {
    pub fn new(parts: Parts) -> Self {
        Self(Arc::new(Inner { parts, looks: Semaphore::new(WAITING), turn: Mutex::default() }))
    }

    /// Has a tile drawn, and says where the picture is.
    pub async fn look(&self, name: &TileName) -> Result<Look, Failure> {
        let begun = Instant::now();
        let looked = self.draw(name).await;
        let how = looked.as_ref().map_or_else(|failure| failure.code.as_str(), |look| if look.errors.is_empty() { "drawn" } else { "drawn, with errors" });
        self.0.parts.log.info("see.looked", &[("widget", name), ("how", &how), ("ms", &begun.elapsed().as_millis())]);
        looked
    }

    async fn draw(&self, name: &TileName) -> Result<Look, Failure> {
        let Parts { repository, secrets, users, person, reports, hub, .. } = &self.0.parts;
        if !users.are_apart() {
            return Err(no_answer("no_fence", "this workspace has no fenced user for a browser, so it draws no tile; it needs an update by the administrator"));
        }
        let _look = self.0.looks.try_acquire().map_err(|_| no_answer("busy", format!("{WAITING} tiles are being drawn or wait already; try again in a moment")))?;
        let _turn = self.0.turn.lock().await;
        let tile = Tile::read(repository, &secrets.values(), name).await?;
        // The hub answers the tile's queries as they are in the draft that it has.
        reports.sent(reports::Kind::Draft).await;
        let away = |failure: HubFailure| no_answer("hub_away", format!("what is in the tile could not be read from the hub: {failure}"));
        let path = format!("/api/data/{name}");
        let (holds, pictures) = tokio::join!(hub.get::<Holds>(&path), loads::pictures(hub, name));
        let (holds, pictures) = (holds.map_err(away)?, pictures.map_err(away)?);

        let language = person.language();
        let showing = showing(&tile, name, &holds, language, person.zone().name());
        let (headers, document) = tile.document(language, &pictures);
        let document = (showing.tile.clone(), loads::loaded(&headers, document.as_bytes()));
        let mut loads = Loads { hub, tile: name, document, until: Instant::now() + Duration::from_secs(LIMIT / 2), missing: Vec::new() };
        let Seen { picture, errors, .. } = self.ask_helper(&showing, &mut loads).await?;

        let not_drawn = |why: String| no_answer("no_picture", format!("the browser gave no picture that can be used ({why})"));
        let picture = STANDARD.decode(picture).map_err(|error| not_drawn(error.to_string()))?;
        let drawn = tokio::task::spawn_blocking(move || tilee_pictures::draw(Kind::Png, &picture, &BOUNDS)).await;
        let drawn = drawn.map_err(|error| not_drawn(error.to_string()))?.map_err(|refusal| not_drawn(format!("{refusal:?}")))?;
        let file = format!("see/{name}.png");
        Files::in_home(users.clone(), User::Work, PASSING.into()).write(&[Write::shared(&*file, drawn.bytes)]).await?;
        let picture = format!("{PASSING}/{file}");
        Ok(Look { picture, width: drawn.width, height: drawn.height, has_data: !holds.data.is_null(), errors, missing: loads.missing })
    }

    /// Tells the helper what is to be seen, and gives it what the page asks for until it has seen it.
    async fn ask_helper(&self, showing: &Showing, loads: &mut Loads<'_>) -> Result<Seen, Failure> {
        let env = BTreeMap::from([("PATH".to_owned(), "/usr/local/bin:/usr/bin:/bin".to_owned())]);
        let helper = Command { program: HELPER.to_owned(), args: Vec::new(), env, folder: Path::new("/").to_owned() };
        talk(&self.0.parts.users, helper, showing, loads).await
    }
}

async fn talk(users: &Users, helper: Command, showing: &Showing, loads: &mut Loads<'_>) -> Result<Seen, Failure> {
    let Running { mut input, out, errors, mut program } = users.start(User::Browser, helper).await?;
    // What it says there of itself is in its answer.
    let _errors = tokio::spawn(last_of(errors, ERRORS));
    let mut says = BufReader::new(out);
    let talked = async {
        let mut tell = json_line(showing);
        loop {
            // One that has ended meanwhile has said why, or says nothing more.
            let _ = input.write_all(&tell).await;
            let mut line = Vec::new();
            (&mut says).take(LINE).read_until(b'\n', &mut line).await.map_err(|error| no_answer("no_answer", error))?;
            if line.is_empty() {
                return Err(no_answer("no_answer", "the helper ended without an answer"));
            }
            let said: Map<String, Value> = serde_json::from_slice(&line).map_err(unreadable)?;
            if said.contains_key("ok") {
                return read_answer(said);
            }
            let Load { load } = Load::deserialize(Value::Object(said)).map_err(unreadable)?;
            tell = json_line(&loads.answer(&load).await);
        }
    };
    let within = Duration::from_secs(showing.limit) + GRACE;
    let seen = timeout(within, talked).await.unwrap_or_else(|_| Err(no_answer("timeout", format!("the helper did not answer within {} seconds", within.as_secs()))));
    let _ = program.stop().await;
    seen
}

fn json_line(said: &impl Serialize) -> Vec<u8> {
    let mut line = serde_json::to_vec(said).unwrap_or_default();
    line.push(b'\n');
    line
}

/// All that the helper is told: what the board tells a tile on it, and how the board looks around it.
fn showing(tile: &Tile, name: &TileName, Holds { data, updated_at }: &Holds, language: Language, zone: &str) -> Showing {
    let locale = if language == Language::De { "de-DE" } else { "en-GB" };
    let told = json!({
        "type": "board:init", "name": name, "theme": tile.theme, "look": tile.css(), "readOnly": false,
        "data": data, "updatedAt": updated_at, "by": null, "byMe": false,
    });
    Showing {
        board: BOARD.to_owned(),
        tile: format!("{TILES}/w/{name}/?locale={locale}"),
        title: tile.title(language).to_owned(),
        says: [told].into_iter().chain(tile.fonts()).collect(),
        colours: tile.colours(),
        is_dark: tile.is_dark(),
        locale: locale.to_owned(),
        time_zone: zone.to_owned(),
        views: tile.views(),
        limit: LIMIT,
    }
}

#[cfg(test)]
mod tests {
    use tilee_stand_ins::Reply;
    use tilee_workspace::fenced::{Colours, Loaded};

    use super::*;
    use crate::hub::tests::hub;

    /// What comes of a talk with this script in the helper's place.
    async fn talked(script: &str) -> Result<Seen, Failure> {
        let (_web, hub) = hub(async |_| Reply::status(404)).await;
        let tile = TileName::try_from("seen").unwrap();
        let document = ("https://it".to_owned(), Loaded { headers: Vec::new(), body: "PHA+".to_owned() });
        let mut loads = Loads { hub: &hub, tile: &tile, document, until: Instant::now(), missing: Vec::new() };
        let colours = Colours { page: String::new(), card: String::new(), text: String::new(), quiet: String::new() };
        let showing = Showing {
            board: BOARD.to_owned(),
            tile: "https://it".to_owned(),
            title: "Seen".to_owned(),
            says: Vec::new(),
            colours,
            is_dark: false,
            locale: "en-GB".to_owned(),
            time_zone: "UTC".to_owned(),
            views: Vec::new(),
            limit: LIMIT,
        };
        let env = BTreeMap::from([("PATH".to_owned(), "/usr/bin:/bin".to_owned())]);
        let helper = Command { program: "/bin/sh".to_owned(), args: vec!["-c".to_owned(), script.to_owned()], env, folder: "/".into() };
        talk(&Users::together(), helper, &showing, &mut loads).await
    }

    #[tokio::test]
    async fn the_helper_gets_what_it_asks_for_until_it_answers() {
        let asks = r#"read showing
            echo '{"load":"https://it"}'; read page; echo '{"load":"https://tiles.tilee.invalid/none"}'; read none
            case "$showing/$page/$none" in *'"title":"Seen"'*'"body":"PHA+"'*/null) picture=right;; *) picture=wrong;; esac
            echo '{"ok":true,"picture":"'$picture'","errors":[],"ms":1}'"#;
        assert_eq!(talked(asks).await.unwrap().picture, "right");
        let code = async |script: &str| talked(script).await.unwrap_err().code;
        assert_eq!(code(r#"echo '{"ok":false,"code":"no_browser","error":"there is none"}'; exit 1"#).await, "no_browser");
        assert_eq!(code("exit 1").await, "no_answer");
        assert_eq!(code("echo what").await, "no_answer");
        assert_eq!(code(r#"echo '{"more":1}'"#).await, "no_answer");
    }

    #[test]
    fn a_sheet_of_the_largest_tile_fits() {
        let gaps = 3 * 20 + 2 * 16;
        let (width, height) = (326 + 360 + 1198 + 758 + gaps, 2000 + 100);
        assert!(BOUNDS.frame_pixels > width * height);
    }
}
