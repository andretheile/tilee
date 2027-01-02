//! A connector: a box at the person's home that runs the scripts of a few of their tiles, each of which reaches the things
//! there that its person let it reach, and nothing else.
//!
//! The hub says which tiles these are, which files of theirs their person said yes to, and what is where at that home. Each
//! tile runs as a user of its own, and what a user reaches was set when the box started, by root, from a file that the
//! runner wrote ([`HomeRules`]): nothing can change it while the box runs. So when a tile is to reach something else, the
//! runner writes that down and ends, and the box starts again.

mod files;
mod packages;

use std::collections::BTreeMap;
use std::convert::Infallible;
use std::error::Error;
use std::io;
use std::os::unix::fs::PermissionsExt as _;
use std::os::unix::net::UnixListener;
use std::path::PathBuf;
use std::pin::pin;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use futures_util::future::join_all;
use serde::Deserialize;
use serde_json::Value;
use tilee_disk::{Place, names, remove};
use tilee_log::Log;
use tilee_rules::abilities::Abilities;
use tilee_rules::manifest::Refreshing;
use tilee_rules::names::TileName;
use tilee_rules::triggers::Tiles;
use tilee_workspace::start::{HomeRules, HomeTile, HomeUser, Places, RULES_FILE};
use tokio::sync::mpsc::unbounded_channel;
use tokio::sync::{Mutex, Notify};
use tokio::task::JoinSet;
use tokio::time::timeout;

use crate::callers::{Callers, Does};
use crate::hub::{Came, Hub, Patience};
use crate::own_file::OwnFile;
use crate::person::Person;
use crate::reports::{Kind, Reporter, Reports};
use crate::scripts::{Declared, Launch, Launcher, NotStarted, Ran, Refreshes, Writable};
use crate::secrets::Secrets;
use crate::settings::Settings;
use crate::socket::{self, Door};
use crate::triggers::{Answer, Kinds, Triggers};
use crate::users::{User, Users};
use files::{Files, Sent, short};

const LINE: &str = "/api/connector/triggers";
/// Where a script finds `bin/board`, and the tiles: beside each other, as in a workspace.
const CLI: &str = "bin/board";
const TILES: &str = "widgets";
/// Where the first line of a script in Python names the environment of its tile.
const ENVIRONMENTS: &str = ".board/venvs";
/// The runner's own, in its home.
const OWN: &str = ".board";
/// So many scripts run at once. Each tile has a user of its own.
const AT_ONCE: usize = 2;
/// The files of a tile are asked for so often.
const FETCHING: Patience = Patience { least: Duration::from_secs(1), most: Duration::from_secs(8), tries: 4 };
/// The box is killed soon after it was told to stop.
const ENDING: Duration = Duration::from_secs(5);
/// By this whoever reads the log sees that the box starts again because its tiles reach something else (`EX_TEMPFAIL`).
const NEW_RULES: u8 = 75;

/// The tiles that the hub names.
#[derive(Deserialize)]
struct Named {
    tiles: Vec<Value>,
}

#[derive(Deserialize)]
struct NamedTile {
    widget: TileName,
    digest: String,
    /// The address of everything at home that it names.
    reaches: BTreeMap<String, String>,
}

/// One that is to run here.
struct Tile {
    name: TileName,
    /// Of the files that its person said yes to.
    digest: String,
    reaches: Places,
}

struct Connector {
    /// Where the tiles are.
    folder: PathBuf,
    /// What each tile reaches since the box started, and as whom it runs.
    rules: HomeRules,
    file: OwnFile<HomeRules>,
    launcher: Launcher,
    refreshes: Refreshes,
    turns: [Mutex<()>; AT_ONCE],
    /// The hub may name other tiles now.
    news: Notify,
    hub: Hub,
    log: Log,
}

