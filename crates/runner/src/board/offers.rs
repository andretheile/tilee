//! The copies of tiles that the builder prepared for the library, `offers/<tile>/`, as the latest commit has them.
//!
//! The hub shows such a copy to its owner and judges it, and what they offer is made of exactly these files. The runner says
//! what it alone can see: what in the folder is no file of a copy, and where the value of a secret stands. That value is
//! taken out before the file goes up.

use std::collections::{BTreeMap, BTreeSet};

use futures_util::FutureExt as _;
use futures_util::future::BoxFuture;
use serde::{Deserialize, Serialize};
use tilee_rules::hash::sha256;
use tilee_rules::names::TileName;
use tilee_rules::secrets::SecretName;
use tilee_rules::taken::{self, FILE_MAX_BYTES, MAX_BYTES, is_entry_file};
use tilee_workspace::find::{Found, Type};
use tilee_workspace::refusal::Result as Done;

use super::Board;
use crate::hub::Hub;
use crate::repo::Place;
use crate::reports::{NotSent, Pieces, Report};
use crate::secrets::Values;

const PATH: &str = "/api/workspace/offers";
/// The first ones by their names go up.
const COPIES_MAX: usize = 50;

#[derive(Debug, Default, PartialEq, Serialize)]
struct Copy {
    files: Vec<taken::File>,
    problems: Vec<Problem>,
}

#[derive(Debug, PartialEq, Serialize)]
struct Problem {
    file: String,
    line: Option<usize>,
    reason: Reason,
    #[serde(skip_serializing_if = "Option::is_none")]
    secret: Option<SecretName>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Reason {
    NotAllowed,
    Link,
    TooLarge,
    TooLargeTotal,
    NotText,
    SecretValue,
}

impl Copy {
    /// Of what is in the folder, with the bytes of the files that a copy may have.
    fn of(found: &[Found], contents: &BTreeMap<String, Vec<u8>>, secrets: &Values) -> Self {
        let mut copy = Self::default();
        for entry in found {
            let name = entry.name();
            match entry.r#type {
                Type::Dir => copy.refuse(format!("{name}/"), Reason::NotAllowed),
                Type::Link => copy.refuse(name, Reason::Link),
                Type::File if is_entry_file(name) => copy.add(name, contents.get(&entry.path), secrets),
                Type::File | Type::Other => copy.refuse(name, Reason::NotAllowed),
            }
        }
        if copy.files.iter().map(|file| file.content.len()).sum::<usize>() > MAX_BYTES {
            copy.files.clear();
            copy.refuse(".", Reason::TooLargeTotal);
        }
        copy
    }

    fn add(&mut self, name: &str, content: Option<&Vec<u8>>, secrets: &Values) {
        // Only the small ones were read.
        let Some(content) = content else { return self.refuse(name, Reason::TooLarge) };
        let Ok(text) = str::from_utf8(content) else { return self.refuse(name, Reason::NotText) };
        let of_secret = |(line, secret): (usize, &SecretName)| Problem { file: name.to_owned(), line: Some(line), reason: Reason::SecretValue, secret: Some(secret.clone()) };
        self.problems.extend(secrets.lines_in(text).into_iter().map(of_secret));
        self.files.push(taken::File { path: name.to_owned(), content: secrets.taken_out_of(text) });
    }

    fn refuse(&mut self, file: impl Into<String>, reason: Reason) {
        self.problems.push(Problem { file: file.into(), line: None, reason, secret: None });
    }

    fn hash(&self) -> String {
        sha256(serde_json::to_vec(self).unwrap_or_default())
    }
}

impl Board {
    /// The copy of a tile as it is in the folder now, in the form in which the hub judges it. `None` where there is none.
    pub async fn prepared(&self, tile: &TileName) -> Done<Option<impl Serialize + use<>>> {
        #[derive(Serialize)]
        struct Prepared {
            widget: TileName,
            #[serde(flatten)]
            copy: Copy,
        }
        let folder = format!("offers/{tile}");
        let found = self.repository.find(Place::Folder, &[&folder, &format!("{folder}/*")]).await?;
        let (itself, inside): (Vec<_>, Vec<_>) = found.into_iter().partition(|found| found.path == folder);
        let Some(itself) = itself.first() else { return Ok(None) };
        let copy = match itself.r#type {
            Type::Dir => {
                let files: Vec<_> = inside.iter().filter(|entry| is_entry_file(entry.name())).cloned().collect();
                let contents = self.repository.read(Place::Folder, &files, FILE_MAX_BYTES as u64).await?;
                Copy::of(&inside, &contents, &self.secrets.values())
            }
            other => {
                let mut copy = Copy::default();
                copy.refuse(".", if other == Type::Link { Reason::Link } else { Reason::NotAllowed });
                copy
            }
        };
        Ok(Some(Prepared { widget: tile.clone(), copy }))
    }
}

pub struct Offers {
    board: Board,
    has: Option<Pieces>,
}

impl Offers {
    pub fn new(board: Board) -> Self {
        Self { board, has: None }
    }

    async fn known(hub: &Hub) -> Result<Pieces, NotSent> {
        #[derive(Deserialize)]
        struct Answer {
            offers: Vec<Offer>,
        }
        #[derive(Deserialize)]
        struct Offer {
            widget: String,
            hash: String,
        }
        let Answer { offers } = hub.get(PATH).await?;
        Ok(Pieces::at(PATH, offers.into_iter().map(|Offer { widget, hash }| (widget, hash)).collect()))
    }

