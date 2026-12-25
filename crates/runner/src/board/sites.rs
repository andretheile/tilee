//! The sites of the workspace, `sites/<name>/`: as they are in the folder (the draft), and as the latest commit has them
//! (published). Each goes up whole, on a path of its own.
//!
//! A site that breaks a rule does not go: the draft is without it then, and of the published one its last good version stays.
//! All of a site can be many megabytes, so it is read only when something in its folder is another than the last time, or
//! when the hub lacks what it came to.

use std::collections::BTreeMap;
use std::time::Duration;

use futures_util::FutureExt as _;
use futures_util::future::BoxFuture;
use serde::{Deserialize, Serialize};
use tilee_net::StatusCode;
use tilee_rules::hash::sha256;
use tilee_rules::names::TileName;
use tilee_rules::problems::{Level, Problem};
use tilee_rules::site::{self, FILE_MAX_BYTES, Fault, MANIFEST, SITES_MAX, Site};
use tilee_workspace::find::{Found, Type};
use tilee_workspace::refusal::Result;

use super::Board;
use super::unsent::error;
use crate::hub::{Hub, HubFailure};
use crate::repo::Place;
use crate::reports::{Kind, NotSent, Pieces, Report};

const PATH: &str = "/api/workspace/sites";

pub struct Sites {
    board: Board,
    draft: View,
    published: View,
}

#[derive(Default)]
struct View {
    /// What the hub has, once it said so.
    has: Option<Pieces>,
    seen: BTreeMap<TileName, Seen>,
    wrong: Vec<Wrong>,
}

/// What a site came to the last time.
struct Seen {
    /// Another one when anything in its folder is another.
    mark: String,
    /// The hash of what goes up.
    came_to: Result<String, Wrong>,
}

/// Why a site does not go: the file that it is about, and what is wrong with it.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Wrong {
    file: String,
    why: String,
}

impl Wrong {
    fn new(file: impl Into<String>, why: impl Into<String>) -> Self {
        Self { file: file.into(), why: why.into() }
    }

    /// The same as the rules for a site say it. The person reads it beside the file's path.
    fn by_rule(folder: &str, fault: Fault) -> Self {
        let megabytes = |bytes: u64| format!("{:.2} MB", bytes as f64 / f64::from(1 << 20));
        let (file, why) = match fault {
            Fault::NoManifest => (Some(MANIFEST.into()), format!("a site needs a {MANIFEST} beside its files: {{ \"version\": 1, \"title\", \"entry\": \"index.html\" }}")),
            Fault::LargeManifest => (Some(MANIFEST.into()), fault.to_string()),
            Fault::Manifest(why) => (Some(MANIFEST.into()), why),
            Fault::NoEntry(entry) => (Some(MANIFEST.into()), format!("it names \"{entry}\" as the entry, which is not a file of the site")),
            Fault::TooMany(_) => (None, fault.to_string()),
            Fault::TooMuch(bytes) => (None, format!("the site has {}; a site has at most 16 MB", megabytes(bytes))),
            Fault::Hidden(path) => (Some(path), "its name, or a folder on its way, starts with a dot, and a site has no such file".into()),
            Fault::Kind(path) => (Some(path), format!("a site has only {} files", site::endings())),
            Fault::Path(path) => (Some(path), "a path of a site has letters, digits and . _ - ~ @ + only, at most 10 folders and 200 characters".into()),
            Fault::Twice(path) => (Some(path), "it is there twice".into()),
            Fault::Large { path, size } => (Some(path), format!("larger than 1 MB ({})", megabytes(size))),
            Fault::FileAndFolder { file, inside } if file == MANIFEST => (Some(inside), format!("{MANIFEST} is the site's manifest, and no folder has its name")),
            Fault::FileAndFolder { file, inside } => (Some(inside), format!("\"{file}\" is a file of the site too, and a name is a file or a folder, not both")),
        };
        Self::new(file.map_or_else(|| folder.to_owned(), |file| format!("{folder}/{file}")), why)
    }
}

/// A site as it goes up.
struct Built {
    manifest: String,
    files: BTreeMap<String, Vec<u8>>,
}

impl Built {
    /// Of the files in a site's folder, by their paths there.
    fn of(folder: &str, mut files: BTreeMap<String, Vec<u8>>) -> Result<Self, Wrong> {
        let manifest = files.remove(MANIFEST).map(|manifest| String::from_utf8_lossy(&manifest).into_owned());
        let sizes: Vec<_> = files.iter().map(|(path, bytes)| (path.as_str(), bytes.len() as u64)).collect();
        Site::read(sizes, manifest.as_deref()).map_err(|fault| Wrong::by_rule(folder, fault))?;
        Ok(Self { manifest: manifest.unwrap_or_default(), files })
    }