/// Runs the tiles that the hub names until `stop`, or until one of them is to reach something else. It says how the program
/// ends.
pub async fn run(settings: &Settings, hub: Hub, users: Users, front: UnixListener, log: &Log, stop: impl Future<Output = ()>) -> Result<ExitCode, Box<dyn Error>> {
    let own = settings.home.join(OWN);
    let (file, rules) = OwnFile::<HomeRules>::open(own.join(RULES_FILE), log)?;
    // The start did not take one that cannot be read either.
    let rules = rules.unwrap_or_default().unwrap_or_default();
    log.info("connector.rules", &[("tiles", &rules)]);
    let folder = settings.repository.clone();
    for below in [TILES, ENVIRONMENTS, "bin"] {
        std::fs::create_dir_all(folder.join(below))?;
    }
    std::fs::copy(settings.template.join(CLI), folder.join(CLI))?;
    std::fs::set_permissions(folder.join(CLI), std::fs::Permissions::from_mode(0o755))?;

    let reports = Reports::new(log.clone());
    let (tell, mut heard) = unbounded_channel();
    let secrets = Secrets::open(own.join("secrets.json"), tell, reports.clone(), log.clone())?;
    let (callers, person) = (Callers::default(), Person::default());
    let refreshes = Refreshes::new("/api/connector/refresh-status", person.clone(), hub.clone(), reports.clone(), log.clone());
    let (front, path) = socket::ready(front)?;
    let mut env = settings.passed_on.clone();
    env.insert("BOARD_SOCKET".to_owned(), path.display().to_string());
    let writable = Writable::open(&users, &own, HomeUser::ALL.map(User::Home))?;
    let door = Door::new(callers.clone(), refreshes.clone(), hub.clone(), log);
    let connector = Arc::new(Connector {
        folder,
        rules,
        file,
        launcher: Launcher { users, callers, secrets: secrets.clone(), person, env, writable },
        refreshes: refreshes.clone(),
        turns: Default::default(),
        news: Notify::new(),
        hub: hub.clone(),
        log: log.clone(),
    });

    let mut reporter = Reporter::new(reports.clone(), hub.clone());
    reporter.add(Kind::Secrets, secrets.report("/api/connector/secrets", false));
    reporter.add(Kind::Scripts, refreshes.report());
    let mut kinds = Kinds::default();
    secrets.answer(&mut kinds);
    refreshes.answer(&mut kinds, || std::future::ready(()));
    let told = Arc::clone(&connector);
    kinds.add(move |Tiles {}| {
        told.news.notify_one();
        std::future::ready(Answer::yes())
    });

    let all = reporter.kinds();
    let mut triggers = Triggers::new(kinds, LINE, hub.clone(), log.clone());
    let mut line = hub.line(LINE, &Abilities::default(), log.clone());
    let mut beside = JoinSet::new();
    beside.spawn(reporter.send());
    beside.spawn(socket::serve_at_home(door, front));
    let hears = refreshes.clone();
    beside.spawn(async move {
        while let Some(news) = heard.recv().await {
            hears.hear(&news);
        }
        std::future::pending().await
    });
    for turn in 0..AT_ONCE {
        beside.spawn(Arc::clone(&connector).run_on(turn));
    }
    let mut keeps = pin!(connector.keep_tiles());
    let mut stop = pin!(stop);
    let ends = loop {
        tokio::select! {
            came = line.next() => match came {
                Came::Connected => {
                    reports.anew(all.iter().copied());
                    connector.news.notify_one();
                }
                Came::Asked(trigger) => triggers.take(trigger),
            },
            Some(Err(failed)) = beside.join_next() => return Err(failed.into()),
            written = &mut keeps => break written.map(|()| ExitCode::from(NEW_RULES))?,
            () = &mut stop => break ExitCode::SUCCESS,
        }
    };
    refreshes.end();
    let _last = timeout(ENDING, async {
        for turn in &connector.turns {
            let _over = turn.lock().await;
        }
    })
    .await;
    Ok(ends)
}

impl Connector {
    /// Has here what the hub names, whenever that may be new. It ends once it has written down that the tiles reach something
    /// else, or cannot.
    async fn keep_tiles(&self) -> io::Result<()> {
        let mut is_first = true;
        loop {
            self.news.notified().await;
            let named = match Patience::ENDLESS.with(|| self.hub.get::<Named>("/api/connector/tiles"), |_, _| {}).await {
                Ok(Named { tiles }) => tiles,
                Err(refused) => {
                    self.log.warn("connector.tiles-failed", &[("error", &refused)]);
                    continue;
                }
            };
            let (tiles, mut declared) = tiles_of(named, &self.log);
            let rules = self.rules.renewed(tiles.iter().map(|tile| (tile.name.clone(), tile.reaches.clone())).collect());
            if rules != self.rules {
                self.file.write(&rules)?;
                self.log.info("connector.restart", &[("reason", &"the tiles or the addresses they reach changed"), ("tiles", &rules), ("code", &NEW_RULES)]);
                return Ok(());
            }
            if std::mem::take(&mut is_first) {
                self.refreshes.recall().await;
            }
            self.remove_others(&tiles);
            // One that fetches many packages holds up none of the others.
            declared.extend(join_all(tiles.iter().map(async |tile| (tile.name.clone(), self.make_ready(tile).await))).await);
            for (tile, why) in declared.iter().filter_map(|(tile, script)| Some((tile, script.as_ref().err()?))) {
                self.log.warn("connector.tile-refused", &[("widget", tile), ("error", why)]);
            }
            let here: Vec<_> = tiles.iter().map(|tile| format!("{}@{}", tile.name, short(&tile.digest))).collect();
            self.log.info("connector.tiles", &[("tiles", &if here.is_empty() { "none".to_owned() } else { here.join(",") })]);
            self.refreshes.declare(declared, &[]);
            self.refreshes.begin();
        }
    }

