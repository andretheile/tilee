//! The scripts of a hub whose way out leads to a stand-in for the two code hosts.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tempfile::TempDir;
use tilee_kit::{Clock, Deleting, Log, Suspended, Tuning};
use tilee_net::{Lookup, Parts, Reach};
use tilee_rules::hash::Sha256;
use tilee_stand_ins::{Certificate, Reply, Web};
use tokio::sync::Semaphore;

use super::*;

const CHART: &str = "/npm/chart.js@4.4.1/dist/chart.umd.min.js";
const D3: &str = "/npm/d3@7.9.0/+esm";
const D3_ARRAY: &str = "/npm/d3-array@3.2.4/+esm";
const THREE: &str = "/ajax/libs/three.js/r128/three.min.js";

/// What the hosts say at a path. They have no other files.
#[derive(Clone)]
enum Says {
    Script(String),
    Status(u16),
    /// The script, once it is let go.
    Late(Arc<Semaphore>, String),
}

struct Hub {
    kit: Arc<Kit>,
    scripts: Scripts,
    web: Web,
    hosts: Arc<Mutex<HashMap<String, Says>>>,
    log: Arc<Mutex<Vec<String>>>,
    data: TempDir,
}

/// A hub with the accounts `anna` and `ben`.
async fn hub() -> Hub {
    hub_within(Bounds::default()).await
}

async fn hub_within(bounds: Bounds) -> Hub {
    hub_with("hub", bounds).await
}

async fn hub_with(libraries: &str, bounds: Bounds) -> Hub {
    let certificate = Certificate::of(&["cdn.jsdelivr.net", "cdnjs.cloudflare.com"]);
    let files = [(CHART, "window.Chart = {};"), (D3, "export * from \"/npm/d3-array@3.2.4/+esm\";"), (D3_ARRAY, "export const sum = 1;"), (THREE, "window.THREE = {};")];
    let hosts = Arc::new(Mutex::new(files.into_iter().map(|(path, script)| (path.to_owned(), Says::Script(script.to_owned()))).collect::<HashMap<_, _>>()));
    let all = Arc::clone(&hosts);
    let web = Web::start(Some(&certificate), move |asked| {
        let says = all.lock().unwrap().get(&asked.path).cloned();
        async move {
            match says {
                None => Reply::status(404),
                Some(Says::Status(status)) => Reply::status(status).with("location", "https://cdn.jsdelivr.net/elsewhere.js"),
                Some(Says::Script(script)) => Reply::ok(script),
                Some(Says::Late(gate, script)) => {
                    gate.acquire().await.unwrap().forget();
                    Reply::ok(script)
                }
            }
        }
    })
    .await;
    let address = web.address;
    let lookup = Lookup::new(move |_, port| async move { if port == 443 { Ok(vec![address]) } else { Err(std::io::ErrorKind::NotFound.into()) } });
    let net = Net::new(Parts { reach: Reach::only(|address| address.is_loopback()), lookup, authorities: vec![certificate.pem()], ..Parts::default() }).unwrap();

    let data = tempfile::tempdir().unwrap();
    let env: Env =
        [("MODE", "server"), ("DATA_DIR", data.path().to_str().unwrap()), ("PUBLIC_ORIGIN", "https://tilee.example"), ("TILE_LIBRARIES", libraries)].into_iter().collect();
    let log = Arc::new(Mutex::new(Vec::new()));
    let lines = Arc::clone(&log);
    let tuning = Tuning::trial(HashMap::new(), HashMap::new(), HashMap::new());
    let kit = Kit::open(&env, tuning, Clock::new(), Log::new(Box::new(move |line| lines.lock().unwrap().push(line)))).unwrap();
    let scripts = Scripts::within(bounds, &kit, &env, net).unwrap();
    let hub = Hub { kit, scripts, web, hosts, log, data };
    hub.joins("anna").await;
    hub.joins("ben").await;
    hub
}

