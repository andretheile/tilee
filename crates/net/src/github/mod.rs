//! A repository at GitHub, as an app of ours reaches it that is installed on it: what is on its main branch, and proposing
//! a change of it as a pull request.
//!
//! - The app's private key is read from its file whenever it signs, so that a new key needs no restart. With it the app gets
//!   a token for this repository alone, which lives an hour and is only in memory here.
//! - Key and token go to the API and nowhere else, and neither is in any failure.
//! - A change is made by the API's own calls: no git runs, and the app is its author. What was begun before and broke off is
//!   found and gone on with, so asking twice does nothing twice.

mod api;

use std::sync::Arc;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use hyper::Method;
use serde_json::{Value, json};
use tilee_clock::Clock;

use crate::connect::Net;
use api::{About, Api};
pub use api::{AppSettings, NoKey, RepositoryFailure};

type Result<T> = std::result::Result<T, RepositoryFailure>;

/// The repository. A copy of it is the same one.
#[derive(Clone)]
pub struct Repository(Arc<Api>);

/// How the app stands at the repository.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AppStanding {
    /// The name that it acts under there.
    pub login: String,
    pub can_write: bool,
}

/// How a pull request stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pull {
    Open,
    Merged,
    /// It was closed and is not in the main branch.
    Closed,
}

/// The main branch as it was at one moment.
pub struct Main<'a> {
    api: &'a Api,
    name: String,
    commit: String,
}

/// A change to be proposed: some folders and some files, each as it is to be from then on.
pub struct Change<'a> {
    /// The branch that is made for it. It names this change and no other.
    pub branch: &'a str,
    /// Of the commit. The pull request has its first line as its title.
    pub message: &'a str,
    /// What the pull request says.
    pub text: &'a str,
    pub folders: Vec<Folder<'a>>,
    /// Files by their paths, with their texts. Nothing beside them is changed.
    pub files: Vec<(String, &'a str)>,
}

/// A folder with all its files, by their names in it. What else is there goes.
pub struct Folder<'a> {
    pub path: String,
    pub files: Vec<(&'a str, &'a str)>,
}

impl Repository {
    /// Fails when the file has no key now. One that is lost later is a failure of each request.
    pub fn new(settings: AppSettings, net: Net, clock: Clock) -> std::result::Result<Self, NoKey> {
        Ok(Self(Arc::new(Api::new(settings, net, clock)?)))
    }

    /// Its owner and its name, `<owner>/<name>`.
    #[must_use]
    pub fn path(&self) -> String {
        format!("{}/{}", self.0.settings.owner, self.0.settings.name)
    }

    /// The number of the app.
    #[must_use]
    pub fn app(&self) -> &str {
        &self.0.settings.app
    }

    /// Where people see it.
    #[must_use]
    pub fn address(&self) -> String {
        format!("https://github.com/{}", self.path())
    }

    /// Where people see a pull request of it.
    #[must_use]
    pub fn address_of(&self, pull: u32) -> String {
        format!("{}/pull/{pull}", self.address())
    }

    pub async fn standing(&self) -> Result<AppStanding> {
        let login = format!("{}[bot]", self.0.slug().await?);
        // After a request with the token: one that GitHub ended is another one then, and may do other things.
        self.0.main_name().await?;
        Ok(AppStanding { login, can_write: self.0.token().await?.can_write })
    }

