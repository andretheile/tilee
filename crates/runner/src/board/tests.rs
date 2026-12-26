//! What goes to the hub of a board, against a hub that takes everything.

use std::future::ready;
use std::sync::atomic::{AtomicBool, Ordering};

use serde_json::{Value, json};
use tilee_stand_ins::{Asked, Reply, Web};
use tokio::sync::mpsc::unbounded_channel;

use super::*;
use crate::callers::Callers;
use crate::hub::Hub;
use crate::repo::tests::{Workspace, held};
use crate::reports::Report;

pub struct Stand {
    pub workspace: Workspace,
    pub board: Board,
    hub: Hub,
    pub web: Web,
    /// Whether the hub is one from before there were looks of a person's own.
    is_old: Arc<AtomicBool>,
    /// The requests before were looked at.
    seen: usize,
}

impl Stand {
    pub async fn new() -> Self {
        let is_old = Arc::new(AtomicBool::new(false));
        let was_told = Arc::clone(&is_old);
        let answer = move |asked: Asked| {
            let has = match (asked.method.as_str(), asked.path.as_str()) {
                ("PUT", _) if was_told.load(Ordering::Relaxed) && String::from_utf8_lossy(&asked.body).contains("looks/") => {
                    let refusal = json!({ "error": { "code": "invalid_path", "message": "" } }).to_string();
                    return ready(Reply::Answer { status: 400, headers: Vec::new(), body: refusal.into() });
                }
                ("GET", "/api/workspace/sites") => json!({ "draft": { "gone": "a" }, "published": { "gone": "a" } }),
                ("GET", "/api/workspace/tile-runs") => json!({ "tiles": {} }),
                _ => json!({}),
            };
            ready(Reply::ok(has.to_string()))
        };
        let (web, hub) = crate::hub::tests::hub(answer).await;
        let workspace = Workspace::new();
        workspace.prepare(None).await;
        let log = Log::new(Box::new(drop));
        let reports = Reports::new(log.clone());
        let secrets = Secrets::open(workspace.path("../secrets.json"), unbounded_channel().0, reports.clone(), log.clone()).unwrap();
        let scripts = crate::scripts::tests::scripts(&workspace, Callers::default(), secrets.clone(), &hub, reports.clone());
        let projects = crate::projects::tests::none(&workspace.repository, &secrets, &hub);
        let parts = Parts { repository: Arc::clone(&workspace.repository), secrets, scripts, projects, reports, hub: hub.clone(), log };
        let board = Board::new(parts, Awaited::new(None, None));
        Self { workspace, board, hub, web, is_old, seen: 0 }
    }

    /// The board goes to the hub whenever it changes, as whoever changes it waits for.
    pub fn goes_up(&self) {
        let mut reporter = Reporter::new(self.board.reports.clone(), self.hub.clone());
        reporter.add(Kind::Published, Shown::published(self.board.clone()));
        tokio::spawn(reporter.send());
    }

    /// Sends a report, and gives what the hub was asked to change.
    async fn send(&mut self, report: &mut impl Report) -> Vec<(String, Value)> {
        self.send_as(report, false).await
    }

    async fn send_as(&mut self, report: &mut impl Report, anew: bool) -> Vec<(String, Value)> {
        report.send(&self.hub, anew).await.unwrap();
        let asked = self.web.asked().split_off(self.seen);
        self.seen += asked.len();
        let changes = asked.into_iter().filter(|asked| asked.method != "GET").map(|asked| {
            let line = asked.body.split(|&byte| byte == b'\n').next().unwrap_or_default();
            (format!("{} {}", asked.method, asked.path.trim_start_matches("/api/workspace/")), serde_json::from_slice(line).unwrap_or_default())
        });
        changes.collect()
    }

    fn head(&self) -> Value {
        self.workspace.git(&["rev-parse", "HEAD"]).trim().into()
    }

    fn tile(&self, name: &str, manifest: &Value) {
        self.workspace.write(&format!("widgets/{name}/widget.json"), &manifest.to_string());
        self.workspace.write(&format!("widgets/{name}/index.html"), "<p>");
    }
}

/// The names of the requests alone.
fn asked(changes: &[(String, Value)]) -> Vec<&str> {
    changes.iter().map(|(asked, _)| asked.as_str()).collect()
}

