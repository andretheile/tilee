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
use std::time::{Duration, SystemTime};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tilee_clock::Time;
use tilee_log::Log;
use tilee_pictures::{Bounds, Kind};
use tilee_rules::Language;
use tilee_rules::names::TileName;
use tilee_workspace::fenced::{Around, Fault, FaultAt, FaultKind, Load, ScriptError, Seen, Showing};
use tilee_workspace::request::Failure;
use tokio::io::{AsyncBufReadExt as _, AsyncReadExt as _, AsyncWriteExt as _, BufReader};
use tokio::sync::{Mutex, Semaphore};
use tokio::time::{Instant, timeout};

use self::loads::{Loads, Missing};
pub use self::tile::Of;
use self::tile::{Board, Tile};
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
/// So many faults are told at once. Whoever mends those looks again.
const FAULTS: usize = 20;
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
    /// What of it a person cannot read or reach.
    pub faults: Vec<Found>,
    /// Where it was looked for beside the board of its person, such as `in the dark`.
    pub also: Vec<&'static str>,
}

/// A fault of a tile, once for all the frames in which it is the same.
#[derive(Debug, PartialEq, Serialize)]
pub struct Found {
    #[serde(flatten)]
    pub fault: Fault,
    /// The frames, as the picture names them.
    pub places: Vec<String>,
}

/// What a tile is drawn with.
#[derive(Debug)]
pub enum With {
    /// What the hub has in it.
    Own,
    /// This, which nobody stores. Null is what a new tile has.
    Other(Value),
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
    pub async fn look(&self, name: &TileName, of: Of, with: With) -> Result<Look, Failure> {
        let begun = Instant::now();
        let looked = self.draw(name, of, with).await;
        let how = looked.as_ref().map_or_else(|failure| failure.code.as_str(), |look| if look.errors.is_empty() { "drawn" } else { "drawn, with errors" });
        self.0.parts.log.info("see.looked", &[("widget", name), ("how", &how), ("ms", &begun.elapsed().as_millis())]);
        looked
    }

