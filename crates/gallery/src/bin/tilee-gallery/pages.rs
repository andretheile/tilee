//! The pages of tiles as a hub makes them, for tests that show them without a hub.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_document::{Documents, ScriptsFrom, Tile, in_language};
use tilee_gallery::Starters;
use tilee_rules::Language;
use tilee_rules::clock::Zone;

#[derive(Serialize)]
struct Starter<'a> {
    files: Vec<Value>,
    pages: BTreeMap<&'a str, String>,
    examples: BTreeMap<&'a str, Value>,
}

/// Every starter by its name: the `files` that a take writes, and in each language its page and what its preview shows
/// at the moment `now`.
pub fn starters(starters: &Starters, now: i64, zone: &Zone) -> String {
    let named = starters.iter().map(|starter| {
        let name: &str = starter.name();
        let files = starter.files();
        let page = files.iter().find(|file| file.path == "index.html").map_or("", |file| &file.content);
        let of = Starter {
            files: files.iter().map(|file| json!({ "path": file.path, "content": file.content })).collect(),
            pages: Language::ALL.iter().map(|&language| (language.as_str(), in_language(page, language))).collect(),
            examples: Language::ALL.iter().map(|&language| (language.as_str(), starter.example(language, now, zone))).collect(),
        };
        (name, of)
    });
    serde_json::to_string(&named.collect::<BTreeMap<_, _>>()).expect("texts and examples are JSON")
}

/// A tile as somebody looks at it, on a server with these origins.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Shown {
    board_origin: String,
    tiles_origin: String,
    name: String,
    page: String,
    language: Option<Language>,
    theme: Value,
    look: String,
    pictures: BTreeMap<String, String>,
}

/// The document of the tile that `shown` tells of in JSON, with the headers it is served with.
pub fn document(shown: &str) -> Result<String, String> {
    let shown: Shown = serde_json::from_str(shown).map_err(|error| format!("what is to be shown is not told as it should be: {error}"))?;
    let documents = Documents::new(&shown.board_origin, &shown.tiles_origin, ScriptsFrom::Hub);
    let tile = Tile { name: &shown.name, page: &shown.page, language: shown.language, theme: &shown.theme, look: &shown.look, pictures: &shown.pictures, lacks_scripts: false };
    let headers: BTreeMap<_, _> = documents.headers().iter().map(|(name, value)| (*name, value)).collect();
    let document = documents.answer("", None, &tile, |_| false).document;
    Ok(json!({ "headers": headers, "document": document }).to_string())
}