#[tokio::test]
async fn a_view_goes_when_it_is_another() {
    let mut stand = Stand::new().await;
    let (mut draft, mut published) = (Shown::draft(stand.board.clone()), Shown::published(stand.board.clone()));
    assert_eq!(asked(&stand.send(&mut draft).await), ["PUT snapshot/draft"]);
    assert_eq!(asked(&stand.send(&mut published).await), ["PUT snapshot/published"]);
    assert_eq!((stand.send(&mut draft).await, stand.send(&mut published).await), (vec![], vec![]));

    stand.tile("clock", &json!({ "title": "Clock" }));
    stand.workspace.write("widgets/clock/notes.txt", "never sent");
    stand.workspace.write("playbooks/clock.md", "# Clock\n");
    stand.workspace.write("playbooks/nothing.md", "of no tile");
    let sent = stand.send(&mut draft).await;
    let files: Vec<_> = sent[0].1["files"].as_object().unwrap().keys().filter(|path| path.contains("clock") || path.contains("nothing")).cloned().collect();
    assert_eq!(files, ["widgets/clock/widget.json", "widgets/clock/index.html", "playbooks/clock.md"]);
    assert_eq!(stand.send(&mut published).await, []);
    stand.workspace.commit("Clock");
    let sent = stand.send(&mut published).await;
    assert_eq!((&sent[0].1["commit"], sent[0].1["files"].get("playbooks/clock.md")), (&stand.head(), None));
}

/// It would refuse all of the board because of a look, and nobody would see what changes any more.
#[tokio::test]
async fn a_hub_that_knows_no_looks_gets_the_board_without_them() {
    let mut stand = Stand::new().await;
    let (mut draft, mut published) = (Shown::draft(stand.board.clone()), Shown::published(stand.board.clone()));
    let looks = |sent: &[(String, Value)]| sent.iter().map(|(_, body)| body["files"].get("looks/cookbook.json").is_some()).collect::<Vec<_>>();
    stand.is_old.store(true, Ordering::Relaxed);
    stand.workspace.write("looks/cookbook.json", "{}");
    stand.workspace.commit("A look");
    assert_eq!(looks(&stand.send(&mut draft).await), [true, false]);
    // It is asked once, for both views.
    assert_eq!(looks(&stand.send(&mut published).await), [false]);
    assert_eq!((stand.send(&mut draft).await, stand.send(&mut published).await), (vec![], vec![]));
    // After the next connection it may be another hub.
    assert_eq!(looks(&stand.send_as(&mut draft, true).await), [true, false]);
    stand.is_old.store(false, Ordering::Relaxed);
    assert_eq!((looks(&stand.send_as(&mut draft, true).await), looks(&stand.send_as(&mut published, true).await)), (vec![true], vec![true]));
}

#[tokio::test]
async fn after_a_hand_over_the_commit_that_took_it_goes_first() {
    let mut stand = Stand::new().await;
    let page = |text: &str| json!({ "widgets/a/widget.json": "{\"title\":\"A\"}", "widgets/a/index.html": text });
    let held = held('a', page("the hub's")).await;
    let taken = stand.workspace.repository.turn().await.take_over(&held).await.unwrap();
    let at_first = stand.head();
    stand.board.awaited = Arc::new(Awaited::new(Some(held), taken));
    stand.workspace.write("widgets/a/index.html", "newer");
    stand.workspace.commit("Newer");
    let mut published = Shown::published(stand.board.clone());
    let first = stand.send(&mut published).await;
    assert_eq!((&first[0].1["commit"], &first[0].1["files"]["widgets/a/index.html"]), (&at_first, &json!("the hub's")));
    assert_eq!(first[0].1.get("notTaken"), None);
    let then = stand.send(&mut published).await;
    assert_eq!((&then[0].1["commit"], &then[0].1["files"]["widgets/a/index.html"]), (&stand.head(), &json!("newer")));
}