    fn hash(&self) -> String {
        let files = self.files.iter().map(|(path, bytes)| format!("{path}\0{}\0{}\0", bytes.len(), sha256(bytes)));
        sha256(format!("site\0{}\0{}", self.manifest, files.collect::<String>()))
    }

    /// A line of JSON that names the files, and then their bytes, one after another.
    fn body(&self, commit: &str, hash: &str) -> Vec<u8> {
        #[derive(Serialize)]
        struct File<'a> {
            path: &'a str,
            size: usize,
        }
        #[derive(Serialize)]
        struct Header<'a> {
            version: u8,
            commit: &'a str,
            hash: &'a str,
            site: &'a str,
            files: Vec<File<'a>>,
        }
        let files = self.files.iter().map(|(path, bytes)| File { path, size: bytes.len() }).collect();
        let mut body = serde_json::to_vec(&Header { version: 1, commit, hash, site: &self.manifest, files }).unwrap_or_default();
        body.push(b'\n');
        body.extend(self.files.values().flatten());
        body
    }
}

/// The folders at a place that are sites, and what is wrong with the others.
async fn names(board: &Board, place: Place<'_>) -> Result<(Vec<TileName>, Vec<Wrong>)> {
    let (mut names, mut wrong) = (Vec::new(), Vec::new());
    let mut found = board.repository.find(place, &["sites", "sites/*"]).await?;
    found.sort_by(|a, b| a.path.cmp(&b.path));
    for Found { path, r#type, .. } in found {
        match (path.strip_prefix("sites/"), r#type) {
            (None, Type::Dir) | (Some(_), Type::File | Type::Other) => {}
            // Of a commit that is no site's file.
            (Some(_), Type::Link) if matches!(place, Place::Commit(_)) => {}
            (None, _) => wrong.push(Wrong::new(path, "sites must be a folder, with one folder in it for each site")),
            (Some(_), Type::Link) => wrong.push(Wrong::new(path, "a site is a folder, not a symbolic link")),
            (Some(name), Type::Dir) => match TileName::try_from(name) {
                Err(_) => wrong.push(Wrong::new(path, "not a site name: lowercase letters, digits and hyphens, at most 40 characters")),
                Ok(_) if names.len() >= SITES_MAX => wrong.push(Wrong::new(path, format!("an account has at most {SITES_MAX} sites"))),
                Ok(name) => names.push(name),
            },
        }
    }
    Ok((names, wrong))
}

/// Reads a site, unless what is found of it says already that it does not go.
async fn read(board: &Board, place: Place<'_>, folder: &str, found: &[Found]) -> Result<Result<Built, Wrong>> {
    let inside = |path: &str| path.strip_prefix(folder).unwrap_or(path).trim_start_matches('/').to_owned();
    for file in found {
        match file.r#type {
            Type::File => {}
            Type::Link => return Ok(Err(Wrong::new(&file.path, "it is a symbolic link, and a site has none (a link could lead out of the folder)"))),
            Type::Dir | Type::Other => return Ok(Err(Wrong::new(&file.path, "it is not a regular file"))),
        }
    }
    let files: Vec<_> = found.iter().map(|file| (inside(&file.path), file.size)).collect();
    let but_manifest: Vec<_> = files.iter().filter(|(path, _)| path != MANIFEST).map(|(path, size)| (path.as_str(), *size)).collect();
    let has_manifest = but_manifest.len() < files.len();
    match Site::read(but_manifest, None) {
        Err(Fault::NoManifest) if has_manifest => {}
        Err(fault) => return Ok(Err(Wrong::by_rule(folder, fault))),
        Ok(_) => {}
    }
    let contents = board.repository.read(place, found, FILE_MAX_BYTES).await?;
    Ok(match found.iter().find(|file| !contents.contains_key(&file.path)) {
        Some(gone) => Err(Wrong::new(&gone.path, "it could not be read")),
        None => Built::of(folder, contents.into_iter().map(|(path, content)| (inside(&path), content)).collect()),
    })
}

