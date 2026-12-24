//! What a hub makes of a tile's or a board's files, asked without a hub: for the tests of what has to agree with it and is
//! not part of it, `bin/board` of the workspaces and the tiles of the gallery. `e2e/api/support/files.ts` asks.

use std::collections::{BTreeMap, HashMap, HashSet};

use serde::Deserialize;
use serde_json::{Value, json};
use tilee_document::{Documents, ScriptsFrom, Tile};
use tilee_rules::board::Board;
use tilee_rules::manifest::Manifest;
use tilee_rules::problems::Problems;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum Question {
    /// How a `widget.json` is read.
    Manifest { file: String, text: String },
    /// How a `board.json` is read, on an account that has these tiles.
    Board { text: String, tiles: HashSet<String> },
    /// The document that shows a tile, with what is sent beside it.
    #[serde(rename_all = "camelCase")]
    Document {
        board_origin: String,
        tiles_origin: String,
        name: String,
        page: String,
        language: Option<String>,
        theme: Value,
        #[serde(default)]
        look: String,
        pictures: BTreeMap<String, String>,
    },
}

impl Question {
    pub fn answer(self) -> Value {
        let mut problems = Problems::default();
        match self {
            Self::Manifest { file, text } => {
                let manifest = Manifest::read(&text, &file, &mut problems);
                json!({ "manifest": manifest, "problems": problems.list() })
            }
            Self::Board { text, tiles } => {
                Board::read(&text, |name| tiles.contains(name), &mut problems);
                json!({ "problems": problems.list() })
            }
            Self::Document { board_origin, tiles_origin, name, page, language, theme, look, pictures } => {
                let documents = Documents::new(&board_origin, &tiles_origin, ScriptsFrom::Hub);
                let language = language.and_then(|language| language.parse().ok());
                let tile = Tile { name: &name, page: &page, language, theme: &theme, look: &look, pictures: &pictures, lacks_scripts: false };
                let headers: HashMap<_, _> = documents.headers().iter().cloned().collect();
                json!({ "headers": headers, "document": documents.answer("", None, &tile, |_| false).document })
            }
        }
    }
}
