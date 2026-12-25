//! The board's files for its owner to take along: those of the latest commit, in one piece, for the hub to make an archive of.
//!
//! What cannot go along is named with why, so that the archive says it. A file whose name starts with a dot is left out
//! without a word: no list of what the archive has promises one.

use std::ops::Not;

use serde::Serialize;
use tilee_rules::names::TileName;
use tilee_rules::snapshot;
use tilee_rules::text::{cut, is_hidden_in_name};
use tilee_rules::tile_files::{Fault, Files};
use tilee_workspace::find::Found;
use tilee_workspace::refusal::Result;

use super::Board;
use crate::hub::Id;
use crate::repo::Place;
use crate::triggers::Answer;

const TAKEN: [&str; 4] = ["board.json", "theme.json", "looks/*", "widgets/*/**"];
/// The first line may have 256 KB. So much of it is for the files that go along, and the rest for those that do not.
const LISTED_MAX: usize = (256 - 96) << 10;
const LEFT_MAX: usize = 200;
const LEFT_NAME_MAX: usize = 100;
const ERROR_MAX: usize = 300;

/// The line that comes before the files' bytes.
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Line {
    version: u8,
    /// Empty while there is none.
    commit: String,
    files: Vec<Listed>,
    left: Vec<Left>,
    /// How many more were left out than are named.
    #[serde(skip_serializing_if = "is_none")]
    left_more: usize,
}

#[derive(Serialize)]
struct Listed {
    path: String,
    size: usize,
    #[serde(skip_serializing_if = "Not::not")]
    exec: bool,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
struct Left {
    path: String,
    why: &'static str,
}

#[expect(clippy::trivially_copy_pass_by_ref, reason = "serde asks for a reference")]
fn is_none(count: &usize) -> bool {
    *count == 0
}

impl Line {
    fn leave(&mut self, path: &str, why: &'static str) {
        if self.left.len() < LEFT_MAX {
            let shown = path.replace(is_hidden_in_name, "?");
            self.left.push(Left { path: cut(&shown, LEFT_NAME_MAX).into_owned(), why });
        } else {
            self.left_more += 1;
        }
    }

    /// Those of these files that go along.
    fn choose(&mut self, found: Vec<Found>) -> Vec<Found> {
        let (mut files, mut listed) = (Files::for_archive(), 0);
        let mut chosen = Vec::new();
        for file in found.into_iter().filter(|file| is_of_board(&file.path)) {
            let why = if file.is_file() { files.add(&file.path, file.size).err().map(word) } else { Some("link") };
            let line = serde_json::to_string(&Listed { path: file.path.clone(), size: usize::try_from(file.size).unwrap_or(usize::MAX), exec: true });
            let length = line.map_or(0, |line| line.len() + 1);
            match why {
                Some(why) => self.leave(&file.path, why),
                None if listed + length > LISTED_MAX => self.leave(&file.path, "too_many"),
                None => {
                    listed += length;
                    chosen.push(file);
                }
            }
        }
        chosen
    }
}

/// Whether a file is one that the archive is said to have: of the board itself, a look, or of a tile, and not hidden.
fn is_of_board(path: &str) -> bool {
    if path.split('/').any(|name| name.starts_with('.')) {
        return false;
    }
    match path.split_once('/') {
        Some(("widgets", rest)) => rest.split('/').next().is_some_and(|tile| TileName::try_from(tile).is_ok()),
        _ => snapshot::Path::read(path).is_some(),
    }
}

/// The hub's word for why a file is left out.
fn word(fault: Fault) -> &'static str {
    match fault {
        Fault::Name(_) => "name",
        Fault::SameName => "same_name",
        Fault::TooLarge => "too_large",
        Fault::TooMany => "too_many",
        Fault::TooMuch => "total",
    }
}