    /// What tiles left that do not run here any more goes.
    fn remove_others(&self, tiles: &[Tile]) {
        for folder in [TILES, ENVIRONMENTS].map(|name| self.folder.join(name)) {
            for name in names(&folder).unwrap_or_default().into_iter().filter(|name| !tiles.iter().any(|tile| *tile.name == **name)) {
                let path = folder.join(name);
                match remove(&path) {
                    Ok(()) => self.log.info("connector.tile-removed", &[("path", &path.display())]),
                    Err(error) => self.log.warn("connector.tile-not-removed", &[("path", &path.display()), ("error", &error)]),
                }
            }
        }
    }

    /// Fetches what a tile needs that is not here yet. Its script, or why that cannot run.
    async fn make_ready(&self, Tile { name, digest, .. }: &Tile) -> Result<Refreshing, String> {
        let users = &self.launcher.users;
        let HomeTile { user, .. } = self.rules.of(name).ok_or_else(|| format!("at most {} tiles run at a connector", HomeUser::ALL.len()))?;
        let place = Place::new(self.folder.join(TILES), &**name);
        let group = users.group(User::Home(*user)).map_err(|refusal| refusal.to_string())?;
        let files = match Files::in_folder(&place.folder(), group).filter(|files| files.digest() == *digest) {
            Some(files) => files,
            None => {
                let path = format!("/api/connector/tiles/{name}/files?digest={digest}");
                let sent = FETCHING.with(|| self.hub.get::<Sent>(&path), |_, _| {}).await;
                let files = Files::sent(sent.map_err(|failure| format!("the tile's files could not be fetched: {failure}"))?, name, digest)?;
                files.put(&place, group).map_err(|error| format!("the tile's files could not be written: {error}"))?;
                self.log.info("connector.tile-files", &[("widget", name), ("digest", &short(digest))]);
                files
            }
        };
        let script = files.script(&place.folder())?;
        if let Some(requirements) = files.requirements() {
            packages::install(users, &self.folder.join(ENVIRONMENTS).join(&**name), &requirements).await?;
        }
        Ok(script)
    }

    /// Runs the scripts whose time has come, one after another.
    async fn run_on(self: Arc<Self>, turn: usize) -> Infallible {
        while let Some(due) = self.refreshes.next(&self.turns[turn]).await {
            let ran = self.run(&due.tile, &due.script).await;
            due.has(ran);
        }
        std::future::pending().await
    }

    async fn run(&self, tile: &TileName, Refreshing { script, is_shown, .. }: &Refreshing) -> Ran {
        let Some(HomeTile { user, reaches }) = self.rules.of(tile) else { return NotStarted::Other("it has no user here".to_owned()).into() };
        let launch = Launch {
            tile,
            does: Some(Does::Refresh),
            user: User::Home(*user),
            script,
            secrets: script.secrets.clone(),
            folder: self.folder.join(TILES).join(&**tile),
            settings: BTreeMap::new(),
            more: reaches.addresses().map(|(place, address)| (format!("BOARD_REACH_{}", place.to_ascii_uppercase()), address.to_owned())).collect(),
        };
        match self.launcher.start(launch).await {
            Ok(started) => started.until_its_end(tile, *is_shown, None, self.refreshes.ending()).await,
            Err(why) => why.into(),
        }
    }
}

/// The tiles that are to run, and why the others do not.
fn tiles_of(named: Vec<Value>, log: &Log) -> (Vec<Tile>, Declared) {
    let (mut tiles, mut declared) = (Vec::new(), Declared::new());
    for named in named {
        match NamedTile::deserialize(named) {
            Ok(NamedTile { widget: name, digest, reaches }) => match reaches.try_into() {
                Ok(reaches) => tiles.push(Tile { name, digest, reaches }),
                Err(why) => _ = declared.insert(name, Err(why)),
            },
            Err(error) => log.warn("connector.tile-skipped", &[("error", &error)]),
        }
    }
    (tiles, declared)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_tile_that_the_hub_names_wrongly_holds_up_none_of_the_others() {
        let tile = |name: &str, address: &str| json!({ "widget": name, "digest": "d", "reaches": { "lamp": address }, "more": 1 });
        let named = vec![tile("lamp", "192.168.1.20"), tile("Lamp", "192.168.1.20"), json!(7), tile("far", "93.184.216.34"), tile("named", "lamp.local")];
        let (tiles, declared) = tiles_of(named, &Log::new(Box::new(drop)));
        assert_eq!(tiles.iter().map(|tile| (&*tile.name, tile.reaches.addresses().collect::<Vec<_>>())).collect::<Vec<_>>(), [("lamp", vec![("lamp", "192.168.1.20")])]);
        let why: Vec<_> = declared.iter().map(|(tile, script)| (&**tile, script.as_ref().unwrap_err().as_str())).collect();
        assert!(matches!(why[..], [("far", far), ("named", named)] if far.contains("not inside the ranges of a home") && named.contains("names are not taken")), "{why:?}");
    }
}