    async fn draw(&self, name: &TileName, of: Of, with: With) -> Result<Look, Failure> {
        let Parts { repository, secrets, users, person, reports, hub, .. } = &self.0.parts;
        if !users.are_apart() {
            return Err(no_answer("no_fence", "this workspace has no fenced user for a browser, so it draws no tile; it needs an update by the administrator"));
        }
        let _look = self.0.looks.try_acquire().map_err(|_| no_answer("busy", format!("{WAITING} tiles are being drawn or wait already; try again in a moment")))?;
        let _turn = self.0.turn.lock().await;
        let tile = Tile::read(repository, &secrets.values(), name, of).await?;
        // The hub answers the tile's queries as they are in the draft that it has.
        reports.sent(reports::Kind::Draft).await;
        let away = |failure: HubFailure| no_answer("hub_away", format!("what is in the tile could not be read from the hub: {failure}"));
        let path = format!("/api/data/{name}");
        let own = async {
            match with {
                With::Own => hub.get::<Holds>(&path).await,
                With::Other(data) => Ok(Holds { updated_at: (!data.is_null()).then(|| Time::from(SystemTime::now()).to_string()), data }),
            }
        };
        let (holds, pictures) = tokio::join!(own, loads::pictures(hub, name));
        let (holds, pictures) = (holds.map_err(away)?, pictures.map_err(away)?);

        let boards = tile.boards(person.language());
        let showing = showing(&tile, name, &holds, &boards, person.zone().name());
        let documents = boards.iter().zip(&showing.boards).map(|(board, around)| {
            let (headers, document) = tile.document(board.language, &pictures);
            (around.tile.clone(), loads::loaded(&headers, document.as_bytes()))
        });
        let mut loads = Loads { hub, tile: name, documents: documents.collect(), until: Instant::now() + Duration::from_secs(LIMIT / 2), missing: Vec::new() };
        let Seen { picture, errors, faults, measured, .. } = self.ask_helper(&showing, &mut loads).await?;

        let not_drawn = |why: String| no_answer("no_picture", format!("the browser gave no picture that can be used ({why})"));
        let picture = STANDARD.decode(picture).map_err(|error| not_drawn(error.to_string()))?;
        let drawn = tokio::task::spawn_blocking(move || tilee_pictures::draw(Kind::Png, &picture, &BOUNDS)).await;
        let drawn = drawn.map_err(|error| not_drawn(error.to_string()))?.map_err(|refusal| not_drawn(format!("{refusal:?}")))?;
        let file = format!("see/{name}.png");
        Files::in_home(users.clone(), User::Work, PASSING.into()).write(&[Write::shared(&*file, drawn.bytes)]).await?;
        let picture = format!("{PASSING}/{file}");
        let also = boards.iter().take(measured).map(|board| board.differs).filter(|differs| !differs.is_empty()).collect();
        Ok(Look {
            picture,
            width: drawn.width,
            height: drawn.height,
            has_data: !holds.data.is_null(),
            errors,
            missing: loads.missing,
            faults: gathered(&showing, &boards, faults),
            also,
        })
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
fn showing(tile: &Tile, name: &TileName, Holds { data, updated_at }: &Holds, boards: &[Board<'_>], zone: &str) -> Showing {
    let around = |board: &Board<'_>| {
        let locale = if board.language == Language::De { "de-DE" } else { "en-GB" };
        let told = json!({
            "type": "board:init", "name": name, "theme": board.theme, "look": tile.css(board), "readOnly": false,
            "data": data, "updatedAt": updated_at, "by": null, "byMe": false,
        });
        Around {
            tile: format!("{TILES}/w/{name}/?locale={locale}"),
            says: vec![told],
            colours: board.colours(),
            is_dark: board.is_dark(),
            locale: locale.to_owned(),
            views: tile.views(board),
        }
    };
    Showing {
        board: BOARD.to_owned(),
        title: tile.title(boards[0].language).to_owned(),
        time_zone: zone.to_owned(),
        says: tile.fonts().into_iter().collect(),
        boards: boards.iter().map(around).collect(),
        limit: LIMIT,
    }
}

/// Each fault once, with the frames in which it is. One that is on the first board already is not told again of another.
fn gathered(showing: &Showing, boards: &[Board<'_>], faults: Vec<FaultAt>) -> Vec<Found> {
    // What is as bad in several frames is one fault: the same part of the page, or for a contrast the same two colours.
    let is_same = |one: &Fault, other: &Fault| one.kind == other.kind && if one.kind == FaultKind::Contrast { one.size == other.size } else { one.element == other.element };
    let mut found: Vec<(usize, Found)> = Vec::new();
    for FaultAt { board, view, mut fault } in faults {
        let (Some(around), Some(Board { differs, .. })) = (showing.boards.get(board), boards.get(board)) else { continue };
        let Some(place) = around.views.get(view).map(|view| view.caption.as_str()) else { continue };
        let place = if differs.is_empty() { place.to_owned() } else { format!("{place}, {differs}") };
        if let Some((first, known)) = found.iter_mut().find(|(_, known)| is_same(&known.fault, &fault)) {
            if *first == board {
                known.places.push(place);
            }
            continue;
        }
        if found.len() < FAULTS {
            // The browser says these, in which a stranger's script may have run.
            for said in [Some(&mut fault.words), Some(&mut fault.element), fault.other.as_mut()].into_iter().flatten() {
                *said = said.chars().take(60).collect();
            }
            found.push((board, Found { fault, places: vec![place] }));
        }
    }
    found.into_iter().map(|(_, found)| found).collect()
}

#[cfg(test)]
mod tests {
    use tilee_stand_ins::Reply;
    use tilee_workspace::fenced::{Colours, Loaded, Shows, View};

    use super::*;
    use crate::hub::tests::hub;

    /// What comes of a talk with this script in the helper's place.
    async fn talked(script: &str) -> Result<Seen, Failure> {
        let (_web, hub) = hub(async |_| Reply::status(404)).await;
        let tile = TileName::try_from("seen").unwrap();
        let documents = [("https://it".to_owned(), Loaded { headers: Vec::new(), body: "PHA+".to_owned() })].into();
        let mut loads = Loads { hub: &hub, tile: &tile, documents, until: Instant::now(), missing: Vec::new() };
        let showing = Showing { board: BOARD.to_owned(), title: "Seen".to_owned(), time_zone: "UTC".to_owned(), says: Vec::new(), boards: Vec::new(), limit: LIMIT };
        let env = BTreeMap::from([("PATH".to_owned(), "/usr/bin:/bin".to_owned())]);
        let helper = Command { program: "/bin/sh".to_owned(), args: vec!["-c".to_owned(), script.to_owned()], env, folder: "/".into() };
        talk(&Users::together(), helper, &showing, &mut loads).await
    }

    #[tokio::test]
    async fn the_helper_gets_what_it_asks_for_until_it_answers() {
        let asks = r#"read showing
            echo '{"load":"https://it"}'; read page; echo '{"load":"https://tiles.tilee.invalid/none"}'; read none
            case "$showing/$page/$none" in *'"title":"Seen"'*'"body":"PHA+"'*/null) picture=right;; *) picture=wrong;; esac
            echo '{"ok":true,"picture":"'$picture'","errors":[],"faults":[],"measured":1,"ms":1}'"#;
        assert_eq!(talked(asks).await.unwrap().picture, "right");
        let code = async |script: &str| talked(script).await.unwrap_err().code;
        assert_eq!(code(r#"echo '{"ok":false,"code":"no_browser","error":"there is none"}'; exit 1"#).await, "no_browser");
        assert_eq!(code("exit 1").await, "no_answer");
        assert_eq!(code("echo what").await, "no_answer");
        assert_eq!(code(r#"echo '{"more":1}'"#).await, "no_answer");
    }

    #[test]
    fn a_fault_is_told_once_with_all_its_places() {
        let view =
            |caption: &str| View { caption: caption.to_owned(), width: 1, height: 1, is_open: false, by_finger: true, shows: Shows::Whole, is_pictured: true, says: Vec::new() };
        let around = || Around {
            tile: String::new(),
            says: Vec::new(),
            colours: Colours { page: String::new(), card: String::new(), text: String::new(), quiet: String::new() },
            is_dark: false,
            locale: "en-GB".to_owned(),
            views: vec![view("Phone"), view("Computer")],
        };
        let showing = Showing { board: String::new(), title: String::new(), time_zone: String::new(), says: Vec::new(), boards: vec![around(), around()], limit: LIMIT };
        let boards = ["", "in the dark"].map(|differs| Board { language: Language::En, theme: &Value::Null, differs });
        let fault = |kind, element: &str, size| Fault { kind, element: element.to_owned(), words: "w".repeat(80), other: None, count: 1, size, needs: None };
        let at = |board, view, fault| FaultAt { board, view, fault };
        let (cut, pale) = (|size| fault(FaultKind::Cut, "p.due", size), |size| fault(FaultKind::Contrast, "p", size));
        let found = gathered(
            &showing,
            &boards,
            vec![at(0, 0, cut(9.0)), at(0, 1, cut(4.0)), at(0, 1, pale(2.1)), at(1, 0, cut(9.0)), at(1, 0, pale(2.1)), at(1, 1, pale(1.2)), at(7, 0, cut(1.0))],
        );
        let told: Vec<_> = found.iter().map(|found| (found.fault.kind, found.fault.size, found.places.join("; "))).collect();
        assert_eq!(
            told,
            [
                (FaultKind::Cut, 9.0, "Phone; Computer".to_owned()),
                (FaultKind::Contrast, 2.1, "Computer".to_owned()),
                (FaultKind::Contrast, 1.2, "Computer, in the dark".to_owned())
            ]
        );
        assert_eq!(found[0].fault.words.len(), 60);
        let said = serde_json::to_value(&found[0]).unwrap();
        assert_eq!((&said["kind"], &said["places"]), (&json!("cut"), &json!(["Phone", "Computer"])));
    }

    #[test]
    fn a_sheet_of_the_largest_tile_fits() {
        let gaps = 3 * 20 + 2 * 16;
        let (width, height) = (326 + 360 + 1198 + 758 + gaps, 2000 + 100);
        assert!(BOUNDS.frame_pixels > width * height);
    }
}