/// A page that loads each of these.
fn page(paths: &[&str]) -> String {
    let script = |path: &&str| {
        let host = if path.starts_with("/ajax") { "cdnjs.cloudflare.com" } else { "cdn.jsdelivr.net" };
        format!("<script src=\"https://{host}{path}\"></script>\n")
    };
    paths.iter().map(script).collect()
}

fn tile(name: &str) -> TileName {
    name.try_into().unwrap()
}

impl Hub {
    async fn joins(&self, account: &'static str) {
        let sql = "INSERT INTO users (id, handle, name, password, created_at) VALUES (?1, ?1, ?1, '', '2026-01-01T00:00:00.000Z')";
        self.sql(sql, account).await;
    }

    async fn sql(&self, sql: &'static str, value: &'static str) {
        self.kit.change_all(move |all| Ok(all.db().execute(sql, [value])?)).await.unwrap();
    }

    async fn blocks(&self, path: &'static str, known: Option<Sha256>) -> Answer<Block> {
        let kit = Arc::clone(&self.kit);
        self.kit.change_all(move |all| block(&kit, all, path, known.as_ref())).await
    }

    async fn unblocks(&self, path: &'static str) -> Vec<String> {
        self.kit.change_all(move |all| unblock(all, path)).await.unwrap()
    }

    /// Stores a page of an account as its only one, waits for what is fetched for it, and says what it is then missing.
    async fn stores(&self, account: &str, page: &str) -> Vec<String> {
        let todo = tile("todo");
        self.scripts.board(account, View::Draft, [(&todo, page)]).await.unwrap();
        self.kit.work.settled().await;
        self.problems(account, page).await
    }

    /// The problems of a page, the errors with a mark.
    async fn problems(&self, account: &str, page: &str) -> Vec<String> {
        let todo = tile("todo");
        let problems = self.scripts.board(account, View::Draft, [(&todo, page)]).await.unwrap();
        assert!(problems.iter().all(|problem| problem.tile == todo && problem.said.said.is_some()));
        problems.into_iter().map(|problem| format!("{}{}", if problem.is_error { "! " } else { "" }, problem.said.text)).collect()
    }

    async fn shows(&self, viewer: &str, page: &str) -> bool {
        let held = self.scripts.shown(viewer, page).await.unwrap();
        self.kit.work.settled().await;
        held
    }

    /// The script at a path as it would be served.
    async fn serves(&self, path: &str) -> Option<String> {
        match self.scripts.find(path).await.unwrap() {
            Found::Script(script) => {
                let bytes = std::fs::read(&script.file).unwrap();
                assert_eq!((bytes.len() as i64, tilee_rules::hash::sha256(&bytes)), (script.bytes, script.sha256));
                Some(String::from_utf8(bytes).unwrap())
            }
            Found::Nothing => None,
            Found::Busy => panic!("nobody waits"),
        }
    }

    /// How many of these paths are there.
    async fn has(&self, paths: &[&str]) -> usize {
        let mut count = 0;
        for path in paths {
            count += usize::from(self.serves(path).await.is_some());
        }
        count
    }

    async fn round(&self) {
        assert!(self.kit.work.round("libraries").await);
        self.kit.work.settled().await;
        let log = self.log.lock().unwrap();
        assert!(!log.iter().any(|line| line.contains("round-failed")), "{log:?}");
    }

    fn hours_pass(&self, hours: i64) {
        self.kit.clock.move_by(hours * 3_600_000);
    }

    fn say(&self, path: &str, says: Says) {
        self.hosts.lock().unwrap().insert(path.to_owned(), says);
    }

    /// The paths that were asked for, in order.
    fn asked(&self) -> Vec<String> {
        self.web.asked().into_iter().map(|asked| asked.path).collect()
    }

    fn files(&self) -> usize {
        tilee_disk::names(&self.data.path().join("tile-libraries")).unwrap().len()
    }
}

