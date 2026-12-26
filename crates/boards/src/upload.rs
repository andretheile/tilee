//! A board as a workspace sends it, checked before anything of it is kept.

use std::collections::{BTreeMap, HashSet};
use std::fmt;

use axum::http::StatusCode;
use serde::de::{IgnoredAny, MapAccess, Visitor};
use serde::{Deserialize, Deserializer};
use serde_json::value::RawValue;
use tilee_kit::{Answer, Refusal, Time};
use tilee_rules::names::TileName;
use tilee_rules::problems::{Level, Problem};
use tilee_rules::snapshot::{FILE_MAX_BYTES, LOOKS_MAX, MAX_BYTES, NOT_TAKEN_MAX, PROBLEMS_MAX, Path, TILES_MAX, TileFile};
use tilee_rules::text::one_line;
use tilee_rules::{json, playbook};
use tilee_views::{Head, size_on_disk};

use crate::View;
use crate::texts::{Texts, TileTexts};

/// What an upload may be with everything around its files. In JSON a text can be longer than it is.
pub(crate) const MOST: usize = 2 * MAX_BYTES + 1024 * 1024;

/// A board to be kept.
#[derive(Clone, Default)]
pub(crate) struct Upload {
    /// The commit it is from, of a workspace.
    pub commit: Option<String>,
    pub files: BTreeMap<Path, String>,
    /// What the workspace found wrong with it, such as a file that it had to leave out.
    pub problems: Vec<Problem>,
    /// The files that the workspace did not take of the board that the hub handed over, each with why.
    pub not_taken: BTreeMap<Path, String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Body<'a> {
    #[serde(borrow)]
    commit: Option<&'a RawValue>,
    files: Files,
    #[serde(borrow)]
    problems: Option<&'a RawValue>,
    #[serde(borrow)]
    not_taken: Option<&'a RawValue>,
}

#[derive(Deserialize)]
struct Reported {
    level: String,
    file: String,
    message: String,
}

impl Upload {
    pub fn read(body: &[u8], view: View) -> Answer<Self> {
        let body = String::from_utf8_lossy(body);
        let body: Body = serde_json::from_str(body.trim_start_matches('\u{feff}')).map_err(|error| {
            if error.is_data() {
                Refusal::invalid("invalid_body", r#"expected { "commit": "<sha>", "files": { "<path>": "<text>" } }"#)
            } else {
                Refusal::invalid("invalid_json", "the body must be JSON")
            }
        })?;
        let files = body.files.checked(view)?;
        Ok(Self { commit: commit(body.commit)?, files, problems: problems(body.problems)?, not_taken: not_taken(body.not_taken)? })
    }

    /// A board that the hub changed itself, as the state `id` of its history.
    pub fn of(texts: &Texts, id: &str) -> Answer<Self> {
        let files = texts.files().iter().map(|(path, text)| (path.clone(), String::from(&**text))).collect();
        if texts.tiles().len() > TILES_MAX {
            return Err(too_many_tiles());
        }
        fits(&files)?;
        Ok(Self { commit: Some(id.to_owned()), files, ..Self::default() })
    }

    /// Whether it has a file of this tile.
    pub fn has(&self, tile: &TileName) -> bool {
        self.files.keys().any(|path| matches!(path, Path::Tile(of, _) if of == tile))
    }

    /// Puts these files in the place of the tile's. Whether it had others.
    pub fn keeps(&mut self, tile: &TileName, texts: TileTexts) -> bool {
        let files = [(TileFile::Manifest, texts.manifest), (TileFile::Page, texts.page)];
        files.into_iter().fold(false, |had_others, (file, text)| {
            let path = Path::Tile(tile.clone(), file);
            let before = match &text {
                Some(text) => self.files.insert(path, String::from(&**text)),
                None => self.files.remove(&path),
            };
            had_others | (before.as_deref() != text.as_deref())
        })
    }

    /// What is written down with its files.
    pub fn head(&self, now: Time) -> serde_json::Result<Head> {
        Ok(Head { commit: self.commit.clone(), uploaded_at: now.to_string(), problems: serde_json::to_string(&self.problems)? })
    }

    /// What it takes on the disk.
    pub fn size(&self) -> Answer<u64> {
        let files: Vec<_> = self.files.iter().map(|(path, text)| (path.to_string(), text.len() as u64)).collect();
        // Every time is as long as any other.
        Ok(size_on_disk(&self.head(Time(0))?, &files)?)
    }
}

/// The files of an upload. Whoever sends it may have put anything there, and as much of it as goes into a body: nothing
/// is kept of it from the first name on that no board has.
#[derive(Default)]
struct Files {
    texts: BTreeMap<Path, String>,
    refused: Option<Unfit>,
}

enum Unfit {
    NoText(String),
    NoPath(String),
    TooManyTiles,
    TooManyLooks,
}

impl<'de> Deserialize<'de> for Files {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Read;

