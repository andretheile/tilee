//! A taken tile that its person changed, and that has a newer version where it came from: what becomes of both. Three tiles
//! are compared for it, the one that was taken, theirs, and the new one.
//!
//! What only one side changed is as that side has it. Where both changed the same nothing is decided here, but for what a
//! tile is called, how large it is and how often it refreshes: whoever chose that keeps it.

use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};

use super::{Facts, File, MANIFEST, PAGE, Tile, check_size, check_sizes, is_file, object, written};
use crate::hash::Sha256;
use crate::manifest::Manifest;
use crate::problems::Problems;

/// What of a manifest is a matter of taste, and the person's where both changed it.
const TASTE: [&str; 3] = ["title", "description", "size"];
/// The same of each word in these.
const WORDS: [&str; 2] = ["en", "de"];
/// How often a script runs, which is so too wherever a manifest says it.
const EVERY: &str = "every";
const DATA_VERSION: &str = "dataVersion";
const FROM: &str = "from";
/// More files are told of no tile.
const NAMES_MAX: usize = 16;

/// What a workspace tells the hub of a tile that somebody changed and its new version.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Told {
    /// The merged tile. `None` while there is something that has to be settled first.
    pub tile: Option<Facts>,
    /// The builder merged it.
    pub by_builder: bool,
    /// The files in which both changed the same.
    #[serde(deserialize_with = "names")]
    pub both: Vec<String>,
    /// Nobody knows how the tile was taken, so nobody can tell what the person changed.
    pub unknown: bool,
    /// The builder has what it needs to merge them.
    pub laid_out: bool,
}

/// The names of a tile's files, and nothing else.
fn names<'de, D: Deserializer<'de>>(from: D) -> Result<Vec<String>, D::Error> {
    let names = Vec::<String>::deserialize(from)?;
    if names.len() <= NAMES_MAX && names.iter().all(|name| is_file(name)) { Ok(names) } else { Err(D::Error::custom("these are at most 16 files of a tile")) }
}

/// What becomes of a file of the tile.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Became {
    /// The merged tile has it so.
    File(File),
    /// Both changed it.
    Both(Both),
}

/// A file as the three tiles have it. One of them has none where that is `None`, and the first one also when nobody knows
/// how the tile was taken.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Both {
    pub path: String,
    pub taken: Option<String>,
    pub yours: Option<String>,
    pub new: Option<String>,
}

/// What becomes of each file, in the order of their names. Without the tile as it was taken, whatever is not the same in the
/// two others may have been changed by both.
pub fn merge(taken: Option<&Tile>, yours: &Tile, new: &Tile) -> Vec<Became> {
    let mut paths: Vec<_> = yours.files().iter().chain(new.files()).map(|file| file.path.as_str()).collect();
    paths.sort_unstable();
    paths.dedup();
    let text = |tile: &Tile, path: &str| tile.text(path).map(str::to_owned);
    let became = paths.into_iter().filter_map(|path| {
        let mut both = Both { path: path.to_owned(), taken: taken.and_then(|taken| text(taken, path)), yours: text(yours, path), new: text(new, path) };
        let settled = if path == MANIFEST {
            // Each in the same form, so that lines can be compared too, and without the record of where it is from.
            for text in [&mut both.taken, &mut both.yours, &mut both.new] {
                if let Some(plain) = text.as_deref().and_then(super::without_from) {
                    *text = Some(plain);
                }
            }
            of_manifests(taken.is_some(), &both)
        } else if taken.is_some() {
            settled(both.taken.as_deref(), both.yours.as_deref(), both.new.as_deref()).map(|text| text.map(str::to_owned))
        } else {
            (both.yours == both.new).then(|| both.new.clone())
        };
        match settled {
            Some(content) => Some(Became::File(File { path: path.to_owned(), content: content? })),
            None => Some(Became::Both(both)),
        }
    });
    became.collect()
}

/// What becomes of something that at most one side changed, which may be that it is gone. `None` when both did.
fn settled<'a, T: PartialEq + ?Sized>(taken: Option<&'a T>, yours: Option<&'a T>, new: Option<&'a T>) -> Option<Option<&'a T>> {
    if yours == new || new == taken {
        Some(yours)
    } else if yours == taken {
        Some(new)
    } else {
        None
    }
}

