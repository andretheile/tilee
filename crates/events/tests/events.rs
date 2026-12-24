//! Events as a monitoring program meets them: told, kept for a while, read in order, and nothing in them that is not on the list.

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicI64, Ordering};

use serde_json::{Map, Value, json};
use tilee_events::kinds::Is;
use tilee_events::{Events, KEPT_FOR, KINDS, MOST_READ, Millis, Options, Page};

const START: Millis = 1_798_761_600_000;
const MINUTE: Millis = 60_000;

struct World {
    _folder: tempfile::TempDir,
    file: std::path::PathBuf,
    clock: Arc<AtomicI64>,
    events: Events,
}

fn open(file: &Path, clock: &Arc<AtomicI64>) -> Events {
    let clock = Arc::clone(clock);
    Events::open(Options { file, clock: Box::new(move || clock.load(Ordering::Relaxed)), count_for: MINUTE }).unwrap()
}

fn world() -> World {
    let folder = tempfile::tempdir().unwrap();
    let (file, clock) = (folder.path().join("events.sqlite"), Arc::new(AtomicI64::new(START)));
    World { events: open(&file, &clock), _folder: folder, file, clock }
}

fn fields(value: Value) -> Map<String, Value> {
    serde_json::from_value(value).unwrap()
}

impl World {
    fn tell(&self, kind: &str, said: Value) {
        self.events.tell(kind, fields(said)).unwrap();
    }

    fn pass(&self, time: Millis) {
        self.clock.fetch_add(time, Ordering::Relaxed);
    }

    fn after(&self, last: Option<&str>) -> Page {
        self.events.after(last.map(|last| last.parse().unwrap())).unwrap()
    }
}

fn kinds(page: &Page) -> Vec<&str> {
    page.events.iter().map(|event| event.kind.as_str()).collect()
}

#[test]
fn a_reader_gets_every_event_once_and_in_order_across_a_restart() {
    let mut world = world();
    world.tell("account.made", json!({ "account": "anna", "how": "open" }));
    world.tell("tile.shared", json!({ "account": "anna", "with": "link" }));
    let first = world.after(None);
    assert_eq!(kinds(&first), ["account.made", "tile.shared"]);
    let line = serde_json::to_value(&first.events[1]).unwrap();
    assert_eq!(line, json!({ "id": first.next, "at": "2027-01-01T00:00:00.000Z", "kind": "tile.shared", "account": world.events.account("anna"), "with": "link" }));
    assert!(!first.missed);

    assert_eq!((world.after(Some(&first.next)).events.len(), world.after(Some(&first.next)).next), (0, first.next.clone()));
    world.tell("signin.done", json!({ "account": "anna", "how": "password" }));
    world.events.keep(true).unwrap();
    world.events = open(&world.file, &world.clock);
    world.tell("account.deleted", json!({ "account": "anna" }));
    let next = world.after(Some(&first.next));
    assert_eq!(kinds(&next), ["signin.done", "account.deleted"]);
    // The same account goes by the same name.
    assert_eq!(next.events[0].fields["account"], first.events[0].fields["account"]);
}

#[test]
fn an_account_goes_by_a_name_that_only_this_server_can_make() {
    let (here, there) = (world(), world());
    let name = here.events.account("anna");
    assert!(name.starts_with("acc_") && name.len() == 20 && !name.contains("anna"));
    assert_ne!(name, here.events.account("anne"));
    assert_ne!(name, there.events.account("anna"));
}

#[test]
fn what_is_not_on_the_list_is_refused_and_not_kept() {
    let world = world();
    for (kind, said) in [
        ("tile.opened", json!({ "account": "anna" })),
        ("account.deleted", json!({})),
        ("account.deleted", json!({ "account": "" })),
        ("account.deleted", json!({ "account": 7 })),
        ("account.deleted", json!({ "account": "anna", "note": "Water the plants" })),
        ("tile.shared", json!({ "account": "anna", "with": "Water the plants" })),
        ("tile.given", json!({ "account": "anna", "server": "Water the plants", "now": "offered" })),
        ("run.ended", json!({ "account": "anna", "cause": "chat", "outcome": "done", "seconds": -1 })),
        ("run.ended", json!({ "account": "anna", "cause": "chat", "outcome": "done", "seconds": "12" })),
    ] {
        let refused = world.events.tell(kind, fields(said)).unwrap_err().to_string();
        // Nor is what stood in it repeated anywhere.
        assert!(refused.starts_with(kind) && !refused.contains("plants"), "{refused}");
    }
    assert!(world.after(None).events.is_empty());
}