#[tokio::test]
async fn what_a_stored_page_names_is_fetched_once_with_what_it_loads_in_turn_and_served() {
    let hub = hub().await;
    let all = page(&[CHART, D3, THREE]);
    assert_eq!(hub.stores("anna", &all).await, [] as [String; 0]);
    let mut asked = hub.asked();
    asked.sort();
    assert_eq!(asked, [THREE, CHART, D3_ARRAY, D3]);
    assert_eq!(hub.serves(CHART).await.as_deref(), Some("window.Chart = {};"));
    assert_eq!(hub.serves(D3_ARRAY).await.as_deref(), Some("export const sum = 1;"));

    // Of whom it is, the hosts learn nothing.
    for asked in hub.web.asked() {
        let mut names: Vec<_> = asked.headers.iter().map(|(name, _)| &**name).collect();
        names.sort_unstable();
        assert_eq!(names, ["accept", "accept-encoding", "connection", "host", "user-agent"]);
        let host = if asked.path == THREE { "cdnjs.cloudflare.com" } else { "cdn.jsdelivr.net" };
        assert_eq!((asked.header("user-agent"), asked.header("host")), (Some("Tilee-libraries/1"), Some(host)));
    }

    // Nothing is fetched again, for the same account or another.
    hub.stores("anna", &all).await;
    hub.stores("ben", &all).await;
    hub.shows("ben", &all).await;
    assert_eq!(hub.asked().len(), 4);
}

#[tokio::test]
async fn what_the_hub_brings_along_is_there_without_the_hosts() {
    let hub = hub().await;
    hub.hosts.lock().unwrap().clear();
    let (brought, other) = ("/npm/chart.js@4.5.1/dist/chart.umd.min.js", "/npm/chart.js@4.5.0/dist/chart.umd.min.js");
    assert_eq!(hub.stores("anna", &page(&[brought])).await, [] as [String; 0]);
    assert!(hub.serves(brought).await.is_some_and(|script| script.contains("Chart.js v4.5.1")));
    assert_eq!(hub.asked(), [] as [String; 0]);
    assert_eq!(hub.stores("anna", &page(&[brought, other])).await.len(), 1);
}

#[tokio::test]
async fn a_request_waits_for_a_script_that_is_being_fetched_and_only_so_many_do() {
    let hub = hub_within(Bounds { readers: 1, ..Bounds::default() }).await;
    let gate = Arc::new(Semaphore::new(0));
    hub.say(CHART, Says::Late(Arc::clone(&gate), "late".into()));
    hub.scripts.board("anna", View::Draft, [(&tile("todo"), &*page(&[CHART]))]).await.unwrap();
    let first = tokio::spawn({
        let scripts = hub.scripts.clone();
        async move { scripts.find(CHART).await.unwrap() }
    });
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(!first.is_finished());
    assert_eq!(hub.scripts.find(CHART).await.unwrap(), Found::Busy);
    gate.add_permits(1);
    assert!(matches!(first.await.unwrap(), Found::Script(script) if script.bytes == 4));
}

#[tokio::test]
async fn no_request_has_anything_fetched() {
    let hub = hub().await;
    for path in [CHART, "/npm/../../etc/passwd", "/npm/chart.js", "", "/w/anna/todo/"] {
        assert_eq!(hub.scripts.find(path).await.unwrap(), Found::Nothing);
    }
    // Neither when it could not be had before.
    hub.say(CHART, Says::Status(503));
    hub.stores("anna", &page(&[CHART])).await;
    hub.hours_pass(48);
    assert_eq!(hub.serves(CHART).await, None);
    hub.kit.work.settled().await;
    assert_eq!(hub.asked(), [CHART]);
}