fn of_manifests(is_known: bool, Both { taken, yours, new, .. }: &Both) -> Option<Option<String>> {
    let read = |text: &Option<String>| text.as_deref().and_then(|text| object(text).ok());
    let (yours, new) = (read(yours)?, read(new)?);
    let taken = if is_known { read(taken)? } else { return (yours == new).then(|| Some(written(new))) };
    // Both count on from the same version, and mean another form by the same number.
    let is_changed = |by: &Map<String, Value>| by.get(DATA_VERSION) != taken.get(DATA_VERSION);
    if is_changed(&yours) && is_changed(&new) {
        return None;
    }
    of_objects(&taken, &yours, &new, At::Top).map(|merged| Some(written(merged)))
}

/// Where in a manifest an object is.
#[derive(Clone, Copy, PartialEq)]
enum At {
    Top,
    Words,
    Below,
}

/// The fields of the new version in their order, and then what the person added.
fn of_objects(taken: &Map<String, Value>, yours: &Map<String, Value>, new: &Map<String, Value>, at: At) -> Option<Map<String, Value>> {
    let mut merged = Map::new();
    for key in new.keys().chain(yours.keys().filter(|key| !new.contains_key(*key))) {
        let (before, theirs, newer) = (taken.get(key), yours.get(key), new.get(key));
        let is_taste = at == At::Words || key == EVERY || (at == At::Top && TASTE.contains(&key.as_str()));
        let value = match (settled(before, theirs, newer), theirs, newer) {
            (Some(value), ..) => value.cloned(),
            (None, theirs, _) if is_taste => theirs.cloned(),
            (None, Some(Value::Object(theirs)), Some(Value::Object(newer))) => {
                let nothing = Map::new();
                let at = if at == At::Top && WORDS.contains(&key.as_str()) { At::Words } else { At::Below };
                Some(of_objects(before.and_then(Value::as_object).unwrap_or(&nothing), theirs, newer, at)?.into())
            }
            _ => return None,
        };
        if let Some(value) = value {
            merged.insert(key.clone(), value);
        }
    }
    Some(merged)
}

impl Tile {
    /// The hash of the files as they were taken, which the tile's record names.
    pub fn from_hash(&self) -> Option<String> {
        let manifest = object(self.text(MANIFEST)?).ok()?;
        Some(Sha256::try_from(manifest.get(FROM)?.get("hash")?.as_str()?).ok()?.to_string())
    }

    /// The same with the record of where another one is from. A merged tile has that of the new version, whose hash its own
    /// is not: it is one that somebody changed.
    #[must_use]
    pub fn from_where(mut self, other: &Self) -> Self {
        let from = other.text(MANIFEST).and_then(|text| object(text).ok()?.shift_remove(FROM));
        if let Some(file) = self.files.iter_mut().find(|file| file.path == MANIFEST)
            && let Ok(mut manifest) = object(&file.content)
        {
            manifest.shift_remove(FROM);
            manifest.extend(from.map(|from| (FROM.to_owned(), from)));
            file.content = written(manifest);
        }
        self
    }

    /// Why this tile cannot be the merged one. It has to be shown and to run, and may otherwise have whatever a person's own
    /// tile may.
    pub fn fault(&self) -> Option<String> {
        for File { path, content } in &self.files {
            if let Err(why) = check_size(path, content) {
                return Some(why);
            }
        }
        if let Err(why) = check_sizes(self.files.iter().map(|file| file.content.as_str())) {
            return Some(why);
        }
        if self.text(PAGE).is_none() {
            return Some(format!("there is no {PAGE}"));
        }
        let Some(text) = self.text(MANIFEST) else { return Some(format!("there is no {MANIFEST}")) };
        let mut problems = Problems::default();
        if Manifest::read(text, MANIFEST, &mut problems).is_none() {
            let why = problems.list().into_iter().next().map(|problem| problem.message).unwrap_or_default();
            return Some(format!("{MANIFEST} cannot be read: {why}"));
        }
        let manifest = object(text).unwrap_or_default();
        self.scripts_named(&manifest).find(|script| self.text(script).is_none()).map(|script| format!("{MANIFEST} names {script}, which is not there"))
    }

