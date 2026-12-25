//! A folder that is replaced as a whole, and what is left when that is interrupted.

use std::fs;
use std::path::Path;
use std::time::{Duration, SystemTime};

use tilee_disk::{Place, names};

fn put(home: &Path, name: &str, text: &str) {
    let new = Place::new(home, name).begin().unwrap();
    fs::write(new.path().join("file"), text).unwrap();
    new.put_in_place().unwrap().remove().unwrap();
}

fn text(home: &Path, name: &str) -> Option<String> {
    fs::read_to_string(home.join(name).join("file")).ok()
}

/// A folder that an interrupted write left an hour ago.
fn left(home: &Path, name: &str, text: &str) {
    fs::create_dir(home.join(name)).unwrap();
    fs::write(home.join(name).join("file"), text).unwrap();
    fs::File::open(home.join(name)).unwrap().set_modified(SystemTime::now() - Duration::from_secs(3600)).unwrap();
}

#[test]
fn a_folder_is_the_old_one_until_it_is_the_new_one() {
    let home = tempfile::tempdir().unwrap();
    let home = home.path();
    put(home, "a", "one");
    let new = Place::new(home, "a").begin().unwrap();
    fs::write(new.path().join("file"), "two").unwrap();
    assert_eq!(text(home, "a").as_deref(), Some("one"));
    new.put_in_place().unwrap().remove().unwrap();
    assert_eq!(text(home, "a").as_deref(), Some("two"));
    drop(Place::new(home, "a").begin().unwrap());
    assert_eq!(names(home).unwrap(), ["a"]);
}

#[test]
fn a_folder_that_was_taken_away_does_not_come_back() {
    let home = tempfile::tempdir().unwrap();
    let home = home.path();
    put(home, "a", "one");
    let place = Place::new(home, "a");
    // As if the hub ended here, before the folder is removed.
    let taken = place.clear().unwrap().unwrap();
    place.bring_back();
    assert_eq!(text(home, "a"), None);
    taken.remove().unwrap();
    assert!(place.clear().unwrap().is_none());
    assert_eq!(names(home).unwrap(), [""; 0]);
}

#[test]
fn what_was_interrupted_is_brought_back_or_removed_and_only_ones_own() {
    let home = tempfile::tempdir().unwrap();
    let home = home.path();
    put(home, "b", "b now");
    left(home, ".old-a-x1", "a before");
    left(home, ".old-b-x2", "b before");
    left(home, ".incoming-b-x3", "b half");
    // The place "b-c" has a name that begins like "b".
    left(home, ".old-b-c-x4", "b-c before");
    fs::create_dir(home.join(".incoming-b-young")).unwrap();

    let removed: u32 = Place::interrupted(home)
        .unwrap()
        .into_iter()
        .map(|place| {
            place.bring_back();
            place.remove_leftovers().unwrap()
        })
        .sum();
    assert_eq!(removed, 2);
    assert_eq!(names(home).unwrap(), [".incoming-b-young", "a", "b", "b-c"]);
    assert_eq!(["a", "b", "b-c"].map(|name| text(home, name).unwrap()), ["a before", "b now", "b-c before"]);
}