impl Board {
    /// Sends them to the hub, or why there are none.
    pub(super) async fn export(self, id: Id) -> Answer {
        let body = self.archive().await.unwrap_or_else(|refusal| {
            #[derive(Serialize)]
            struct Failed {
                version: u8,
                error: String,
            }
            line(&Failed { version: 1, error: cut(&refusal.message, ERROR_MAX).into_owned() })
        });
        match self.hub.put_bytes(&format!("/api/workspace/export/{id}"), body).await {
            Ok(()) => Answer::yes(),
            Err(failure) => Answer::failed(failure.to_string()),
        }
    }

    async fn archive(&self) -> Result<Vec<u8>> {
        // What the person arranged a moment ago is to be in the latest commit.
        drop(self.turn().await);
        let mut head = Line { version: 1, ..Line::default() };
        let mut contents = Vec::new();
        if let Some(commit) = self.repository.latest().await? {
            let place = Place::Commit(&commit);
            let mut found = self.repository.find(place, &TAKEN).await?;
            // An older hub would refuse the whole archive because of them.
            found.retain(|file| self.takes_looks.get() || !file.path.starts_with("looks/"));
            let chosen = head.choose(found);
            let mut read = self.repository.read(place, &chosen, u64::MAX).await?;
            let secrets = self.secrets.values();
            for Found { path, executable, .. } in chosen {
                let Some(content) = read.remove(&path) else { continue };
                if secrets.first_in(&String::from_utf8_lossy(&content)).is_some() {
                    head.leave(&path, "secret");
                    continue;
                }
                head.files.push(Listed { path, size: content.len(), exec: executable });
                contents.push(content);
            }
            head.commit = commit;
        }
        let mut body = line(&head);
        contents.iter().for_each(|content| body.extend_from_slice(content));
        Ok(body)
    }
}

fn line(of: &impl Serialize) -> Vec<u8> {
    let mut line = serde_json::to_vec(of).unwrap_or_default();
    line.push(b'\n');
    line
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use tilee_workspace::find::Type;

    use super::*;

    fn found(path: &str, r#type: Type, size: u64) -> Found {
        Found { path: path.into(), r#type, executable: false, size, mark: String::new() }
    }

    #[test]
    fn what_cannot_go_along_is_named_with_why() {
        let file = |path: &str| found(path, Type::File, 1);
        let mut head = Line::default();
        let files = [
            file("board.json"),
            file("looks/cookbook.json"),
            file("looks/notes.txt"),
            file("widgets/clock/index.html"),
            file("widgets/clock/INDEX.html"),
            file("widgets/clock/a:b"),
            file("widgets/clock/a\u{202e}b"),
            file("widgets/clock/.env"),
            file("widgets/Not a tile/index.html"),
            found("widgets/clock/link", Type::Link, 1),
            found("widgets/clock/film.mp4", Type::File, 6 << 20),
        ];
        let chosen: Vec<_> = head.choose(files.into()).into_iter().map(|file| file.path).collect();
        assert_eq!(chosen, ["board.json", "looks/cookbook.json", "widgets/clock/index.html"]);
        let left = [("INDEX.html", "same_name"), ("a:b", "name"), ("a?b", "name"), ("link", "link"), ("film.mp4", "too_large")];
        assert_eq!(head.left, left.map(|(name, why)| Left { path: format!("widgets/clock/{name}"), why }));
        assert_eq!(json!(head).get("leftMore"), None);
    }

    #[test]
    fn the_first_line_stays_short_enough() {
        let mut head = Line::default();
        let chosen = head.choose((0..3000).map(|n| found(&format!("widgets/clock/{}{n}", "long/".repeat(9)), Type::File, 1)).collect());
        head.files = chosen.iter().map(|file| Listed { path: file.path.clone(), size: 1, exec: true }).collect();
        assert!((1000..2000).contains(&chosen.len()), "{}", chosen.len());
        assert_eq!((head.left.len(), head.left_more), (LEFT_MAX, 3000 - chosen.len() - LEFT_MAX));
        assert!(line(&head).len() < 256 << 10);
    }
}