    /// The scripts that a manifest names for what a script of that name is for.
    fn scripts_named<'a>(&self, manifest: &'a Map<String, Value>) -> impl Iterator<Item = &'a str> + use<'a> {
        use super::Script::{Connect, Job, Refresh};
        let command = |part: &'a Value| part.get("command").and_then(Value::as_str);
        let parts = [("refresh", Refresh), ("connect", Connect)].into_iter().filter_map(move |(name, kind)| kind.in_command(command(manifest.get(name)?)?));
        let jobs = manifest.get("jobs").and_then(Value::as_object).into_iter().flat_map(|jobs| jobs.values());
        parts.chain(jobs.filter_map(move |job| Job.in_command(command(job)?)))
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn tile(manifest: Value, files: &[(&str, &str)]) -> Tile {
        let file = |path: &str, content: &str| File { path: path.into(), content: content.into() };
        Tile::of_folder(files.iter().map(|(path, content)| file(path, content)).chain([file(MANIFEST, &manifest.to_string())]))
    }

    /// The merged tile, or the files that both changed.
    fn merged(taken: Option<&Tile>, yours: &Tile, new: &Tile) -> Result<Tile, Vec<String>> {
        let (mut files, mut both) = (Vec::new(), Vec::new());
        for became in merge(taken, yours, new) {
            match became {
                Became::File(file) => files.push(file),
                Became::Both(Both { path, .. }) => both.push(path),
            }
        }
        if both.is_empty() { Ok(Tile::of_folder(files)) } else { Err(both) }
    }

    /// The manifest that becomes of three.
    fn manifest(taken: Value, yours: Value, new: Value) -> Option<Value> {
        let page = [(PAGE, "")];
        let merged = merged(Some(&tile(taken, &page)), &tile(yours, &page), &tile(new, &page)).ok()?;
        Some(object(merged.text(MANIFEST).unwrap()).unwrap().into())
    }

    #[test]
    fn a_file_that_one_side_changed_is_as_that_side_has_it() {
        let taken = tile(json!({ "title": "T" }), &[(PAGE, "old"), ("refresh.sh", "old"), ("job.sh", "old")]);
        let yours = tile(json!({ "title": "T" }), &[(PAGE, "mine"), ("refresh.sh", "old"), ("connect.sh", "mine")]);
        let new = tile(json!({ "title": "T" }), &[(PAGE, "old"), ("refresh.sh", "new"), ("job.sh", "old")]);
        let both = merged(Some(&taken), &yours, &new).unwrap();
        assert_eq!(both, tile(json!({ "title": "T" }), &[(PAGE, "mine"), ("refresh.sh", "new"), ("connect.sh", "mine")]).from_where(&new));
    }

    #[test]
    fn a_file_that_both_changed_is_left_to_whoever_asks() {
        let on = |page| tile(json!({}), &[(PAGE, page)]);
        let (taken, yours, new) = (on("old"), on("mine"), on("new"));
        let both = Both { path: PAGE.into(), taken: Some("old".into()), yours: Some("mine".into()), new: Some("new".into()) };
        assert_eq!(merge(Some(&taken), &yours, &new)[0], Became::Both(both.clone()));
        assert_eq!(merge(None, &yours, &new)[0], Became::Both(Both { taken: None, ..both }));
        assert_eq!(merged(Some(&taken), &new, &new), Ok(new.clone().from_where(&new)));
        // One took it away, and the other one changed it.
        let gone = tile(json!({}), &[]);
        assert_eq!(merged(Some(&taken), &gone, &new), Err(vec![PAGE.to_owned()]));
        assert_eq!(merged(Some(&taken), &yours, &gone), Err(vec![PAGE.to_owned()]));
        // Nobody knows who changed what.
        assert_eq!(merged(None, &yours, &tile(json!({ "title": "N" }), &[(PAGE, "mine")])), Err(vec![MANIFEST.to_owned()]));
    }

    #[test]
    fn a_manifest_is_merged_field_by_field() {
        let taken = json!({ "title": "T", "size": { "w": 4, "h": 3 }, "refresh": { "command": "./refresh.sh", "every": "1h" }, "from": { "version": 1 } });
        let yours = json!({ "title": "Mine", "size": { "w": 4, "h": 3 }, "refresh": { "command": "./refresh.sh", "every": "1d" }, "takes": "a mail", "from": { "version": 1 } });
        let new = json!({ "title": "T", "description": "D", "size": { "w": 4, "h": 4 }, "refresh": { "command": "./refresh.sh --all", "every": "1h" }, "from": { "version": 2 } });
        let merged = manifest(taken, yours, new).unwrap();
        let wanted = json!({ "title": "Mine", "description": "D", "size": { "w": 4, "h": 4 }, "refresh": { "command": "./refresh.sh --all", "every": "1d" }, "takes": "a mail" });
        assert_eq!(merged.to_string(), wanted.to_string());
    }

    #[test]
    fn what_is_a_matter_of_taste_is_the_persons() {
        let on = |title, w, every, de: Value| json!({ "title": title, "size": { "w": w, "h": 3 }, "refresh": { "command": "./refresh.sh", "every": every }, "de": de });
        let merged = manifest(
            on("T", 4, "1h", json!({ "title": "T", "description": "D" })),
            on("Mine", 6, "1d", json!({ "title": "Meins", "description": "D" })),
            on("New", 5, "2h", json!({ "title": "Neu", "description": "E" })),
        );
        assert_eq!(merged, Some(on("Mine", 6, "1d", json!({ "title": "Meins", "description": "E" }))));
    }

    #[test]
    fn what_makes_a_tile_work_is_not_decided_where_both_changed_it() {
        let with = |field: &str, value: Value| json!({ "title": "T", field: value });
        for (field, taken, yours, new) in [
            ("refresh", json!({ "command": "a" }), json!({ "command": "b" }), json!({ "command": "c" })),
            ("refresh", json!({ "secrets": ["A"] }), json!({ "secrets": ["A", "B"] }), json!({ "secrets": ["A", "C"] })),
            ("setup", json!([]), json!([1]), json!([2])),
            ("project", json!("a"), json!("b"), json!("c")),
            // Each counted on by itself, so the same number says two things.
            (DATA_VERSION, json!(1), json!(2), json!(2)),
        ] {
            assert_eq!(manifest(with(field, taken), with(field, yours), with(field, new)), None, "{field}");
        }
        assert_eq!(manifest(json!({}), json!({ "jobs": { "a": 1 } }), json!({ "jobs": { "b": 2 } })), Some(json!({ "jobs": { "b": 2, "a": 1 } })));
        assert_eq!(manifest(json!({}), json!({ "jobs": { "a": 1 } }), json!({ "jobs": { "a": 2 } })), None);
    }

    #[test]
    fn a_merged_tile_says_where_the_new_version_is_from() {
        let new = tile(json!({ "title": "N", "from": { "entry": "st_todo", "version": 2 } }), &[]);
        let one = tile(json!({ "from": { "entry": "st_todo", "version": 1 }, "title": "M" }), &[]).from_where(&new);
        assert_eq!(one.text(MANIFEST).unwrap(), "{\n  \"title\": \"M\",\n  \"from\": {\n    \"entry\": \"st_todo\",\n    \"version\": 2\n  }\n}\n");
    }

    #[test]
    fn what_is_told_names_no_other_files() {
        let told = |both: Value| json!({ "tile": null, "byBuilder": false, "both": both, "unknown": true, "laidOut": false });
        let read = |told: Value| serde_json::from_value::<Told>(told).ok();
        let good = told(json!(["index.html", "refresh.sh"]));
        assert_eq!(serde_json::to_value(read(good.clone()).unwrap()).unwrap(), good);
        assert_eq!((read(told(json!(["<b>"]))), read(told(json!(vec!["job.sh"; 17])))), (None, None));
    }

    #[test]
    fn a_merged_tile_has_to_be_whole() {
        let fault = |manifest: Value, files: &[(&str, &str)]| tile(manifest, files).fault().unwrap_or_default();
        let good = json!({ "version": 1, "title": "T", "size": { "w": 4, "h": 3 }, "queries": { "a": { "sql": "select 1" } } });
        assert_eq!(fault(good.clone(), &[(PAGE, "")]), "");
        assert_eq!(fault(good.clone(), &[]), "there is no index.html");
        assert!(fault(json!({ "version": 1 }), &[(PAGE, "")]).starts_with("widget.json cannot be read: "));
        assert_eq!(fault(good.clone(), &[(PAGE, &"x".repeat(super::super::FILE_MAX_BYTES + 1))]), "index.html is larger than 256 KB");
        let mut job = good;
        job["jobs"] = json!({ "a": { "command": "./job.py now" }, "b": { "command": "python3 other.py" } });
        assert_eq!(fault(job.clone(), &[(PAGE, "")]), "widget.json names job.py, which is not there");
        assert_eq!(fault(job, &[(PAGE, ""), ("job.py", "")]), "");
    }
}