#[test]
fn what_anybody_can_cause_as_often_as_they_like_comes_once_a_minute_with_its_number() {
    let world = world();
    for n in 0..5000 {
        world.tell("signin.refused", json!({ "account": null, "how": "password" }));
        if n % 2 == 0 {
            world.tell("signin.refused", json!({ "account": "anna", "how": "password" }));
        }
    }
    assert!(world.after(None).events.is_empty());
    world.pass(MINUTE);
    let page = world.after(None);
    let mut counted: Vec<_> = page.events.iter().map(|event| (event.fields["account"].clone(), event.fields["count"].clone())).collect();
    counted.sort_by_key(|(account, _)| account.is_null());
    assert_eq!(counted, [(json!(world.events.account("anna")), json!(2500)), (Value::Null, json!(5000))]);
    assert_eq!(page.events[0].at, "2027-01-01T00:00:00.000Z");

    // Names somebody makes up do not fill the memory: what is too much is counted without them.
    for n in 0..5000 {
        world.tell("server.refused", json!({ "server": format!("s{n}.example"), "why": "slow_down" }));
    }
    world.events.keep(true).unwrap();
    let mut last = page.next;
    let (mut named, mut without) = (0, 0);
    loop {
        let page = world.after(Some(&last));
        if page.events.is_empty() {
            break;
        }
        for event in &page.events {
            let count = event.fields["count"].as_u64().unwrap();
            if event.fields["server"].is_null() { without += count } else { named += count }
        }
        last = page.next;
    }
    assert_eq!((named, without), (1000, 4000));
}

#[test]
fn a_long_list_comes_in_parts_and_an_old_one_goes() {
    let world = world();
    for _ in 0..2500 {
        world.tell("library.offered", json!({ "account": "anna" }));
    }
    let first = world.after(None);
    let second = world.after(Some(&first.next));
    let third = world.after(Some(&second.next));
    assert_eq!([first.events.len(), second.events.len(), third.events.len()], [MOST_READ, MOST_READ, 500]);
    assert!(!third.missed);

    world.pass(KEPT_FOR + MINUTE);
    world.tell("account.deleted", json!({ "account": "anna" }));
    // Whoever had read everything missed nothing, and whoever stopped half way is told so.
    let whole = world.after(Some(&third.next));
    assert_eq!((kinds(&whole), whole.missed), (vec!["account.deleted"], false));
    let part = world.after(Some(&second.next));
    assert_eq!((kinds(&part), part.missed), (vec!["account.deleted"], true));
}

#[test]
fn after_a_file_from_an_older_backup_a_reader_goes_on_with_what_is_new() {
    let mut world = world();
    let backup = world.file.with_extension("backup");
    world.tell("account.made", json!({ "account": "anna", "how": "open" }));
    world.events.keep(true).unwrap();
    rusqlite::Connection::open(&world.file).unwrap().execute("VACUUM INTO ?1", [backup.to_str().unwrap()]).unwrap();
    world.pass(MINUTE);
    world.tell("signin.done", json!({ "account": "anna", "how": "password" }));
    let last = world.after(None).next;
    world.events = open(&backup, &world.clock);
    world.pass(MINUTE);
    world.tell("account.deleted", json!({ "account": "anna" }));
    let page = world.after(Some(&last));
    assert_eq!((kinds(&page), page.missed), (vec!["account.deleted"], false));
}

#[test]
fn events_that_cannot_be_written_down_wait_and_those_beyond_the_room_are_counted() {
    let world = world();
    let other = rusqlite::Connection::open(&world.file).unwrap();
    world.tell("account.deleted", json!({ "account": "anna" }));
    // A disk that is full, for as long as the trigger stands.
    other.execute_batch("CREATE TRIGGER full BEFORE INSERT ON events BEGIN SELECT RAISE(FAIL, 'full'); END").unwrap();
    assert!(world.events.keep(false).is_err());
    for _ in 0..10_005 {
        world.tell("library.offered", json!({ "account": "mira" }));
    }
    assert!(world.events.keep(false).is_err());
    other.execute_batch("DROP TRIGGER full").unwrap();
    world.events.keep(false).unwrap();
    let mut page = world.after(None);
    assert_eq!((kinds(&page)[0], page.events.len()), ("account.deleted", MOST_READ));
    let mut all = 0;
    while !page.events.is_empty() {
        all += page.events.len();
        let last = page.events.last().unwrap();
        if last.kind == "events.lost" {
            assert_eq!(last.fields["count"], 6);
        }
        page = world.after(Some(&page.next));
    }
    assert_eq!(all, 10_001);
}

/// What people read about the events is what there is.
#[test]
fn the_page_about_events_lists_exactly_these() {
    let page = include_str!("../../../docs/events.md");
    let listed: Vec<String> =
        page.lines().filter(|line| line.starts_with("| `") && line.contains('.')).map(|line| line.split(" | ").take(2).collect::<Vec<_>>().join(" | ")).collect();
    let there_are: Vec<String> = KINDS
        .iter()
        .map(|kind| {
            let is = |is: Is| match is {
                Is::Account => ("", String::new()),
                Is::Server => ("", String::new()),
                Is::AccountIfKnown | Is::ServerIfProven => (" or `null`", String::new()),
                Is::OneOf(words) => ("", format!(": {}", words.iter().map(|word| format!("`{word}`")).collect::<Vec<_>>().join(", "))),
                Is::Number => ("", String::new()),
            };
            let mut fields: Vec<String> = kind.fields.iter().map(|field| (field.name, is(field.is))).map(|(name, (none, words))| format!("`{name}`{none}{words}")).collect();
            fields.extend(kind.counted.then(|| "`count`".to_owned()));
            format!("| `{}` | {}", kind.name, fields.join("; "))
        })
        .collect();
    assert_eq!(listed, there_are);
}
