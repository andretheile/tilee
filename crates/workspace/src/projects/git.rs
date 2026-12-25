//! A repository at its host, and what git fetches of it.
//!
//! A repository is a stranger's, and so is all that its host says. So git runs without any configuration but what is
//! said here, no hook and no program of a repository's ever starts, objects are checked as they arrive, and what the
//! host answers is never passed on: a refusal is a sentence of this program's own.
//!
//! What is fetched lies in `stage/`, always a new folder, and git works in no other: one that the project's programs
//! may write to could hold a configuration that names a program to run.

use std::collections::HashMap;
use std::fmt;
use std::path::PathBuf;
use std::process::Command;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde::{Deserialize, Serialize};
use tilee_rules::projects::{Address, Commit, History};

use super::{MIB, Programs, Slot, program};
use crate::folder::Folder;
use crate::refusal::{Refusal, Result};

/// The last commits of the main line, to one of which a commit without a tag has to belong. A change is counted up to
/// as many commits as well.
pub(super) const DEPTH: u32 = 1000;
/// What git prints about a repository, unless it is said otherwise.
const PRINTED: usize = 4 * MIB as usize;
const STAGE: &str = "stage";

const SETTINGS: [&str; 7] = [
    "core.hooksPath=/dev/null",
    "http.followRedirects=initial",
    // Whatever arrives is one file, whose size is limited.
    "fetch.unpackLimit=1",
    "fetch.fsckObjects=true",
    "fetch.recurseSubmodules=false",
    "gc.auto=0",
    "maintenance.auto=false",
];

/// Where a repository is, and the way there.
#[derive(Clone, Serialize, Deserialize)]
pub struct Source {
    #[serde(rename = "url")]
    pub address: Address,
    /// The person's secret for this repository: `<user>:<password>`, or a token alone. It goes to the address's host.
    pub secret: Option<String>,
    /// The runner's proxy, which lets through to this host alone.
    pub proxy: Option<String>,
    /// The certificate of a test's host.
    pub ca: Option<String>,
}

/// The secret is in none of the runner's logs.
impl fmt::Debug for Source {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.address)
    }
}

/// Git in one folder. With a source it speaks to that host, without one to none.
struct Git<'a> {
    programs: &'a Programs,
    folder: PathBuf,
    source: Option<&'a Source>,
}

struct Said {
    text: Vec<u8>,
    is_whole: bool,
}

impl Git<'_> {
    fn command(&self, args: &[&str]) -> Command {
        let mut git = program("git", &self.folder);
        // Its configuration is the settings here and what `git init` writes: no file of the image's, and none in a home
        // that the project's programs write to.
        git.envs([("GIT_CONFIG_NOSYSTEM", "1"), ("GIT_CONFIG_GLOBAL", "/dev/null"), ("HOME", "/nonexistent"), ("GIT_ATTR_NOSYSTEM", "1")]);
        git.envs([("GIT_TERMINAL_PROMPT", "0"), ("GIT_ALLOW_PROTOCOL", if self.source.is_some() { "https" } else { "" })]);
        // A path is a file's name, and never a pattern.
        git.env("GIT_LITERAL_PATHSPECS", "1");
        if let Some(source) = self.source {
            git.envs(source.proxy.iter().map(|proxy| ("https_proxy", proxy))).envs(source.ca.iter().map(|ca| ("GIT_SSL_CAINFO", ca)));
            if let Some(secret) = &source.secret {
                let login = if secret.find(':').is_some_and(|at| at > 0) { secret.clone() } else { format!("x-access-token:{secret}") };
                // It is not on the command line, which others can read.
                git.env("GIT_CONFIG_COUNT", "1");
                git.env("GIT_CONFIG_KEY_0", format!("http.https://{}/.extraHeader", source.address.host()));
                git.env("GIT_CONFIG_VALUE_0", format!("Authorization: Basic {}", BASE64.encode(login)));
            }
        }
        for setting in SETTINGS {
            git.args(["-c", setting]);
        }
        git.args(args);
        git
    }

    /// What it prints, up to a number of bytes; None when it says no.
    fn ask(&self, args: &[&str], most: usize) -> Result<Option<Said>> {
        let done = self.programs.run(self.command(args), most)?;
        Ok(done.status.success().then_some(Said { text: done.printed.out, is_whole: !done.printed.is_cut }))
    }

    /// The same, when a no is a fault; `what` says which.
    fn must(&self, args: &[&str], most: usize, what: &str) -> Result<Said> {
        self.ask(args, most)?.ok_or_else(|| Refusal::new("git_failed", what))
    }

    fn does(&self, args: &[&str]) -> Result<bool> {
        Ok(self.ask(args, PRINTED)?.is_some())
    }

    /// One line that it answers about a repository that is here.
    fn line(&self, args: &[&str]) -> Result<String> {
        let said = self.must(args, PRINTED, UNREADABLE)?;
        Ok(String::from_utf8_lossy(&said.text).trim().to_owned())
    }
}