#[tokio::test]
async fn a_tile_that_runs_elsewhere_goes_once_the_hub_shows_its_commit() {
    let mut stand = Stand::new().await;
    let (mut published, mut elsewhere) = (Shown::published(stand.board.clone()), elsewhere::Elsewhere::new(stand.board.clone()));
    assert_eq!(stand.send(&mut elsewhere).await, []);
    stand.send(&mut published).await;
    stand
        .tile("plug", &json!({ "title": "Plug", "refresh": { "command": "./refresh.sh", "every": "5m" }, "runsAt": "home", "reaches": [{ "name": "plug", "label": "The plug" }] }));
    stand.workspace.write("widgets/plug/refresh.sh", "date\n");
    stand.workspace.commit("Plug");
    // Everybody still sees the commit before, and the hub would refuse the tile.
    assert_eq!(stand.send(&mut elsewhere).await, []);
    stand.send(&mut published).await;
    let sent = stand.send(&mut elsewhere).await;
    let paths: Vec<_> = sent[0].1["files"].as_array().unwrap().iter().map(|file| file["path"].clone()).collect();
    assert_eq!((asked(&sent), &sent[0].1["commit"], paths), (vec!["PUT tile-runs/plug"], &stand.head(), vec![json!("refresh.sh"), json!("widget.json")]));
    assert_eq!(stand.send(&mut elsewhere).await, []);
    stand.workspace.git(&["rm", "--quiet", "-r", "widgets/plug"]);
    stand.workspace.commit("No plug");
    stand.send(&mut published).await;
    assert_eq!(asked(&stand.send(&mut elsewhere).await), ["DELETE tile-runs/plug"]);
}

#[tokio::test]
async fn a_site_that_breaks_a_rule_stays_as_it_was_for_others() {
    let mut stand = Stand::new().await;
    let mut sites = sites::Sites::new(stand.board.clone());
    stand.workspace.write("sites/blog/site.json", r#"{"version":1,"title":"Blog"}"#);
    stand.workspace.write("sites/blog/index.html", "<h1>");
    assert_eq!(asked(&stand.send(&mut sites).await), ["PUT sites/draft/blog", "DELETE sites/draft/gone", "DELETE sites/published/gone"]);
    stand.workspace.commit("Blog");
    let sent = stand.send(&mut sites).await;
    assert_eq!((asked(&sent), &sent[0].1["files"]), (vec!["PUT sites/published/blog"], &json!([{ "path": "index.html", "size": 4 }])));
    assert_eq!(stand.send(&mut sites).await, []);

    stand.workspace.write("sites/blog/film.mp4", "");
    stand.workspace.write("sites/Not a name/index.html", "");
    stand.workspace.commit("A film");
    assert_eq!(asked(&stand.send(&mut sites).await), ["DELETE sites/draft/blog"]);
    let problems: Vec<_> = stand.board.unsent.list().into_iter().map(|problem| (problem.file, problem.message.split([':', '(']).next().unwrap().trim().to_owned())).collect();
    let withheld = format!("Commit {} was not published for this site because of this file", &stand.head().as_str().unwrap()[..7]);
    let both = ["Not uploaded".to_owned(), withheld].map(|why| ["sites/Not a name", "sites/blog/film.mp4"].map(|file| (file.to_owned(), why.clone())));
    assert_eq!(problems, both.concat());
    stand.workspace.git(&["rm", "--quiet", "-r", "sites"]);
    stand.workspace.commit("No sites");
    assert_eq!(asked(&stand.send(&mut sites).await), ["DELETE sites/published/blog"]);
}

#[tokio::test]
async fn the_history_has_each_tiles_versions_and_those_that_are_gone() {
    let mut stand = Stand::new().await;
    let mut history = history::History::new(stand.board.clone());
    stand.tile("clock", &json!({ "title": "Clock", "dataVersion": 3 }));
    stand.workspace.commit("Clock");
    let with = stand.head();
    stand.workspace.git(&["rm", "--quiet", "-r", "widgets/clock"]);
    stand.workspace.commit("No clock");
    let sent = stand.send(&mut history).await;
    let body = &sent[0].1;
    assert_eq!((asked(&sent), &body["head"], &body["commits"][0]["widgets"]), (vec!["PUT history"], &stand.head(), &json!(["clock"])));
    let versions: Vec<_> = body["widgets"]["clock"].as_array().unwrap().iter().map(|version| [&version["message"], &version["sha"], &version["dataVersion"]]).collect();
    assert_eq!(versions, [[&json!("No clock"), &stand.head(), &Value::Null], [&json!("Clock"), &with, &json!(3)]]);
    assert_eq!(body["removedWidgets"], json!({ "clock": { "removed": stand.head(), "title": "Clock" } }));
    assert_eq!(stand.send(&mut history).await, []);
}
