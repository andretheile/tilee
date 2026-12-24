//! One file in the place of another.

use std::fs;
use std::os::unix::fs::PermissionsExt as _;

use tilee_disk::{names, replace_synced};

#[test]
fn a_file_is_replaced_whole_with_its_permissions_and_leaves_nothing_beside_it() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("token");
    // As a program that was killed half-way leaves it: nobody may write into it, its owner neither.
    let half = folder.path().join(".token.new");
    fs::write(&half, "half").unwrap();
    fs::set_permissions(&half, fs::Permissions::from_mode(0o400)).unwrap();
    for text in ["one", "another"] {
        replace_synced(&file, text.as_bytes(), 0o400).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), text);
        assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o400);
        assert_eq!(names(folder.path()).unwrap(), ["token"]);
    }
}

#[test]
fn a_file_that_cannot_be_written_leaves_the_old_one() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("state");
    fs::write(&file, "old").unwrap();
    // Whatever stands where the new one is written, a folder here, is not taken away.
    fs::create_dir_all(folder.path().join(".state.new/kept")).unwrap();
    replace_synced(&file, b"new", 0o600).unwrap_err();
    assert_eq!(fs::read_to_string(&file).unwrap(), "old");
}
