//! What a hub makes of a tile's or a board's files, asked without a hub: for the tests of what has to agree with it and is
//! not part of it, such as `bin/board` of the workspaces. `e2e/api/support/files.ts` asks.

use std::collections::HashSet;

use serde::Deserialize;
use serde_json::{Value, json};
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
        }
    }
}