const UNREADABLE: &str = "what was fetched could not be read";

/// A repository at its host, with the names that it has for its commits.
pub(super) struct Remote<'a> {
    source: &'a Source,
    programs: Programs,
    /// `refs/tags/v1` and `refs/heads/main`, each with its commit.
    refs: HashMap<String, String>,
}

impl<'a> Remote<'a> {
    pub fn open(source: &'a Source, programs: Programs) -> Result<Self> {
        // It needs no repository to ask in, and there is none in `/`.
        let git = Git { programs: &programs, folder: "/".into(), source: Some(source) };
        let said = git.must(&["ls-remote", &source.address, "refs/tags/*", "refs/heads/*"], PRINTED, "the repository could not be reached")?;
        if !said.is_whole {
            return Err(Refusal::new("too_large", "the repository has more branches and tags than are looked at"));
        }
        let mut refs = HashMap::new();
        for line in String::from_utf8_lossy(&said.text).lines() {
            if let Some((commit, name)) = line.split_once('\t') {
                // A tag that is an object of its own comes twice: as that object, and then with `^{}` as the commit it names.
                refs.insert(name.strip_suffix("^{}").unwrap_or(name).to_owned(), commit.to_owned());
            }
        }
        Ok(Self { source, programs, refs })
    }

    pub fn address(&self) -> &Address {
        &self.source.address
    }

    /// The commit that a text names: a full commit itself, or a tag. A project is never at a branch, which moves.
    pub fn named(&self, name: &str) -> Result<Commit> {
        let is_name = |name: &str| (1..=200).contains(&name.len()) && !name.starts_with('-') && name.bytes().all(|b| b.is_ascii_alphanumeric() || b"._/+-".contains(&b));
        if let Ok(commit) = Commit::try_from(name) {
            return Ok(commit);
        }
        if !is_name(name) {
            return Err(Refusal::new("bad_ref", "name a full commit or a tag"));
        }
        if let Some(Ok(commit)) = self.refs.get(&format!("refs/tags/{name}")).map(|commit| Commit::try_from(&**commit)) {
            return Ok(commit);
        }
        if name == "HEAD" || name.starts_with("refs/heads/") || self.refs.contains_key(&format!("refs/heads/{name}")) {
            return Err(Refusal::new("branch", format!("\"{name}\" is a branch: a project is pinned to a commit or a tag, never a branch")));
        }
        Err(Refusal::new("no_ref", format!("\"{name}\" is neither a full commit nor a tag of this repository")))
    }

