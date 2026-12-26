//! What the files of a board are, wherever they are: on the hub's disk, or in the folder of a hub without accounts.

use std::io;
use std::iter;
use std::path::Path as FilePath;
use std::sync::Arc;

use serde::Deserialize;
use tilee_disk::{dir_is_real, names, sha256, unless_gone};
use tilee_rules::names::TileName;
use tilee_rules::problems::{Level, Problem};
use tilee_rules::said::Sentence;
use tilee_rules::say;
use tilee_rules::snapshot::{LOOKS_MAX, Path, TileFile};
use tilee_views::{Stored, StoredFile};

use crate::board::{Board, Files};
use crate::memory::Memory;

/// The board that these files make. Without any, `Err` has why.
pub(crate) fn board(files: Result<Files, Vec<Problem>>, memory: &Memory) -> Arc<Board> {
    let weigh = |bytes| memory.weigh(bytes);
    Arc::new(files.map_or_else(|problems| Board::without_files(problems, weigh), |files| Board::of(files, weigh)))
}

/// A view as the hub stored it; `None` when nothing was ever sent.
pub(crate) fn stored(stored: Option<Stored>, memory: &Memory) -> Arc<Board> {
    let Some(stored) = stored else { return board(Err(vec![problem(Level::Warning, ".", say!("problem.no_snapshot"))]), memory) };
    let damaged = |path: &str| problem(Level::Error, path, say!("problem.damaged"));
    let reported = reported(stored.problems.as_deref());
    // Nobody can say what the folder should hold, so nothing in it is shown.
    if stored.unrecorded.is_some() {
        return board(Err(iter::once(damaged(".snapshot.json")).chain(reported).collect()), memory);
    }
    let mut files = Files::default();
    for StoredFile { path, recorded, text } in stored.files {
        let Some(read) = Path::read(&path) else { continue };
        if let Path::Tile(tile, _) = &read {
            files.folders.insert(tile.clone());
        }
        match text {
            Some(text) => _ = files.texts.insert(read, memory.page(text, recorded.sha256)),
            None => files.problems.push(damaged(&path)),
        }
    }
    files.problems.extend(reported);
    board(Ok(files), memory)
}

/// What the workspace said was wrong when it sent the board, such as a file that it had to leave out.
pub(crate) fn reported(problems: Option<&str>) -> Vec<Problem> {
    #[derive(Deserialize)]
    struct Reported {
        level: String,
        file: String,
        message: String,
    }
    let reported: Vec<Reported> = problems.and_then(|problems| serde_json::from_str(problems).ok()).unwrap_or_default();
    let level = |level: &str| if level == "error" { Level::Error } else { Level::Warning };
    reported.into_iter().map(|Reported { level: how, file, message }| Problem { level: level(&how), file, message, message_said: None }).collect()
}

/// What the folder of a workspace has of a board.
pub(crate) fn folder(folder: &FilePath, memory: &Memory) -> Arc<Board> {
    let Ok(root) = folder.canonicalize() else {
        let message = format!("workspace directory not found: {} (run \"pnpm dev:init\" to create one)", folder.display());
        return board(Err(vec![problem(Level::Error, ".", Sentence::plain(message))]), memory);
    };
    let mut files = Files::default();
    let mut paths = vec![Path::Board, Path::Theme];
    let looks = names(&root.join("looks")).unwrap_or_default().into_iter().filter_map(|name| Path::read(&format!("looks/{name}")));
    paths.extend(looks.take(LOOKS_MAX));
    let tiles = root.join("widgets");
    for name in names(&tiles).unwrap_or_default().into_iter().filter(|name| !name.starts_with('.') && dir_is_real(&tiles.join(name))) {
        let Ok(tile) = TileName::try_from(name.as_str()) else {
            files.problems.push(problem(Level::Error, &format!("widgets/{name}"), say!("problem.widget_name")));
            continue;
        };
        paths.extend([Path::Tile(tile.clone(), TileFile::Manifest), Path::Tile(tile.clone(), TileFile::Page), Path::Playbook(tile.clone())]);
        files.folders.insert(tile);
    }
    for path in paths {
        match read_inside(&root, &path.to_string()) {
            Ok(Some(text)) => {
                let sha256 = sha256(text.as_bytes());
                files.texts.insert(path, memory.page(text, sha256));
            }
            Ok(None) => {}
            Err(why) => _ = files.unread.insert(path, why),
        }
    }
    board(Ok(files), memory)
}

/// The text of a file below `root`, `None` where there is none. A link may lead to another file in there, and never out
/// of it.
fn read_inside(root: &FilePath, path: &str) -> Result<Option<String>, Sentence> {
    let plain = |error: io::Error| Sentence::plain(error.to_string());
    let Some(file) = unless_gone(root.join(path).canonicalize().map(Some), None).map_err(plain)? else { return Ok(None) };
    if !file.starts_with(root) {
        return Err(Sentence::plain("links to a file outside the workspace"));
    }
    if !file.is_file() {
        return Err(say!("problem.not_a_file"));
    }
    let bytes = unless_gone(std::fs::read(file).map(Some), None).map_err(plain)?;
    Ok(bytes.map(|bytes| String::from_utf8_lossy(&bytes).into_owned()))
}

fn problem(level: Level, file: &str, what: Sentence) -> Problem {
    Problem { level, file: file.to_owned(), message: what.text, message_said: what.said }
}