    /// The folders of a commit that are of copies, each with what is in it.
    async fn folders(&self, commit: &str) -> Result<BTreeMap<TileName, Vec<Found>>, NotSent> {
        let (mut folders, mut others) = (BTreeMap::<_, Vec<_>>::new(), BTreeSet::new());
        for found in self.board.repository.find(Place::Commit(commit), &["offers/*/*"]).await? {
            let Some(folder) = found.path.split('/').nth(1) else { continue };
            match TileName::try_from(folder) {
                Ok(tile) => folders.entry(tile).or_default().push(found),
                Err(_) => drop(others.insert(folder.to_owned())),
            }
        }
        for folder in others {
            self.board.log.warn("offers.skipped", &[("folder", &folder), ("reason", &"not a widget name")]);
        }
        if folders.len() > COPIES_MAX {
            self.board.log.warn("offers.too-many", &[("found", &folders.len()), ("uploaded", &COPIES_MAX)]);
        }
        Ok(folders.into_iter().take(COPIES_MAX).collect())
    }
}

impl Report for Offers {
    fn send<'a>(&'a mut self, hub: &'a Hub, anew: bool) -> BoxFuture<'a, Result<bool, NotSent>> {
        #[derive(Serialize)]
        struct Body<'a> {
            commit: &'a str,
            #[serde(flatten)]
            copy: &'a Copy,
            hash: &'a str,
        }
        async move {
            let Board { repository, secrets, log, .. } = &self.board;
            let known = self.has.take().filter(|_| !anew);
            let mut has = if let Some(known) = known { known } else { Self::known(hub).await? };
            let commit = repository.latest().await?.unwrap_or_default();
            let folders = self.folders(&commit).await?;
            let files: Vec<_> = folders.values().flatten().filter(|entry| is_entry_file(entry.name())).cloned().collect();
            let contents = repository.read(Place::Commit(&commit), &files, FILE_MAX_BYTES as u64).await?;
            let secrets = secrets.values();
            let mut is_sent = false;
            for (tile, found) in &folders {
                let copy = Copy::of(found, &contents, &secrets);
                let hash = copy.hash();
                if !has.knows(tile, &hash) {
                    let sent = hub.put(&has.path(tile), &Body { commit: &commit, copy: &copy, hash: &hash }).await;
                    match has.note(tile, &hash, sent)? {
                        Some(refused) => log.warn("offers.rejected", &[("widget", tile), ("error", &refused)]),
                        None => is_sent = true,
                    }
                }
            }
            is_sent |= has.keep(hub, |name| folders.keys().any(|tile| **tile == *name)).await?;
            self.has = Some(has);
            Ok(is_sent)
        }
        .boxed()
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn found(name: &str, r#type: Type) -> Found {
        Found { path: format!("offers/clock/{name}"), r#type, executable: false, size: 0, mark: String::new() }
    }

    #[test]
    fn what_is_no_file_of_a_copy_is_named_and_a_secret_goes_nowhere() {
        let entries = ["connect.sh", "index.html", "job.py", "notes.txt", "refresh.py", "sub", "widget.json"];
        let kinds = [Type::Link, Type::File, Type::File, Type::File, Type::File, Type::Dir, Type::File];
        let found: Vec<_> = entries.into_iter().zip(kinds).map(|(name, r#type)| found(name, r#type)).collect();
        let contents = [("index.html", &b"<p>\n<p>a-long-value</p>"[..]), ("refresh.py", b"\xff"), ("widget.json", b"{}")];
        let contents = contents.map(|(name, content)| (format!("offers/clock/{name}"), content.to_owned())).into();
        let copy = Copy::of(&found, &contents, &Values::one("API_KEY", "a-long-value"));
        let expected = json!({
            "files": [{ "path": "index.html", "content": "<p>\n<p>[secret API_KEY]</p>" }, { "path": "widget.json", "content": "{}" }],
            "problems": [
                { "file": "connect.sh", "line": null, "reason": "link" },
                { "file": "index.html", "line": 2, "reason": "secret_value", "secret": "API_KEY" },
                { "file": "job.py", "line": null, "reason": "too_large" },
                { "file": "notes.txt", "line": null, "reason": "not_allowed" },
                { "file": "refresh.py", "line": null, "reason": "not_text" },
                { "file": "sub/", "line": null, "reason": "not_allowed" },
            ],
        });
        assert_eq!(serde_json::to_value(&copy).unwrap(), expected);
    }

    #[test]
    fn a_copy_that_nobody_could_take_goes_without_its_files() {
        let names = ["index.html", "refresh.py", "widget.json"];
        let contents = names.map(|name| (format!("offers/clock/{name}"), vec![b'x'; FILE_MAX_BYTES])).into();
        let copy = Copy::of(&names.map(|name| found(name, Type::File)), &contents, &Values::one("API_KEY", "a-long-value"));
        assert_eq!(serde_json::to_value(&copy).unwrap(), json!({ "files": [], "problems": [{ "file": ".", "line": null, "reason": "too_large_total" }] }));
    }
}
