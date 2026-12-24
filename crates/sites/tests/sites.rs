//! The sites as the hub uses them: written, swapped in, read, served and taken away.

use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};

use tempfile::TempDir;
use tilee_sites::{Head, NewSite, Site, Sites};

const PAGE: &str = "index.html";
const FONT: &str = "assets/font.woff2";

fn hub() -> (TempDir, Sites) {
    let data = tempfile::tempdir().unwrap();
    let sites = Sites::new(data.path());
    (data, sites)
}

fn site(name: &str) -> Site<'_> {
    Site { account: "ann", view: "published", name }
}

fn write(sites: &Sites, site: &Site, page: &str) -> anyhow::Result<NewSite> {
    let head = Head { commit: Some("abc1234"), hash: "f00d", manifest: r#"{"version":1,"title":"Blog"}"#, uploaded_at: "2026-12-23T20:15:00.123Z" };
    sites.write(site, &head, [(PAGE, page.as_bytes()), (FONT, &[0, 1, 254, 255][..])])
}

fn put(sites: &Sites, site: &Site, page: &str) -> serde_json::Value {
    let new = write(sites, site, page).unwrap();
    let index = serde_json::from_str(new.index()).unwrap();
    new.put_in_place().unwrap().remove().unwrap();
    index
}

fn tag(index: &serde_json::Value, path: &str) -> String {
    index["files"][path]["tag"].as_str().unwrap().to_owned()
}

fn read(sites: &Sites, site: &Site, index: &serde_json::Value, path: &str) -> Option<Vec<u8>> {
    fs::read(sites.file(site, index["version"].as_str().unwrap(), path).unwrap()).ok()
}

fn home(data: &TempDir) -> PathBuf {
    data.path().join("users/ann/sites/published")
}

fn names(dir: &Path) -> Vec<String> {
    tilee_disk::names(dir).unwrap()
}

#[test]
fn a_site_is_served_as_it_came() {
    let (data, sites) = hub();
    assert_eq!(sites.index(&site("blog")).unwrap(), None);
    assert_eq!(sites.names("ann", "published").unwrap(), [""; 0]);
    let index = put(&sites, &site("blog"), "<p>one</p>");
    assert_eq!(index["commit"], "abc1234");
    assert_eq!(index["hash"], "f00d");
    assert_eq!(index["manifest"]["title"], "Blog");
    assert_eq!(index["uploadedAt"], "2026-12-23T20:15:00.123Z");
    assert_eq!(index["bytes"], 14);
    assert_eq!(index["files"][FONT]["size"], 4);
    let stored = sites.index(&site("blog")).unwrap().unwrap();
    assert_eq!(serde_json::from_str::<serde_json::Value>(&stored).unwrap(), index);
    assert_eq!(read(&sites, &site("blog"), &index, FONT), Some(vec![0, 1, 254, 255]));
    assert_eq!(read(&sites, &site("blog"), &index, "index.htm"), None);
    assert_eq!(sites.names("ann", "published").unwrap(), ["blog"]);
    assert_eq!(sites.names("ann", "draft").unwrap(), [""; 0]);
    assert_eq!((sites.count("ann", "published").unwrap(), sites.count("ann", "draft").unwrap()), (1, 0));
    assert_eq!(names(&home(&data)), ["blog"]);
}

#[test]
fn a_file_lies_where_its_version_says_and_nowhere_after_a_replacement() {
    let (_data, sites) = hub();
    let one = put(&sites, &site("blog"), "<p>one</p>");
    let two = put(&sites, &site("blog"), "<p>two</p>");
    assert_ne!(one["version"], two["version"]);
    assert_ne!(tag(&one, PAGE), tag(&two, PAGE));
    assert_eq!(read(&sites, &site("blog"), &two, PAGE), Some(b"<p>two</p>".to_vec()));
    assert_eq!(read(&sites, &site("blog"), &one, PAGE), None);
    assert_eq!(tag(&one, FONT), tag(&two, FONT));
    // The same site again is the same version.
    assert_eq!(put(&sites, &site("blog"), "<p>one</p>")["version"], one["version"]);
}

#[test]
fn a_write_that_fails_or_is_not_wanted_leaves_all_as_it_was() {
    let (data, sites) = hub();
    let one = put(&sites, &site("blog"), "one");
    drop(write(&sites, &site("blog"), "two").unwrap());
    let head = Head { commit: None, hash: "", manifest: "{}", uploaded_at: "" };
    assert!(sites.write(&site("blog"), &head, [("a", &b"1"[..]), ("a/b", b"2")]).is_err());
    assert_eq!(read(&sites, &site("blog"), &one, PAGE), Some(b"one".to_vec()));
    assert_eq!(names(&home(&data)), ["blog"]);
}

#[test]
fn a_site_that_was_taken_away_is_gone_also_when_its_removal_was_cut_off() {
    let (data, sites) = hub();
    put(&sites, &site("blog"), "one");
    let taken = sites.remove(&site("blog")).unwrap().unwrap();
    assert_eq!(sites.index(&site("blog")).unwrap(), None);
    assert_eq!(Sites::new(data.path()).names("ann", "published").unwrap(), [""; 0]);
    taken.remove().unwrap();
    assert!(sites.remove(&site("blog")).unwrap().is_none());
    assert_eq!(names(&home(&data)), [""; 0]);
}

#[test]
fn an_index_without_its_files_is_no_site() {
    let (data, sites) = hub();
    let index = put(&sites, &site("blog"), "one");
    let folder = home(&data).join("blog");
    fs::rename(folder.join(index["version"].as_str().unwrap()), folder.join("elsewhere")).unwrap();
    assert_eq!(sites.index(&site("blog")).unwrap(), None);
    fs::write(folder.join("index.json"), "{}").unwrap();
    assert_eq!(sites.index(&site("blog")).unwrap(), None);
}

#[test]
fn a_site_whose_swap_was_cut_off_comes_back() {
    let (data, sites) = hub();
    put(&sites, &site("my-blog"), "one");
    fs::rename(home(&data).join("my-blog"), home(&data).join(".old-my-blog-x1")).unwrap();
    assert_eq!(sites.names("ann", "published").unwrap(), ["my-blog"]);
}

#[test]
fn nothing_is_written_or_read_through_a_link_or_a_way_out() {
    let outside = tempfile::tempdir().unwrap();
    let (data, sites) = hub();
    let version = put(&sites, &site("blog"), "one")["version"].as_str().unwrap().to_owned();
    for (version, path) in [(version.as_str(), "../index.json"), (&version, "/etc/passwd"), (&version, ""), ("..", PAGE), ("a/b", PAGE)] {
        assert!(sites.file(&site("blog"), version, path).is_err(), "{version} {path}");
    }
    for name in ["", ".", "..", "../x", "a/b", ".old-blog-x"] {
        assert!(write(&sites, &site(name), "one").is_err(), "{name:?}");
        assert!(write(&sites, &Site { view: name, ..site("blog") }, "one").is_err(), "{name:?}");
        assert!(write(&sites, &Site { account: name, ..site("blog") }, "one").is_err(), "{name:?}");
    }
    symlink(outside.path(), data.path().join("users/ben")).unwrap();
    assert!(write(&sites, &Site { account: "ben", ..site("blog") }, "one").is_err());
    assert_eq!(names(outside.path()), [""; 0]);
}