#[tokio::test]
async fn a_page_is_told_what_could_not_be_had_and_it_is_tried_again_after_a_while() {
    let hub = hub_within(Bounds { script: 20, ..Bounds::default() }).await;
    let large = "/npm/large@1.0.0/x.js";
    let (moved, gone, away) = ("/npm/moved@1.0.0/x.js", "/npm/gone@1.0.0/x.js", "/npm/away@1.0.0/x.js");
    hub.say(large, Says::Script("x".repeat(21)));
    hub.say(moved, Says::Status(302));
    hub.say(away, Says::Status(500));
    hub.say(D3, Says::Script("import'./other.js';".into()));
    let all = page(&[CHART, moved, gone, away, D3, large]);
    let missing = |path: &str, why: &str| format!("https://cdn.jsdelivr.net{path} could not be had from its code host, so the tile is shown without it: {why}");
    let told = [
        "! ".to_owned() + &missing(moved, "the code host sent it elsewhere"),
        "! ".to_owned() + &missing(gone, "the code host has no such file"),
        missing(away, "the code host could not be reached; the server tries again later"),
        "! ".to_owned() + &missing(large, "it is larger than 0 MB"),
    ];
    // What is named within the module `/npm/d3@7.9.0/+esm` is `/npm/d3@7.9.0/other.js`.
    let part = format!("! /npm/d3@7.9.0/other.js, which https://cdn.jsdelivr.net{D3} loads, could not be had from its code host: the code host has no such file");
    let expected = [&told[..3], &[part], &told[3..]].concat();
    assert_eq!(hub.stores("anna", &all).await, expected);
    assert_eq!(hub.asked().len(), 7);

    // The one that was away after a quarter of an hour, the missing ones after an hour, the others the next day.
    hub.say(away, Says::Script("back".into()));
    hub.kit.clock.move_by(16 * 60_000);
    hub.round().await;
    assert_eq!((hub.asked().split_off(7), hub.serves(away).await.as_deref()), (vec![away.to_owned()], Some("back")));
    hub.hours_pass(1);
    hub.round().await;
    let mut asked = hub.asked().split_off(8);
    asked.sort();
    assert_eq!(asked, ["/npm/d3@7.9.0/other.js", gone]);
    hub.hours_pass(23);
    hub.round().await;
    assert_eq!(hub.asked().len(), 7 + 1 + 2 + 4);
}

#[tokio::test]
async fn a_page_is_told_which_addresses_are_not_served() {
    let hub = hub().await;
    let page = format!(
        "{}<link href=\"https://cdn.jsdelivr.net/npm/x@1.0.0/x.css\"><script>import('https://cdn.jsdelivr.net/npm/${{name}}/x.js'); fetch('https:' + 'cdn.jsdelivr.net/')</script>",
        page(&["/npm/chart.js"])
    );
    let told = hub.stores("anna", &page).await;
    let begins = [
        "! https://cdn.jsdelivr.net/npm/chart.js is not given to the tile: it names no exact version",
        "https://cdn.jsdelivr.net/npm/x@1.0.0/x.css is not given to the tile: only scripts",
        "! https://cdn.jsdelivr.net/npm/$ is not given to the tile: it is put together",
        "cdn.jsdelivr.net stands in the page without https://",
    ];
    assert_eq!(told.len(), begins.len(), "{told:#?}");
    assert!(told.iter().zip(begins).all(|(told, begins)| told.starts_with(begins)), "{told:#?}");
    assert_eq!(hub.asked(), [] as [&str; 0]);

    // Of one page ten are told.
    let many: Vec<_> = (0..20).map(|at| format!("/npm/p{at}")).collect();
    let many = super::tests::page(&many.iter().map(|path| &**path).collect::<Vec<_>>());
    assert_eq!(hub.stores("anna", &many).await.len(), 10);
}