    /// Fetches a commit with `depth - 1` of those before it, and `also` another one if the host still has it.
    ///
    /// The commit has to be a tag's or one of the main line: a host also serves the commits of a repository's forks,
    /// which are anybody's, under the address of the original.
    pub fn fetch<'s>(&'s self, slot: &'s Slot, commit: &Commit, depth: u32, also: Option<&Commit>) -> Result<Stage<'s>> {
        slot.remove(STAGE)?;
        let folder = slot.folder.enter_or_make(STAGE, 0o700)?;
        let git = Git { programs: &self.programs, folder: slot.path.join(STAGE), source: None };
        let stage = Stage { slot, folder, git, commit: commit.clone() };
        let format = if commit.len() == 64 { "--object-format=sha256" } else { "--object-format=sha1" };
        stage.git.must(&["init", "-q", "--template=", "-b", "main", format], PRINTED, "the checkout could not be made")?;

        let host = Git { programs: &self.programs, folder: slot.path.join(STAGE), source: Some(self.source) };
        let fetch = |what: &str, depth: u32| host.command(&["fetch", "-q", "--no-tags", &format!("--depth={depth}"), &self.source.address, what]);
        let fetched = |what: &str, depth: u32| Ok::<_, Refusal>(self.programs.run(fetch(what, depth), PRINTED)?.status.success());
        let is_tagged = self.refs.iter().any(|(name, tagged)| name.starts_with("refs/tags/") && **tagged == **commit);
        if !is_tagged {
            if !fetched("HEAD", DEPTH)? {
                return Err(Refusal::new("git_failed", "the repository's main line could not be fetched"));
            }
            let head = stage.git.line(&["rev-parse", "FETCH_HEAD"])?;
            if !stage.has(commit)? || !stage.git.does(&["merge-base", "--is-ancestor", commit, &head])? {
                let why = format!(
                    "this commit is neither a tag of the repository nor among the last {DEPTH} commits of its main line (a fork's commit can be served under another address)"
                );
                return Err(Refusal::new("not_reachable", why));
            }
        }
        if !fetched(commit, depth)? {
            return Err(Refusal::new("git_failed", "the commit could not be fetched"));
        }
        if let Some(also) = also
            && !stage.has(also)?
        {
            // It may be gone, which whoever asks for it sees.
            fetched(also, 1)?;
        }
        if stage.has(commit)? { Ok(stage) } else { Err(Refusal::new("missing", "the fetched repository does not hold this commit under its full id")) }
    }
}

/// A repository of which a commit was fetched. It goes when it is dropped.
pub(super) struct Stage<'a> {
    slot: &'a Slot,
    folder: Folder,
    git: Git<'a>,
    commit: Commit,
}

impl Drop for Stage<'_> {
    fn drop(&mut self) {
        // What stays goes with the next.
        let _ = self.slot.remove(STAGE);
    }
}

/// How many bytes and files a commit holds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Extent {
    pub bytes: u64,
    pub files: u64,
}

pub(super) struct Changed {
    pub path: String,
    /// The lines that were added and removed. None: it is no text.
    pub added: Option<u64>,
    pub removed: Option<u64>,
}