    pub async fn main(&self) -> Result<Main<'_>> {
        let api = &*self.0;
        let name = api.main_name().await?;
        let commit = api.head(&name).await?.ok_or_else(|| RepositoryFailure::new("repository", 404, format!("the branch {name} is not there")))?;
        Ok(Main { api, name, commit })
    }

    pub async fn pull(&self, number: u32) -> Result<Pull> {
        pull(&self.0.ask(About::get(&["pulls", &number.to_string()])).await?.json)
    }

    /// Closes a pull request, unless it was merged meanwhile, and says how it stands then.
    pub async fn close(&self, number: u32) -> Result<Pull> {
        pull(&self.0.ask(About::send(Method::PATCH, &["pulls", &number.to_string()], json!({ "state": "closed" }))).await?.json)
    }

    /// Merges a pull request. When GitHub does not, the failure is a `merge` with its words.
    pub async fn merge(&self, number: u32) -> Result<()> {
        let done = self.0.ask(About::send(Method::PUT, &["pulls", &number.to_string(), "merge"], json!({})).or(&[405, 409, 422])).await?;
        if done.json["merged"] == true {
            return Ok(());
        }
        Err(RepositoryFailure::new("merge", done.status, api::without_secrets(done.json["message"].as_str().unwrap_or_default(), "")))
    }

    /// Removes a branch. False when there was none.
    pub async fn remove_branch(&self, name: &str) -> Result<bool> {
        let path = ["git", "refs", "heads", name];
        let done = self.0.ask(About { method: Method::DELETE, ..About::get(&path) }.or(&[404, 422])).await?;
        Ok(!matches!(done.status, 404 | 422))
    }
}

fn pull(json: &Value) -> Result<Pull> {
    match json["state"].as_str() {
        _ if json["merged"] == true => Ok(Pull::Merged),
        Some("closed") => Ok(Pull::Closed),
        Some("open") => Ok(Pull::Open),
        _ => Err(RepositoryFailure::invalid()),
    }
}

impl Main<'_> {
    /// The text of a file; `None` when there is none.
    pub async fn file(&self, path: &str) -> Result<Option<String>> {
        let came = self.api.ask(About::get(&["contents", path]).with(&[("ref", &self.commit)]).or(&[404])).await?;
        if came.status == 404 || came.json["type"] != "file" || came.json["encoding"] != "base64" {
            return Ok(None);
        }
        let lines: String = came.json["content"].as_str().unwrap_or_default().split_ascii_whitespace().collect();
        let bytes = STANDARD.decode(lines).map_err(|_| RepositoryFailure::invalid())?;
        Ok(Some(String::from_utf8_lossy(&bytes).into_owned()))
    }

    /// The path of every file.
    pub async fn files(&self) -> Result<Vec<String>> {
        let came = self.api.ask(About::get(&["git", "trees", &self.commit]).with(&[("recursive", "1")])).await?.json;
        if came["truncated"] == true {
            return Err(RepositoryFailure::new("tree_truncated", None, ""));
        }
        let all = came["tree"].as_array().ok_or_else(RepositoryFailure::invalid)?;
        Ok(all.iter().filter(|one| one["type"] != "tree").filter_map(|one| one["path"].as_str().map(str::to_owned)).collect())
    }

    /// Proposes a change, and gives the number of its pull request. A branch of the name that has something else is a
    /// failure, `branch`.
    pub async fn propose(&self, change: &Change<'_>) -> Result<u32> {
        let api = self.api;
        let mut there = api.head(change.branch).await?;
        if there.is_none() {
            let commit = self.commit(change).await?;
            let made = About::send(Method::POST, &["git", "refs"], json!({ "ref": format!("refs/heads/{}", change.branch), "sha": commit }));
            there = if api.ask(made.or(&[422])).await?.status == 422 { api.head(change.branch).await? } else { Some(commit) };
        }
        let is_ours = match &there {
            Some(commit) => api.commit(commit).await?["message"].as_str().is_some_and(|message| message.trim_end() == change.message.trim_end()),
            None => false,
        };
        if !is_ours {
            return Err(RepositoryFailure::new("branch", None, change.branch));
        }
        if let Some(open) = self.open(change.branch).await? {
            return Ok(open);
        }
        let title = change.message.lines().next().unwrap_or_default();
        let wanted = json!({ "title": title, "body": change.text, "head": change.branch, "base": self.name, "maintainer_can_modify": true });
        let made = api.ask(About::send(Method::POST, &["pulls"], wanted).or(&[422])).await?;
        if made.status != 422 {
            return number(&made.json);
        }
        // There may be one since a moment.
        self.open(change.branch).await?.ok_or_else(|| RepositoryFailure::new("status", 422, "the pull request could not be made"))
    }

    /// The open pull request of a branch.
    async fn open(&self, branch: &str) -> Result<Option<u32>> {
        let head = format!("{}:{branch}", self.api.settings.owner);
        let open = self.api.ask(About::get(&["pulls"]).with(&[("state", "open"), ("head", &head)])).await?.json;
        open.get(0).map(number).transpose()
    }

    /// Makes the commit of a change on this one. No branch has it yet.
    async fn commit(&self, change: &Change<'_>) -> Result<String> {
        let api = self.api;
        let base = sha(&api.commit(&self.commit).await?["tree"])?;
        let file = |path: &str, text: &str| json!({ "path": path, "mode": "100644", "type": "blob", "content": text });
        let mut tree: Vec<_> = change.files.iter().map(|(path, text)| file(path, text)).collect();
        for Folder { path, files } in &change.folders {
            tree.extend(files.iter().map(|(name, text)| file(&format!("{path}/{name}"), text)));
            for (name, is_folder) in self.within(path).await? {
                if !files.iter().any(|(file, _)| *file == name) {
                    let (mode, kind) = if is_folder { ("040000", "tree") } else { ("100644", "blob") };
                    tree.push(json!({ "path": format!("{path}/{name}"), "mode": mode, "type": kind, "sha": null }));
                }
            }
        }
        let tree = sha(&api.ask(About::send(Method::POST, &["git", "trees"], json!({ "base_tree": base, "tree": tree }))).await?.json)?;
        // Without an author in it, the app is the commit's.
        let commit = json!({ "message": change.message, "tree": tree, "parents": [self.commit] });
        sha(&api.ask(About::send(Method::POST, &["git", "commits"], commit)).await?.json)
    }

    /// The names of what is in a folder, and whether each is a folder itself.
    async fn within(&self, folder: &str) -> Result<Vec<(String, bool)>> {
        let came = self.api.ask(About::get(&["contents", folder]).with(&[("ref", &self.commit)]).or(&[404])).await?.json;
        let name = |one: &Value| {
            let name = one["path"].as_str()?.strip_prefix(folder)?.strip_prefix('/')?;
            // Nothing outside of the folder is ever removed, whatever the answer says.
            let is_name = !matches!(name, "" | "." | "..") && !name.contains(['/', '\\']);
            is_name.then(|| (name.to_owned(), one["type"] == "dir"))
        };
        Ok(came.as_array().map(|all| all.iter().filter_map(name).collect()).unwrap_or_default())
    }
}