#[tokio::test]
async fn what_nobody_names_any_more_goes_after_an_hour() {
    let hub = hub().await;
    hub.stores("anna", &page(&[CHART, D3])).await;
    hub.shows("ben", &page(&[THREE])).await;
    std::fs::write(hub.data.path().join("tile-libraries/.fetched-by-a-hub-that-broke-off"), "x").unwrap();
    hub.stores("anna", &page(&[CHART])).await;
    hub.round().await;
    assert_eq!((hub.has(&[CHART, D3, D3_ARRAY, THREE]).await, hub.files()), (4, 5));
    hub.hours_pass(2);
    hub.round().await;
    assert_eq!((hub.has(&[CHART, THREE]).await, hub.files()), (2, 2));

    // What somebody was shown, a week after that. A page that they look at again is remembered from then on.
    hub.hours_pass(6 * 24);
    hub.shows("ben", &page(&[THREE])).await;
    hub.hours_pass(6 * 24);
    hub.round().await;
    assert_eq!(hub.has(&[CHART, THREE]).await, 2);
    hub.hours_pass(2 * 24);
    hub.round().await;
    assert_eq!((hub.has(&[CHART]).await, hub.has(&[THREE]).await, hub.files()), (1, 0, 1));
}

#[tokio::test]
async fn what_somebody_names_while_a_round_goes_on_does_not_go_with_it() {
    let hub = hub().await;
    let keeper = &hub.scripts.keeper;
    hub.stores("anna", &page(&[D3, THREE])).await;
    hub.stores("anna", "").await;
    hub.hours_pass(2);
    let marks = round::Marks::of(keeper);
    hub.stores("ben", &page(&[D3])).await;
    assert_eq!(round::drop_scripts(keeper, hub.kit.clock.now(), HashSet::new()).await.unwrap(), 1);
    drop(marks);
    assert_eq!((hub.has(&[D3, D3_ARRAY]).await, hub.has(&[THREE]).await), (2, 0));
}

#[tokio::test]
async fn what_a_suspended_account_names_goes_also_when_its_board_is_read_while_the_round_goes_on() {
    let hub = hub().await;
    let keeper = &hub.scripts.keeper;
    hub.stores("anna", &page(&[D3])).await;
    hub.sql("UPDATE users SET suspended_at = '2026-01-01T00:00:00.000Z' WHERE id = ?", "anna").await;
    hub.hours_pass(2);
    let marks = round::Marks::of(keeper);
    hub.stores("anna", &page(&[D3])).await;
    assert_eq!(round::drop_scripts(keeper, hub.kit.clock.now(), HashSet::new()).await.unwrap(), 2);
    drop(marks);
}

#[tokio::test]
async fn what_only_a_suspended_or_deleted_account_names_goes_at_once() {
    let hub = hub().await;
    let all = page(&[CHART, D3]);
    hub.stores("anna", &all).await;
    hub.stores("ben", &page(&[CHART])).await;
    hub.sql("UPDATE users SET suspended_at = '2026-01-01T00:00:00.000Z' WHERE id = ?", "anna").await;
    hub.kit.clock.move_by(1000);
    hub.kit.tell(&Suspended { account: "anna".into() });
    hub.round().await;
    assert_eq!((hub.has(&[CHART]).await, hub.has(&[D3, D3_ARRAY]).await), (1, 0));

    // Nothing is fetched for her, until she is back.
    assert_eq!(hub.stores("anna", &all).await, [] as [&str; 0]);
    hub.round().await;
    assert_eq!(hub.asked().len(), 3);
    hub.sql("UPDATE users SET suspended_at = NULL WHERE id = ?", "anna").await;
    hub.round().await;
    assert_eq!((hub.asked().len(), hub.has(&[D3, D3_ARRAY]).await), (5, 2));

    hub.sql("INSERT INTO account_deletions (user_id, handle, kind, workspace, by_whom, started_at, step, step_at) VALUES (?1, ?1, 'person', 'hub', 'person', '', '', '')", "ben")
        .await;
    hub.stores("anna", &page(&[D3])).await;
    hub.kit.clock.move_by(1000);
    hub.kit.tell(&Deleting { account: "ben".into() });
    hub.round().await;
    assert_eq!((hub.has(&[CHART]).await, hub.has(&[D3, D3_ARRAY]).await), (0, 2));
    // With the account go its names, and nothing stands in the way of that.
    hub.sql("DELETE FROM users WHERE id = ?", "ben").await;
    hub.round().await;
}