impl Stage<'_> {
    pub fn has(&self, commit: &Commit) -> Result<bool> {
        self.git.does(&["cat-file", "-e", &format!("{}^{{commit}}", &**commit)])
    }

    /// None: it holds more files than anybody would count.
    pub fn extent(&self) -> Result<Option<Extent>> {
        let said = self.git.must(&["ls-tree", "-r", "-l", "-z", &self.commit], 64 * MIB as usize, UNREADABLE)?;
        if !said.is_whole {
            return Ok(None);
        }
        // `<mode> <type> <object> <size>`, a tab and the path; a submodule has the size `-`, and is never fetched.
        let files = String::from_utf8_lossy(&said.text);
        let sizes = files.split_terminator('\0').map(|file| file.split('\t').next().and_then(|about| about.split_ascii_whitespace().nth(3)?.parse().ok()).unwrap_or(0));
        Ok(Some(sizes.fold(Extent { bytes: 0, files: 0 }, |sum, bytes: u64| Extent { bytes: sum.bytes.saturating_add(bytes), files: sum.files + 1 })))
    }

    /// The names of the files and folders at the top of a commit.
    pub fn names(&self, commit: &Commit) -> Result<Vec<String>> {
        let said = self.git.must(&["ls-tree", "--name-only", "-z", commit], MIB as usize, UNREADABLE)?;
        Ok(String::from_utf8_lossy(&said.text).split_terminator('\0').map(str::to_owned).collect())
    }

    /// The text of a file; None when there is none, or a longer one.
    pub fn file(&self, path: &str, most: u64) -> Result<Option<String>> {
        let said = self.git.ask(&["show", "--no-textconv", &format!("{}:{path}", &*self.commit)], usize::try_from(most).unwrap_or(usize::MAX))?;
        Ok(said.filter(|said| said.is_whole).map(|said| String::from_utf8_lossy(&said.text).into_owned()))
    }

    /// `2026-12-24T12:00:00+01:00`
    pub fn committed_at(&self) -> Result<String> {
        self.git.line(&["show", "-s", "--format=%cI", &self.commit])
    }

    /// How the commit goes on from an older one that was fetched with it, and with how many commits when it does.
    pub fn history(&self, from: &Commit) -> Result<(History, Option<u64>)> {
        let count = |what: &str| Ok::<_, Refusal>(self.git.line(&["rev-list", "--count", what])?.parse().unwrap_or(u64::MAX));
        if self.git.does(&["merge-base", "--is-ancestor", from, &self.commit])? {
            return Ok((History::Continues, Some(count(&self.since(from))?)));
        }
        // It could lie before what was fetched, unless that is all there is.
        Ok((if count(&self.commit)? <= u64::from(DEPTH) { History::Rewritten } else { History::Unknown }, None))
    }

    /// The commits after an older one, newest first, each with the first line of what was said about it.
    pub fn subjects(&self, from: &Commit, most: usize) -> Result<Vec<(Commit, String)>> {
        let said = self.git.must(&["log", "--no-decorate", "--format=%H%x09%s", &format!("-n{most}"), &self.since(from)], MIB as usize, UNREADABLE)?;
        let text = String::from_utf8_lossy(&said.text);
        Ok(text.lines().filter_map(|line| line.split_once('\t')).filter_map(|(commit, subject)| Some((Commit::try_from(commit).ok()?, subject.to_owned()))).collect())
    }

    pub fn changed(&self, from: &Commit) -> Result<Vec<Changed>> {
        let said = self.git.must(&["diff", "--no-textconv", "--no-renames", "--numstat", "-z", from, &self.commit], 8 * MIB as usize, UNREADABLE)?;
        let changed = |file: &str| {
            let mut fields = file.splitn(3, '\t');
            let (added, removed) = (fields.next()?.parse().ok(), fields.next()?.parse().ok());
            Some(Changed { path: fields.next()?.to_owned(), added, removed })
        };
        Ok(String::from_utf8_lossy(&said.text).split_terminator('\0').filter_map(changed).collect())
    }

    /// The change from an older commit in some of the files, or in all without a path, as git shows it, and whether it is
    /// all of it.
    pub fn change(&self, from: &Commit, paths: &[&str], most: usize) -> Result<(Vec<u8>, bool)> {
        let args = [&["diff", "--no-textconv", "--no-color", "--no-renames", from, &self.commit, "--"], paths].concat();
        let said = self.git.must(&args, most, "the change could not be shown")?;
        Ok((said.text, said.is_whole))
    }

    fn since(&self, from: &Commit) -> String {
        format!("{}..{}", &**from, &*self.commit)
    }

    /// Puts the files of the commit in the place of the checkout. It keeps no folder of git's: others who read it could
    /// run git there, which would do what that folder says.
    pub fn take_place(self) -> Result<()> {
        self.git.must(&["checkout", "-q", "--detach", "--force", &self.commit], PRINTED, "the commit could not be checked out")?;
        if self.git.line(&["rev-parse", "HEAD"])? != *self.commit {
            return Err(Refusal::new("missing", "the checkout is not at the commit"));
        }
        self.folder.remove_tree(".git")?;
        self.folder.set_mode(0o755)?;
        // Nothing is said to be there until all of it is.
        for mark in ["commit", "packages.sha256", "packages.lock"] {
            self.slot.remove(mark)?;
        }
        self.slot.replace("repo", STAGE)?;
        // An environment is of one commit.
        self.slot.remove("env")?;
        self.slot.mark("commit", &self.commit)
    }
}