impl View {
    /// Brings the hub's copy of one view up to date, and returns whether anything was sent. A site that is wrong stays at
    /// the hub as it is when it `keeps` those.
    async fn bring(&mut self, board: &Board, hub: &Hub, place: Place<'_>, commit: &str, keeps: bool) -> Result<bool, NotSent> {
        let Some(has) = &mut self.has else { return Ok(false) };
        let (names, wrong) = names(board, place).await?;
        self.wrong = wrong;
        self.seen.retain(|name, _| names.contains(name));
        let folders: Vec<_> = names.iter().map(|name| format!("sites/{name}")).collect();
        let paths: Vec<_> = folders.iter().map(|folder| format!("{folder}/**")).collect();
        let found = board.repository.find(place, &paths.iter().map(String::as_str).collect::<Vec<_>>()).await?;
        let mut is_sent = false;
        for (name, folder) in names.iter().zip(&folders) {
            let found: Vec<_> = found.iter().filter(|file| file.path.strip_prefix(folder).is_some_and(|rest| rest.starts_with('/'))).cloned().collect();
            let mark = sha256(found.iter().map(|Found { path, r#type, size, mark, .. }| format!("{path}\0{type:?}\0{size}\0{mark}\n")).collect::<String>());
            let is_settled = |seen: &&Seen| seen.mark == mark && seen.came_to.as_ref().map_or(true, |hash| has.knows(name, hash));
            if self.seen.get(name).filter(is_settled).is_none() {
                let came_to = match read(board, place, folder, &found).await? {
                    Ok(site) => {
                        let hash = site.hash();
                        let sent = if has.knows(name, &hash) { None } else { Some(hub.put_bytes(&has.path(name), site.body(commit, &hash)).await) };
                        is_sent |= sent.is_some();
                        let refused = sent.map(|sent| has.note(name, &hash, sent)).transpose()?.flatten();
                        // The hub checks by the same rules, and may know more.
                        refused.map_or(Ok(hash), |refused| Err(Wrong::new(folder, format!("the hub refused it: {refused}"))))
                    }
                    Err(wrong) => Err(wrong),
                };
                self.seen.insert(name.clone(), Seen { mark, came_to });
            }
        }
        self.wrong.extend(self.seen.values().filter_map(|seen| seen.came_to.clone().err()));
        let is_there = |name: &str| self.seen.iter().any(|(there, seen)| **there == *name && (keeps || seen.came_to.is_ok()));
        Ok(has.keep(hub, is_there).await? || is_sent)
    }
}

impl Sites {
    pub fn new(board: Board) -> Self {
        Self { board, draft: View::default(), published: View::default() }
    }

    async fn ask(&mut self, hub: &Hub) -> Result<(), NotSent> {
        #[derive(Deserialize)]
        struct Has {
            draft: BTreeMap<String, String>,
            published: BTreeMap<String, String>,
        }
        let Has { draft, published } = hub.get(PATH).await?;
        self.draft.has = Some(Pieces::at(format!("{PATH}/draft"), draft));
        self.published.has = Some(Pieces::at(format!("{PATH}/published"), published));
        Ok(())
    }

    async fn bring(&mut self, hub: &Hub, latest: &str) -> Result<bool, NotSent> {
        let draft = self.draft.bring(&self.board, hub, Place::Folder, latest, false).await?;
        Ok(self.published.bring(&self.board, hub, Place::Commit(latest), latest, true).await? || draft)
    }

    /// What keeps a site from its view.
    fn problems(&self, latest: &str, limited: Option<Duration>) -> Vec<Problem> {
        let draft = self.draft.wrong.iter().map(|Wrong { file, why }| error(file, format!("Not uploaded: {why}")));
        let short = &latest[..latest.len().min(7)];
        let withheld = |why| format!("Commit {short} was not published for this site because of this file ({why}); visitors still see its last published version");
        let published = self.published.wrong.iter().map(|Wrong { file, why }| error(file, withheld(why)));
        let limited = limited.map(|wait| {
            let minutes = (wait.as_secs_f64() / 60.0).round().max(1.0);
            let minutes = format!("{minutes} {}", if minutes > 1.0 { "minutes" } else { "minute" });
            let message = format!(
                "Not uploaded yet: the hub takes an account's sites at most 30 times an hour, and this hour's are used up; what changed goes up by itself in about {minutes}"
            );
            Problem { level: Level::Warning, ..error("sites", message) }
        });
        draft.chain(published).chain(limited).collect()
    }
}

impl Report for Sites {
    fn send<'a>(&'a mut self, hub: &'a Hub, anew: bool) -> BoxFuture<'a, Result<bool, NotSent>> {
        async move {
            if anew || self.published.has.is_none() {
                self.ask(hub).await?;
            }
            let latest = self.board.repository.latest().await?.unwrap_or_default();
            let sent = self.bring(hub, &latest).await;
            let limited = match &sent {
                Err(NotSent::Hub(HubFailure::Refused { status: StatusCode::TOO_MANY_REQUESTS, wait, .. })) => Some(wait.unwrap_or_default()),
                _ => None,
            };
            if sent.is_ok() || limited.is_some() {
                self.board.unsent.say(Kind::Sites, self.problems(&latest, limited));
            }
            sent
        }
        .boxed()
    }
}