#[tokio::test]
async fn what_was_sent_for_is_let_go_when_the_account_goes() {
    let hub = hub().await;
    let gate = Arc::new(Semaphore::new(0));
    let paths: Vec<_> = (0..6).map(|at| format!("/npm/p{at}@1.0.0/x.js")).collect();
    for path in &paths {
        hub.say(path, Says::Late(Arc::clone(&gate), "late".into()));
    }
    let paths: Vec<_> = paths.iter().map(|path| &**path).collect();
    hub.scripts.board("anna", View::Draft, [(&tile("todo"), &*page(&paths))]).await.unwrap();
    while hub.asked().len() < 4 {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    hub.sql("DELETE FROM users WHERE id = ?", "anna").await;
    gate.add_permits(6);
    hub.kit.work.settled().await;
    assert_eq!((hub.asked().len(), hub.has(&paths).await), (4, 4));
}

#[tokio::test]
async fn an_account_has_so_much_and_so_much_in_a_day() {
    let few = |kept, today| Bounds { own: Stock { kept, today }, ..Bounds::default() };
    let (much, two) = (Amount { scripts: 100, bytes: 1000 }, Amount { scripts: 2, bytes: 1000 });
    let held = |path: &str, why: &str| format!("https://cdn.jsdelivr.net{path} is not fetched for now, so the tile is shown without it: {why}");
    let names = page(&[CHART, D3_ARRAY, THREE]);

    let hub = hub_within(few(two, much)).await;
    assert_eq!(hub.stores("anna", &names).await, [held(D3_ARRAY, "this account's tiles already name as much as the server keeps for one account (0 MB)")]);
    assert_eq!(hub.asked().len(), 2);
    // Another account has room of its own.
    assert_eq!(hub.stores("ben", &page(&[D3_ARRAY])).await, [] as [&str; 0]);

    // By their bytes: the first two were sent for before anybody knew what they weigh, and the third is let go.
    let hub = hub_within(few(Amount { scripts: 100, bytes: 1 }, much)).await;
    assert_eq!(hub.stores("anna", &page(&[CHART])).await, [] as [&str; 0]);
    assert_eq!(hub.stores("anna", &names).await.len(), 2);
    assert_eq!(hub.asked(), [CHART]);

    let hub = hub_within(few(much, two)).await;
    let why = "this account's tiles had as much fetched today as a day allows; the server goes on tomorrow";
    assert_eq!(hub.stores("anna", &names).await, [held(D3_ARRAY, why)]);
    hub.round().await;
    assert_eq!(hub.asked().len(), 2);
    hub.hours_pass(24);
    hub.round().await;
    assert_eq!((hub.asked().len(), hub.problems("anna", &names).await.len()), (3, 0));
}

#[tokio::test]
async fn the_hub_has_so_much_and_so_much_in_a_day() {
    let much = Amount { scripts: 100, bytes: 100_000 };
    let one = Amount { scripts: 1, bytes: 100_000 };
    for (kept, today, why) in
        [(one, much, "the server keeps as much of tiles' libraries as it may"), (much, one, "the server fetched as much today as it does in a day; it goes on tomorrow")]
    {
        let hub = hub_within(Bounds { hub: Stock { kept, today }, ..Bounds::default() }).await;
        hub.stores("anna", &page(&[CHART])).await;
        let told = hub.stores("ben", &page(&[THREE])).await;
        assert!(told.len() == 1 && told[0].ends_with(why), "{told:?}");
        assert!(hub.shows("ben", &page(&[D3])).await);
        // That an account goes gives nothing of the day back.
        hub.sql("DELETE FROM users WHERE id = ?", "anna").await;
        assert_eq!(hub.stores("ben", &page(&[D3_ARRAY])).await.len(), 1);
        assert_eq!(hub.asked(), [CHART]);
    }
}

#[tokio::test]
async fn what_somebody_is_shown_never_costs_their_own_tiles() {
    let two = Stock { kept: Amount { scripts: 2, bytes: 1000 }, today: Amount { scripts: 2, bytes: 1000 } };
    let hub = hub_within(Bounds { own: two, shown: two, shown_names: 3, ..Bounds::default() }).await;
    assert!(!hub.shows("ben", &page(&[CHART, D3_ARRAY])).await);
    // More is not fetched for it, and the preview says so; one that needs nothing more is whole.
    assert!(hub.shows("ben", &page(&[THREE])).await);
    assert!(!hub.shows("ben", &page(&[CHART])).await);
    assert!(!hub.shows("ben", "<p>no script</p>").await);
    assert_eq!(hub.stores("ben", &page(&[THREE])).await, [] as [&str; 0]);
    assert!(!hub.shows("ben", &page(&[THREE])).await);
    assert_eq!(hub.asked(), [CHART, D3_ARRAY, THREE]);

    let report = report(&hub.kit, 10).await.unwrap();
    let [holder] = &report.holders[..] else { panic!("ben alone holds something") };
    assert_eq!((&*holder.account, holder.own.kept.scripts, holder.shown.kept.scripts, holder.own.is_more, holder.shown.is_more), ("ben", 1, 3, false, false));
    let [fetcher] = &report.fetchers[..] else { panic!("for ben alone something was fetched") };
    assert_eq!((&*fetcher.account, fetcher.own.scripts, fetcher.shown.scripts), ("ben", 1, 2));
    assert_eq!((report.hub.kept.scripts, report.hub.today.scripts), (3, 3));
}

#[tokio::test]
async fn one_script_loads_fifty_others_at_most() {
    let hub = hub().await;
    let many: String = (0..60).map(|at| format!("import'/npm/p{at}@1.0.0/x.js';")).collect();
    hub.say(D3, Says::Script(many));
    for at in 0..60 {
        hub.say(&format!("/npm/p{at}@1.0.0/x.js"), Says::Script(at.to_string()));
    }
    let told = hub.stores("anna", &page(&[D3])).await;
    assert_eq!(told, [format!("https://cdn.jsdelivr.net{D3} loads more scripts in turn than the server follows for one script (50 at most), so the tile goes without the rest")]);
    assert_eq!(hub.asked().len(), 51);

    // One that was kept long ago has some of them in a text of its own, and one was being fetched when the hub stopped.
    let hub = self::hub().await;
    hub.stores("anna", &page(&[CHART])).await;
    hub.sql("UPDATE tile_library_files SET parts_left = '/npm/d3-array@3.2.4/+esm' || char(10) || ? WHERE state = 'kept'", THREE).await;
    hub.sql("INSERT INTO tile_library_files (path, state, bytes, sha256, reason, at, retry_at) VALUES (?, 'fetching', 0, '', '', 0, 9999999999999)", THREE).await;
    hub.round().await;
    assert_eq!(hub.has(&[CHART, D3_ARRAY, THREE]).await, 3);
}

#[tokio::test]
async fn what_an_administrator_takes_down_goes_with_its_bytes_and_comes_back_under_no_path() {
    let hub = hub().await;
    let (same, later) = ("/npm/chart.js@4.4.1/dist/chart.umd.js", "/npm/chart.js@4.4.1");
    for path in [same, later] {
        hub.say(path, Says::Script("window.Chart = {};".into()));
    }
    hub.stores("anna", &page(&[CHART, same, D3])).await;
    assert_eq!((hub.has(&[CHART, same]).await, hub.files()), (2, 3));
    let blocked = hub.blocks(CHART, None).await.unwrap();
    let sha256 = Sha256::of("window.Chart = {};");
    assert_eq!(blocked, Block { was_kept: true, sha256: Some(sha256.clone()), also: vec![same.to_owned()] });
    assert_eq!((hub.has(&[CHART, same]).await, hub.files()), (0, 2));
    let told = |path| format!("! https://cdn.jsdelivr.net{path} was taken down by this server's operator, so the tile is shown without it");
    assert_eq!(hub.problems("anna", &page(&[CHART, D3])).await, [told(CHART)]);

    // Another form of the path has the same bytes.
    assert_eq!(hub.stores("ben", &page(&[later])).await, [told(later)]);
    assert_eq!((hub.has(&[later]).await, hub.files()), (0, 2));
    let down = report(&hub.kit, 1).await.unwrap().blocked;
    assert!(down.iter().map(|one| one.path.as_str()).eq([later, same, CHART]) && down.iter().all(|one| one.sha256.as_ref() == Some(&sha256)), "{down:?}");
    hub.hours_pass(48);
    hub.round().await;
    assert_eq!(hub.asked().len(), 5);

    assert_eq!(hub.unblocks(THREE).await, [] as [&str; 0]);
    let mut back = hub.unblocks(CHART).await;
    back.sort();
    assert_eq!(back, [later, same, CHART]);
    assert_eq!(hub.stores("anna", &page(&[CHART])).await, [] as [&str; 0]);
    assert_eq!(hub.has(&[CHART]).await, 1);

    // One that the hub never had, or lost with an old copy of its database.
    assert_eq!(hub.blocks(THREE, None).await.unwrap(), Block { was_kept: false, sha256: None, also: vec![] });
    let known = hub.blocks(same, Some(sha256.clone())).await.unwrap();
    assert_eq!(known, Block { was_kept: false, sha256: Some(sha256), also: vec![CHART.to_owned()] });
    assert_eq!(hub.files(), 2);
    assert_eq!(hub.blocks("/npm/chart.js", None).await.unwrap_err().code(), "not_a_script");
    assert_eq!(hub.stores("ben", &page(&[THREE])).await.len(), 1);
}

#[tokio::test]
async fn whoever_has_the_boards_is_told_of_those_that_were_never_read() {
    let hub = hub().await;
    let heard = Arc::new(Mutex::new(Vec::new()));
    let hears = Arc::clone(&heard);
    hub.kit.on(move |Unread { account }: &Unread| hears.lock().unwrap().push(account.to_string()));
    hub.scripts.board("anna", View::Draft, []).await.unwrap();
    hub.scripts.board("anna", View::Published, []).await.unwrap();
    hub.scripts.board("ben", View::Draft, []).await.unwrap();
    hub.round().await;
    assert_eq!(*heard.lock().unwrap(), ["ben"]);
}

#[tokio::test]
async fn both_views_of_a_board_name_scripts() {
    let hub = hub().await;
    let (todo, chart, d3) = (tile("todo"), page(&[CHART]), page(&[D3_ARRAY]));
    hub.scripts.board("anna", View::Published, [(&todo, &*chart)]).await.unwrap();
    hub.scripts.board("anna", View::Draft, [(&todo, &*d3)]).await.unwrap();
    hub.kit.work.settled().await;
    hub.hours_pass(2);
    hub.round().await;
    assert_eq!(hub.has(&[CHART, D3_ARRAY]).await, 2);
    hub.scripts.board("anna", View::Draft, []).await.unwrap();
    hub.round().await;
    assert_eq!((hub.has(&[CHART]).await, hub.has(&[D3_ARRAY]).await), (1, 0));
}

#[tokio::test]
async fn nothing_is_done_when_the_browser_asks_the_hosts_itself() {
    let hub = hub_with("direct", Bounds::default()).await;
    assert_eq!(hub.scripts.from(), ScriptsFrom::CodeHosts);
    assert_eq!(hub.stores("anna", &page(&[CHART, "/npm/chart.js"])).await, [] as [&str; 0]);
    assert!(!hub.shows("anna", &page(&[CHART])).await);
    assert_eq!((hub.serves(CHART).await, hub.asked().len(), hub.files()), (None, 0, 0));
    assert!(!hub.kit.work.round("libraries").await);
}