        impl<'de> Visitor<'de> for Read {
            type Value = Files;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("the files by their paths")
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Files, A::Error> {
                let mut files = Files::default();
                let mut tiles: HashSet<TileName> = HashSet::new();
                let mut looks = 0;
                while let Some(name) = map.next_key::<String>()? {
                    let text: &RawValue = map.next_value()?;
                    // The same reading as everywhere: half a character that JavaScript let through is no reason to refuse.
                    let Ok(serde_json::Value::String(text)) = json::parse(text.get()) else {
                        files.refused = Some(Unfit::NoText(name));
                        break;
                    };
                    let Some(path) = Path::read(&name) else {
                        files.refused = Some(Unfit::NoPath(name));
                        break;
                    };
                    tiles.extend(path.tile().cloned());
                    if tiles.len() > TILES_MAX {
                        files.refused = Some(Unfit::TooManyTiles);
                        break;
                    }
                    looks += usize::from(matches!(path, Path::Look(_)));
                    if looks > LOOKS_MAX {
                        files.refused = Some(Unfit::TooManyLooks);
                        break;
                    }
                    files.texts.insert(path, text);
                }
                while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(files)
            }
        }

        deserializer.deserialize_map(Read)
    }
}

impl Files {
    fn checked(self, view: View) -> Answer<BTreeMap<Path, String>> {
        let start = |text: &str| text.chars().take(200).collect::<String>();
        let no_path = |path: &str| {
            let playbooks = if view == View::Draft { ", and playbooks/<name>.md" } else { " (a playbook only in a draft)" };
            let allowed = "board.json, theme.json, looks/<name>.json, widgets/<name>/index.html and widgets/<name>/widget.json";
            Refusal::invalid("invalid_path", format!("\"{}\" may not be uploaded: allowed are {allowed}{playbooks}", start(path)))
        };
        match self.refused {
            Some(Unfit::NoText(name)) => return Err(Refusal::invalid("invalid_body", format!("files[\"{}\"] must be a string", start(&name)))),
            Some(Unfit::NoPath(name)) => return Err(no_path(&name)),
            Some(Unfit::TooManyTiles) => return Err(too_many_tiles()),
            Some(Unfit::TooManyLooks) => return Err(too_many_looks()),
            None => {}
        }
        let mut texts = self.texts;
        if let Some(playbook) = texts.keys().find(|path| view == View::Published && matches!(path, Path::Playbook(_))) {
            return Err(no_path(&playbook.to_string()));
        }
        fits(&texts)?;
        // A playbook is of a tile, and goes when the tile does.
        let tiles: HashSet<TileName> = texts.keys().filter(|path| matches!(path, Path::Tile(..))).filter_map(Path::tile).cloned().collect();
        texts.retain(|path, _| !matches!(path, Path::Playbook(tile) if !tiles.contains(tile)));
        Ok(texts)
    }
}

pub(crate) fn too_large(code: &str, message: String) -> Refusal {
    Refusal::new(StatusCode::PAYLOAD_TOO_LARGE, code, message)
}

pub(crate) fn too_many_looks() -> Refusal {
    too_large("too_many_looks", format!("a board has at most {LOOKS_MAX} looks of its own; remove one first"))
}

fn too_many_tiles() -> Refusal {
    too_large("too_many_widgets", format!("the snapshot has more than {TILES_MAX} widgets; at most {TILES_MAX} are allowed"))
}