impl Api {
    /// The name of the main branch.
    async fn main_name(&self) -> Result<String> {
        let came = self.ask(About::get(&[]).or(&[404])).await?;
        if came.status == 404 {
            return Err(RepositoryFailure::new("repository", 404, api::without_secrets(came.json["message"].as_str().unwrap_or_default(), "")));
        }
        came.json["default_branch"].as_str().filter(|name| !name.is_empty()).map(str::to_owned).ok_or_else(RepositoryFailure::invalid)
    }

    /// The commit that a branch is at; `None` when there is no such branch.
    async fn head(&self, branch: &str) -> Result<Option<String>> {
        let came = self.ask(About::get(&["git", "ref", "heads", branch]).or(&[404])).await?;
        if came.status == 404 { Ok(None) } else { sha(&came.json["object"]).map(Some) }
    }

    async fn commit(&self, commit: &str) -> Result<Value> {
        Ok(self.ask(About::get(&["git", "commits", commit])).await?.json)
    }
}

fn sha(of: &Value) -> Result<String> {
    let is_sha = |sha: &&str| matches!(sha.len(), 40 | 64) && sha.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    of["sha"].as_str().filter(is_sha).map(str::to_owned).ok_or_else(RepositoryFailure::invalid)
}

fn number(pull: &Value) -> Result<u32> {
    pull["number"].as_u64().and_then(|number| number.try_into().ok()).ok_or_else(RepositoryFailure::invalid)
}
