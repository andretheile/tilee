//! The history of a board as the hub uses it: states added, read back, trimmed and forgotten.

use std::fs;
use std::os::unix::fs::symlink;
use std::path::PathBuf;

use tempfile::TempDir;
use tilee_history::{Head, History, STATES};

const PAGE: &str = "widgets/todo/index.html";

fn hub() -> (TempDir, History) {
    let data = tempfile::tempdir().unwrap();
    let history = History::new(data.path());
    (data, history)
}

fn id(n: usize) -> String {
    format!("{n:040x}")
}

fn record(history: &History, n: usize, files: &[(&str, &str)]) {
    let head = Head { id: &id(n), at: "2026-12-23T20:15:00.123Z", message: &format!("change {n}"), author: "Ann" };
    history.record("ann", &head, files.iter().copied()).unwrap();
}

fn folder(data: &TempDir) -> PathBuf {
    data.path().join("users/ann/hub-history")
}

fn blobs(data: &TempDir) -> Vec<String> {
    tilee_disk::names(&folder(data).join("blobs")).unwrap()
}

#[test]
fn a_state_reads_back_and_names_the_tiles_it_changed() {
    let (data, history) = hub();
    assert!(history.states("ann").unwrap().is_empty());
    assert_eq!(history.size("ann").unwrap(), 0);
    record(&history, 1, &[("board.json", "{}"), (PAGE, "one"), ("widgets/notes/index.html", "é")]);
    record(&history, 2, &[("board.json", "{ }"), (PAGE, "two"), ("widgets/notes/index.html", "é")]);
    record(&history, 3, &[("board.json", "{}"), (PAGE, "two")]);
    let states = history.states("ann").unwrap();
    assert_eq!(states.iter().map(|state| state.message.as_str()).collect::<Vec<_>>(), ["change 3", "change 2", "change 1"]);
    assert_eq!(states.iter().map(|state| state.widgets.join(" ")).collect::<Vec<_>>(), ["notes", "todo", "notes todo"]);
    assert_eq!(history.text("ann", &states[2].files[PAGE]).unwrap().as_deref(), Some("one"));
    assert_eq!(history.text("ann", &states[2].files["widgets/notes/index.html"]).unwrap().as_deref(), Some("é"));
    // Each content once: two boards, two pages, one note.
    assert_eq!(blobs(&data).len(), 5);
    let index = fs::metadata(folder(&data).join("revisions.json")).unwrap().len();
    assert_eq!(history.size("ann").unwrap(), index + 2 + 3 + 3 + 3 + 2);
}

#[test]
fn the_oldest_states_go_with_the_files_only_they_had() {
    let (data, history) = hub();
    for n in 0..STATES + 5 {
        record(&history, n, &[("board.json", "{}"), (PAGE, &format!("page {n}"))]);
    }
    let states = history.states("ann").unwrap();
    assert_eq!((states.len(), states[0].id.as_str(), states[STATES - 1].id.as_str()), (STATES, id(STATES + 4).as_str(), id(5).as_str()));
    assert_eq!(blobs(&data).len(), STATES + 1);

    let most = history.size("ann").unwrap() / 2;
    history.trim("ann", most).unwrap();
    let left = history.states("ann").unwrap();
    assert!(left.len() > 1 && left.len() < STATES, "{}", left.len());
    assert!(history.size("ann").unwrap() <= most);
    history.trim("ann", 0).unwrap();
    assert_eq!(history.states("ann").unwrap(), states[..1]);
    assert_eq!(blobs(&data).len(), 2);

    history.clear("ann").unwrap();
    history.clear("ann").unwrap();
    assert!(!folder(&data).exists());
}

#[test]
fn what_is_damaged_is_not_given_back_and_a_cut_off_file_is_written_anew() {
    let (data, history) = hub();
    record(&history, 1, &[(PAGE, "one")]);
    let hash = history.states("ann").unwrap()[0].files[PAGE].clone();
    let blob = folder(&data).join("blobs").join(&hash);
    fs::write(&blob, "0ne").unwrap();
    assert_eq!(history.text("ann", &hash).unwrap(), None);
    fs::write(&blob, "").unwrap();
    record(&history, 2, &[(PAGE, "one")]);
    assert_eq!(history.text("ann", &hash).unwrap().as_deref(), Some("one"));
    assert_eq!(history.text("ann", "../revisions.json").unwrap(), None);

    // One state that does not read leaves the others; a file that does not, none.
    let states = fs::read_to_string(folder(&data).join("revisions.json")).unwrap();
    fs::write(folder(&data).join("revisions.json"), states.replacen(&id(2), "x", 1)).unwrap();
    assert_eq!(history.states("ann").unwrap().iter().map(|state| state.id.clone()).collect::<Vec<_>>(), [id(1)]);
    fs::write(folder(&data).join("revisions.json"), &states[..states.len() / 2]).unwrap();
    assert!(history.states("ann").unwrap().is_empty());
}

#[test]
fn the_board_knows_the_last_thousand_tiles_it_took() {
    let (data, history) = hub();
    assert!(history.taken("ann").unwrap().is_empty());
    let hash = tilee_disk::sha256(b"<p>");
    let tiles: Vec<String> = (0..1000).map(|n| format!(r#""tile-{n}":{{"entry":"st_todo","html":"{hash}","manifest":"{hash}"}}"#)).collect();
    fs::create_dir_all(folder(&data)).unwrap();
    fs::write(folder(&data).join("taken.json"), format!("{{{}}}", tiles.join(","))).unwrap();
    history.note_taken("ann", "tile-1000", "st_todo", "<p>", "{}").unwrap();
    // Taken again, it is the last one known.
    history.note_taken("ann", "tile-1", "le_other", "<b>", "{}").unwrap();
    let taken = history.taken("ann").unwrap();
    assert_eq!(taken.len(), 1000);
    assert_eq!((taken.first().unwrap().0.as_str(), taken.last().unwrap().0.as_str()), ("tile-2", "tile-1"));
    assert_eq!(taken["tile-1"].entry, "le_other");
    assert_eq!(taken["tile-1000"].html, hash);
}

#[test]
fn nothing_is_written_or_read_through_a_link() {
    let outside = tempfile::tempdir().unwrap();
    fs::write(outside.path().join("revisions.json"), "[]").unwrap();
    let (data, history) = hub();
    fs::create_dir_all(data.path().join("users/ann")).unwrap();
    symlink(outside.path(), folder(&data)).unwrap();
    let head = Head { id: &id(1), at: "", message: "", author: "" };
    assert!(history.record("ann", &head, [("board.json", "{}")]).is_err());
    assert!(history.note_taken("ann", "todo", "st_todo", "", "").is_err());
    assert_eq!(tilee_disk::names(outside.path()).unwrap(), ["revisions.json"]);
    history.clear("ann").unwrap();
    assert!(outside.path().join("revisions.json").exists());
    assert!(history.record("../ann", &head, [("board.json", "{}")]).is_err());
}
