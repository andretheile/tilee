//! The boards' files as the hub uses them: written, swapped in, read back, shared and cleaned up.

use std::fs;
use std::os::unix::fs::{MetadataExt as _, symlink};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use tempfile::TempDir;
use tilee_views::{File, Head, Stored, Swept, Tidied, View, Views, size_on_disk};

const PAGE: &str = "widgets/todo/index.html";

fn hub() -> (TempDir, Views) {
    let data = tempfile::tempdir().unwrap();
    let views = Views::new(data.path());
    (data, views)
}

fn head() -> Head {
    Head { commit: Some("abc1234".into()), uploaded_at: "2026-12-23T20:15:00.123Z".into(), problems: r#"[{"level":"error"}]"#.into() }
}

fn board(page: &str) -> Vec<File> {
    [("board.json", r#"{"version":1}"#), (PAGE, page), ("widgets/todo/widget.json", "{}")].map(|(path, text)| File { path: path.into(), text: text.into() }).into()
}

fn put(views: &Views, account: &str, view: View, page: &str) {
    let new = views.write(account, view, &head(), &board(page), None).unwrap();
    new.put_in_place().unwrap().remove().unwrap();
}

fn read(views: &Views, account: &str, view: View) -> Stored {
    views.read(account, view).unwrap().unwrap()
}

fn page_of(views: &Views, account: &str, view: View) -> Option<String> {
    read(views, account, view).files.into_iter().find(|file| file.path == PAGE).unwrap().text
}

fn home(data: &TempDir, account: &str) -> PathBuf {
    data.path().join("users").join(account).join("snapshots")
}

fn inode(file: &Path) -> u64 {
    fs::metadata(file).unwrap().ino()
}

fn sweep(views: &Views) -> Swept {
    (0..=u8::MAX).map(|shelf| views.sweep(shelf).unwrap()).fold(Swept::default(), |all, one| Swept {
        kept: all.kept + one.kept,
        removed: all.removed + one.removed,
        removed_bytes: all.removed_bytes + one.removed_bytes,
        leftovers: all.leftovers + one.leftovers,
    })
}

fn names(dir: &Path) -> Vec<String> {
    let mut names: Vec<_> = fs::read_dir(dir).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect();
    names.sort();
    names
}

fn make_old(path: &Path) {
    let hour_ago = SystemTime::now() - Duration::from_secs(3600);
    fs::File::open(path).unwrap().set_modified(hour_ago).unwrap();
}

#[test]
fn a_view_reads_back_as_it_was_written() {
    let (_data, views) = hub();
    assert!(views.read("ann", View::Draft).unwrap().is_none());
    put(&views, "ann", View::Draft, "<p>é 🙂</p>");
    let stored = read(&views, "ann", View::Draft);
    assert_eq!(stored.commit.as_deref(), Some("abc1234"));
    assert_eq!(stored.uploaded_at.as_deref(), Some("2026-12-23T20:15:00.123Z"));
    assert_eq!(stored.problems.as_deref(), Some(r#"[{"level":"error"}]"#));
    assert_eq!(stored.unrecorded, None);
    assert_eq!(stored.files.iter().map(|file| file.path.as_str()).collect::<Vec<_>>(), ["board.json", PAGE, "widgets/todo/widget.json"]);
    assert_eq!(page_of(&views, "ann", View::Draft).as_deref(), Some("<p>é 🙂</p>"));
    assert!(views.read("ann", View::Published).unwrap().is_none());
}

#[test]
fn a_new_view_is_seen_when_it_is_put_in_place_and_not_before() {
    let (data, views) = hub();
    put(&views, "ann", View::Draft, "one");
    let new = views.write("ann", View::Draft, &head(), &board("two"), None).unwrap();
    assert_eq!(page_of(&views, "ann", View::Draft).as_deref(), Some("one"));
    let replaced = new.put_in_place().unwrap();
    assert_eq!(page_of(&views, "ann", View::Draft).as_deref(), Some("two"));
    replaced.remove().unwrap();
    assert_eq!(names(&home(&data, "ann")), ["draft"]);

    // One that is not wanted after all leaves nothing.
    drop(views.write("ann", View::Draft, &head(), &board("three"), None).unwrap());
    assert_eq!(page_of(&views, "ann", View::Draft).as_deref(), Some("two"));
    assert_eq!(names(&home(&data, "ann")), ["draft"]);
}

#[test]
fn a_write_that_fails_half_way_leaves_all_as_it_was() {
    let (data, views) = hub();
    put(&views, "ann", View::Draft, "one");
    let mut files = board("two");
    files.push(File { path: format!("{PAGE}/below-a-file"), text: String::new() });
    assert!(views.write("ann", View::Draft, &head(), &files, None).is_err());
    assert_eq!(names(&home(&data, "ann")), ["draft"]);
    assert_eq!(page_of(&views, "ann", View::Draft).as_deref(), Some("one"));
}

#[test]
fn a_file_the_account_has_already_is_not_written_again() {
    let (data, views) = hub();
    let page = |view: &str| home(&data, "ann").join(view).join(PAGE);
    put(&views, "ann", View::Draft, "one");
    let first = inode(&page("draft"));
    put(&views, "ann", View::Published, "one");
    assert_eq!(inode(&page("published")), first);
    put(&views, "ann", View::Published, "two");
    assert_ne!(inode(&page("published")), first);
    // Back to what the draft still has.
    put(&views, "ann", View::Published, "one");
    assert_eq!(inode(&page("published")), first);

    // The two of one step.
    let draft = views.write("ann", View::Draft, &head(), &board("three"), None).unwrap();
    let published = views.write("ann", View::Published, &head(), &board("three"), Some(&draft)).unwrap();
    for new in [draft, published] {
        new.put_in_place().unwrap().remove().unwrap();
    }
    assert_eq!(inode(&page("published")), inode(&page("draft")));

    // A copy that is damaged is not taken for the file it was.
    fs::write(page("draft"), "thr3e").unwrap();
    put(&views, "ann", View::Draft, "three");
    assert_eq!(page_of(&views, "ann", View::Draft).as_deref(), Some("three"));
}

#[test]
fn writing_shows_nothing_of_what_others_have() {
    let (data, views) = hub();
    put(&views, "ann", View::Draft, "secret");
    views.tidy("ann", true).unwrap();
    let anns = home(&data, "ann").join("draft").join(PAGE);
    assert_eq!(fs::metadata(&anns).unwrap().nlink(), 2, "the view's name and the store's");
    put(&views, "ben", View::Draft, "secret");
    let bens = home(&data, "ben").join("draft").join(PAGE);
    assert_ne!(inode(&bens), inode(&anns));
    assert_eq!(fs::metadata(&anns).unwrap().nlink(), 2);
}

#[test]
fn what_differs_from_the_record_is_named_and_left_out() {
    let (data, views) = hub();
    put(&views, "ann", View::Draft, "one");
    let folder = home(&data, "ann").join("draft");
    fs::write(folder.join(PAGE), "0ne").unwrap();
    fs::remove_file(folder.join("widgets/todo/widget.json")).unwrap();
    let stored = read(&views, "ann", View::Draft);
    let left_out: Vec<_> = stored.files.iter().filter(|file| file.text.is_none()).map(|file| file.path.as_str()).collect();
    assert_eq!(left_out, [PAGE, "widgets/todo/widget.json"]);

    // A link counts as no file, wherever it is on the way.
    let elsewhere = tempfile::tempdir().unwrap();
    fs::rename(folder.join("widgets"), elsewhere.path().join("widgets")).unwrap();
    symlink(elsewhere.path().join("widgets"), folder.join("widgets")).unwrap();
    assert_eq!(page_of(&views, "ann", View::Draft), None);
}

#[test]
fn a_folder_without_a_record_that_reads_is_not_read() {
    let files = |files: &str| format!(r#"{{"commit":"abc","files":{files}}}"#);
    let hash = "0".repeat(64);
    for (record, why) in [
        (None, "there is no .snapshot.json"),
        (Some("{".to_owned()), ".snapshot.json is not JSON"),
        (Some("[]".to_owned()), ".snapshot.json is not a JSON object"),
        (Some("{}".to_owned()), ".snapshot.json has no record of the view's files"),
        (Some(files(r#"["board.json"]"#)), ".snapshot.json has a record of the view's files that cannot be read"),
        (Some(files(r#"{"board.json":{"sha256":"abc","bytes":2}}"#)), ".snapshot.json has a record of the view's files that cannot be read"),
        (Some(files(&format!(r#"{{"../ben":{{"sha256":"{hash}","bytes":2}}}}"#))), ".snapshot.json has a record of the view's files that cannot be read"),
    ] {
        let (data, views) = hub();
        let folder = home(&data, "ann").join("draft");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("board.json"), "{}").unwrap();
        if let Some(record) = &record {
            fs::write(folder.join(".snapshot.json"), record).unwrap();
        }
        let stored = read(&views, "ann", View::Draft);
        assert_eq!(stored.unrecorded.as_deref(), Some(why));
        assert!(stored.files.is_empty());
        // It stays as it is until the next write, which records it.
        assert_eq!(views.tidy("ann", true).unwrap(), Tidied::default());
        assert!(folder.join("board.json").exists());
        put(&views, "ann", View::Draft, "one");
        assert_eq!(read(&views, "ann", View::Draft).unrecorded, None);
    }
}

#[test]
fn what_boards_have_in_common_is_on_the_disk_once() {
    let (data, views) = hub();
    for account in ["ann", "ben"] {
        for view in View::BOTH {
            put(&views, account, view, "one");
        }
    }
    assert_eq!(views.accounts().unwrap(), ["ann", "ben"]);
    assert_eq!(views.tidy("ann", true).unwrap().shared, 3, "its three files become the store's");
    assert_eq!(views.tidy("ben", true).unwrap().shared, 6, "both of its views take the store's");
    let of = |account: &str, view: &str| inode(&home(&data, account).join(view).join(PAGE));
    assert_eq!(of("ben", "draft"), of("ann", "published"));
    assert_eq!(sweep(&views), Swept { kept: 3, ..Swept::default() });
    // Nothing is left to do.
    assert_eq!(views.tidy("ben", true).unwrap(), Tidied::default());

    // A page goes with the last view that has it.
    put(&views, "ann", View::Draft, "two!");
    put(&views, "ann", View::Published, "two!");
    put(&views, "ben", View::Draft, "two!");
    assert_eq!(sweep(&views).removed, 0);
    put(&views, "ben", View::Published, "two!");
    assert_eq!(sweep(&views), Swept { kept: 2, removed: 1, removed_bytes: 3, ..Swept::default() });
    assert_eq!(page_of(&views, "ben", View::Published).as_deref(), Some("two!"));
}

#[test]
fn a_damaged_copy_in_the_store_is_replaced_and_a_damaged_view_is_not_passed_on() {
    let (data, views) = hub();
    let page = |account: &str| home(&data, account).join("draft").join(PAGE);
    put(&views, "ann", View::Draft, "one");
    views.tidy("ann", true).unwrap();
    let hash = read(&views, "ann", View::Draft).files.into_iter().find(|file| file.path == PAGE).unwrap().recorded.sha256;
    assert_eq!(views.copy(&hash).as_deref(), Some("one"));
    // Ann's file and the store's are one, and it goes bad.
    fs::write(page("ann"), "0ne").unwrap();
    assert_eq!(views.copy(&hash), None);

    put(&views, "ben", View::Draft, "one");
    assert_eq!(views.tidy("ben", true).unwrap().repaired, std::slice::from_ref(&hash));
    assert_eq!(views.copy(&hash).as_deref(), Some("one"));
    assert_eq!(page_of(&views, "ann", View::Draft), None, "hers stays bad until she writes it again");

    fs::write(home(&data, "ann").join("draft/.unshared"), "").unwrap();
    assert_eq!(views.tidy("ann", true).unwrap().shared, 0);
    assert_eq!(views.copy(&hash).as_deref(), Some("one"));
}

#[test]
fn what_interrupted_writes_left_goes_once_it_is_old() {
    let (data, views) = hub();
    put(&views, "ann", View::Draft, "one");
    let home = home(&data, "ann");
    for name in [".incoming-draft-a", ".incoming-published-b", ".old-draft-c", ".old-published-d", ".incoming-draft-young"] {
        fs::create_dir(home.join(name)).unwrap();
        fs::write(home.join(name).join("board.json"), "{}").unwrap();
        if !name.ends_with("young") {
            make_old(&home.join(name));
        }
    }
    assert_eq!(views.tidy("ann", false).unwrap(), Tidied { leftovers: 3, ..Tidied::default() });
    // The old published view has no successor: a swap ended between its two steps, and it comes back.
    assert_eq!(names(&home), [".incoming-draft-young", ".old-published-d", "draft"]);
    assert!(views.read("ann", View::Published).unwrap().is_some());
    assert_eq!(names(&home), [".incoming-draft-young", "draft", "published"]);
}

#[test]
fn nothing_is_written_through_a_link() {
    let outside = tempfile::tempdir().unwrap();
    let (data, views) = hub();
    fs::create_dir(data.path().join("snapshots")).unwrap();
    symlink(outside.path(), data.path().join("snapshots/blobs")).unwrap();
    put(&views, "ann", View::Draft, "one");
    assert!(views.tidy("ann", true).unwrap_err().to_string().contains("not a directory"));
    assert!(views.sweep(0).unwrap_err().to_string().contains("not a directory"));
    symlink(outside.path(), data.path().join("users/ben")).unwrap();
    assert!(views.write("ben", View::Draft, &head(), &board("one"), None).is_err());
    assert_eq!(names(outside.path()), [""; 0]);
}

#[test]
fn an_account_or_a_path_is_never_a_way_out() {
    let (data, views) = hub();
    for account in ["", ".", "..", "../ann", "ann/ben", "/etc"] {
        assert!(views.write(account, View::Draft, &head(), &[], None).is_err(), "{account:?}");
        assert!(views.read(account, View::Draft).is_err(), "{account:?}");
    }
    for path in ["", "../board.json", "/board.json", "widgets/../../x"] {
        assert!(views.write("ann", View::Draft, &head(), &[File { path: path.into(), text: String::new() }], None).is_err(), "{path:?}");
    }
    assert_eq!(views.copy("../../users/ann"), None);
    assert_eq!(views.copy("é"), None);
    assert_eq!(names(&home(&data, "ann")), [""; 0]);
}

#[test]
fn the_size_of_a_view_is_known_before_it_is_written() {
    let (data, views) = hub();
    let files = board("<p>é</p>");
    let expected = size_on_disk(&head(), &files.iter().map(|file| (file.path.clone(), file.text.len() as u64)).collect::<Vec<_>>()).unwrap();
    put(&views, "ann", View::Draft, "<p>é</p>");
    let folder = home(&data, "ann").join("draft");
    let on_disk: u64 = files.iter().map(|file| fs::metadata(folder.join(&file.path)).unwrap().len()).sum();
    assert_eq!(expected, on_disk + views.record_size("ann", View::Draft).unwrap());
}

/// Uploads, sharing and sweeping at the same time, as the hub and its admin command do.
#[test]
fn every_view_stays_whole_while_the_store_is_swept() {
    let (data, views) = hub();
    let accounts = ["ann", "ben", "cat"];
    std::thread::scope(|scope| {
        for (who, account) in accounts.into_iter().enumerate() {
            let views = &views;
            scope.spawn(move || {
                for round in 0..150 {
                    // Pages that come back, and that the others have at other times.
                    let page = format!("version {}", (round + who) % 4);
                    let view = View::BOTH[round % 2];
                    put(views, account, view, &page);
                    views.tidy(account, true).unwrap();
                    assert_eq!(page_of(views, account, view), Some(page));
                }
            });
        }
        for _ in 0..2 {
            // As from another process: it knows nothing of the first.
            let views = Views::new(data.path());
            scope.spawn(move || {
                for _ in 0..20 {
                    sweep(&views);
                }
            });
        }
    });
    for account in accounts {
        for view in View::BOTH {
            assert!(read(&views, account, view).files.iter().all(|file| file.text.is_some()));
        }
        assert_eq!(names(&home(&data, account)), ["draft", "published"]);
    }
}