fn fits(texts: &BTreeMap<Path, String>) -> Answer<()> {
    for (path, text) in texts {
        let bytes = text.len();
        if bytes > FILE_MAX_BYTES {
            return Err(too_large("file_too_large", format!("{path} is {bytes} bytes; a file may have at most 1 MB")));
        }
        if matches!(path, Path::Playbook(_)) && bytes > playbook::MAX_BYTES {
            return Err(too_large("file_too_large", format!("{path} is {bytes} bytes; a playbook may have at most {}", playbook::MAX_BYTES)));
        }
    }
    let bytes: usize = texts.values().map(String::len).sum();
    if bytes > MAX_BYTES {
        return Err(too_large("snapshot_too_large", format!("the snapshot has {bytes} bytes; at most 8 MB are allowed")));
    }
    Ok(())
}

fn commit(said: Option<&RawValue>) -> Answer<Option<String>> {
    let Some(said) = said else { return Ok(None) };
    match serde_json::from_str::<String>(said.get()) {
        Ok(commit) if commit.is_empty() => Ok(None),
        Ok(commit) if is_commit(&commit) => Ok(Some(commit)),
        _ => Err(Refusal::invalid("invalid_body", "commit must be a commit sha")),
    }
}

/// The name of a commit, whole or its beginning.
pub(crate) fn is_commit(name: &str) -> bool {
    (4..=64).contains(&name.len()) && name.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// They are shown to the person and to the agent as they are, so each is a line of some length.
fn problems(said: Option<&RawValue>) -> Answer<Vec<Problem>> {
    let refused = |message: String| Refusal::invalid("invalid_body", message);
    let Some(said) = said else { return Ok(Vec::new()) };
    let said: Vec<&RawValue> = serde_json::from_str(said.get()).map_err(|_| refused(r#"problems must be an array of { "level", "file", "message" }"#.into()))?;
    if said.len() > PROBLEMS_MAX {
        return Err(refused(format!("problems may have at most {PROBLEMS_MAX} entries")));
    }
    let read = |(n, said): (usize, &RawValue)| {
        let form = || refused(format!(r#"problems[{n}] must be {{ "level": "error" or "warning", "file": "...", "message": "..." }}"#));
        let Reported { level, file, message } = serde_json::from_str(said.get()).map_err(|_| form())?;
        let level = match level.as_str() {
            "error" => Level::Error,
            "warning" => Level::Warning,
            _ => return Err(form()),
        };
        let (mut file, message) = (one_line(&file, 200), one_line(&message, 500));
        if message.is_empty() {
            return Err(refused(format!("problems[{n}].message must not be empty")));
        }
        if file.is_empty() {
            ".".clone_into(&mut file);
        }
        Ok(Problem { level, file, message, message_said: None })
    };
    said.into_iter().enumerate().map(read).collect()
}

/// What a person is shown of it too, so each reason is a line.
fn not_taken(said: Option<&RawValue>) -> Answer<BTreeMap<Path, String>> {
    #[derive(Deserialize)]
    struct NotTaken {
        path: String,
        reason: String,
    }
    let Some(said) = said else { return Ok(BTreeMap::new()) };
    let said: Vec<&RawValue> = serde_json::from_str(said.get())
        .ok()
        .filter(|said: &Vec<_>| said.len() <= NOT_TAKEN_MAX)
        .ok_or_else(|| Refusal::invalid("invalid_body", format!(r#"notTaken must be a list of at most {NOT_TAKEN_MAX} {{ "path", "reason" }}"#)))?;
    let read = |(n, said): (usize, &RawValue)| {
        let said: Option<NotTaken> = serde_json::from_str(said.get()).ok();
        let said = said.and_then(|said| Some((Path::read(&said.path).filter(|path| !matches!(path, Path::Playbook(_)))?, one_line(&said.reason, 300))));
        let (path, reason) = said.ok_or_else(|| Refusal::invalid("invalid_body", format!(r#"notTaken[{n}] must be {{ "path": a snapshot's path, "reason": "..." }}"#)))?;
        Ok((path, if reason.is_empty() { "not taken".to_owned() } else { reason }))
    };
    said.into_iter().enumerate().map(read).collect()
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn read(view: View, body: &Value) -> Result<Vec<String>, String> {
        let read = Upload::read(body.to_string().as_bytes(), view);
        read.map(|upload| upload.files.keys().map(Path::to_string).collect()).map_err(|refusal| refusal.to_string())
    }

    fn refused(body: &Value) -> String {
        read(View::Published, body).unwrap_err()
    }

    #[test]
    fn has_the_files_of_a_board_and_no_other() {
        let files = json!({ "theme.json": "{}", "board.json": "{}", "widgets/a/index.html": "<p>", "playbooks/a.md": "A", "playbooks/gone.md": "G" });
        // The playbook of no tile is left out.
        assert_eq!(read(View::Draft, &json!({ "commit": "", "files": files, "later": [1] })).unwrap(), ["board.json", "theme.json", "widgets/a/index.html", "playbooks/a.md"]);
        assert_eq!(
            refused(&json!({ "files": files })),
            "invalid_path: \"playbooks/a.md\" may not be uploaded: allowed are board.json, theme.json, looks/<name>.json, widgets/<name>/index.html and widgets/<name>/widget.json (a playbook only in a draft)"
        );
        assert!(refused(&json!({ "files": { "widgets/a/../b": "" } })).starts_with("invalid_path: \"widgets/a/../b\" may not"));
        assert_eq!(refused(&json!({ "files": { "board.json": 1 } })), "invalid_body: files[\"board.json\"] must be a string");
        for body in [json!([]), json!({}), json!({ "files": [] })] {
            assert_eq!(refused(&body), r#"invalid_body: expected { "commit": "<sha>", "files": { "<path>": "<text>" } }"#);
        }
        assert_eq!(Upload::read(b"{", View::Draft).err().unwrap().to_string(), "invalid_json: the body must be JSON");
        assert_eq!(refused(&json!({ "files": {}, "commit": "HEAD" })), "invalid_body: commit must be a commit sha");
        // Half a character, as a text that JavaScript cut has it.
        let half = Upload::read(br#"{ "files": { "board.json": "a\ud83d" } }"#, View::Draft).unwrap();
        assert_eq!(half.files[&Path::Board], "a\u{fffd}");
    }

    #[test]
    fn is_of_a_size() {
        let tiles = |count: usize| (0..count).map(|n| (format!("widgets/t{n}/widget.json"), json!("{}"))).collect::<serde_json::Map<_, _>>();
        assert_eq!(read(View::Published, &json!({ "files": tiles(200) })).unwrap().len(), 200);
        assert_eq!(refused(&json!({ "files": tiles(201) })), "too_many_widgets: the snapshot has more than 200 widgets; at most 200 are allowed");
        let text = |bytes| "x".repeat(bytes);
        assert_eq!(refused(&json!({ "files": { "board.json": text(FILE_MAX_BYTES + 1) } })), "file_too_large: board.json is 1048577 bytes; a file may have at most 1 MB");
        let long = json!({ "files": { "playbooks/a.md": text(12_001) } });
        assert_eq!(read(View::Draft, &long).unwrap_err(), "file_too_large: playbooks/a.md is 12001 bytes; a playbook may have at most 12000");
        let large: serde_json::Map<_, _> = (0..9).map(|n| (format!("widgets/t{n}/index.html"), json!(text(1_000_000)))).collect();
        assert_eq!(refused(&json!({ "files": large })), "snapshot_too_large: the snapshot has 9000000 bytes; at most 8 MB are allowed");
    }

    #[test]
    fn says_what_the_workspace_found_wrong() {
        let problem = json!({ "level": "warning", "file": " a\nb ", "message": "m".repeat(600) });
        let upload = |problems: Value| Upload::read(json!({ "files": {}, "problems": problems }).to_string().as_bytes(), View::Draft);
        let read = upload(json!([problem, { "level": "error", "file": "", "message": "x" }])).unwrap().problems;
        assert_eq!((read[0].file.as_str(), read[0].message.len(), read[1].file.as_str(), read[1].level), ("a b", 500, ".", Level::Error));
        let refused = |problems| upload(problems).err().unwrap().to_string();
        assert_eq!(refused(json!({})), r#"invalid_body: problems must be an array of { "level", "file", "message" }"#);
        assert_eq!(refused(json!([problem, 1])), r#"invalid_body: problems[1] must be { "level": "error" or "warning", "file": "...", "message": "..." }"#);
        assert_eq!(refused(json!([{ "level": "error", "file": "a", "message": "\n" }])), "invalid_body: problems[0].message must not be empty");
        assert_eq!(refused(vec![problem; 51].into()), "invalid_body: problems may have at most 50 entries");
    }
}
