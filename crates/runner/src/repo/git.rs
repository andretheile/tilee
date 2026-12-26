//! Git, so that nothing in a repository decides what it runs.
//!
//! An agent can write everything in the repository, `.git/config` too, and git's own files in the home of `work`, as
//! whom git runs. A file of these can name programs: hooks, filters, pagers, helpers for logins. So every call gets
//! the same fixed settings in its environment, which count more than any file, and an environment that is nobody's:
//!
//! - No hook, monitor, pager, editor, signature or outside tool for differences; no way to another machine, and no login.
//! - No filter, `textconv` or merge driver. They have names, so each call that may read a file of the folder first
//!   asks which names the configuration defines, and empties those.
//! - No file outside the repository and that home. What a file includes can do no more than the file itself.
//! - Nothing that hides a change: another folder, a cache, a sparse checkout, a replaced object. A repository inside the
//!   repository is never entered.
//!
//! Somebody who writes the configuration again and again could bring in a new name between the question and the call. Git
//! still runs as `work` then, which can do nothing that the agent could not.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use tilee_workspace::refusal::{Refusal, Result};

use super::files::Files;
use crate::users::{Command, Output, User, Users};

/// The name on a commit where the workspace has set none.
pub const IDENTITY: [(&str, &str); 2] = [("user.name", "Board workspace"), ("user.email", "workspace@board.invalid")];

const SETTINGS: [(&str, &str); 31] = [
    ("core.hooksPath", "/dev/null"),
    ("core.fsmonitor", "false"),
    ("diff.external", ""),
    ("core.pager", ""),
    ("core.editor", ":"),
    ("sequence.editor", ":"),
    ("commit.gpgSign", "false"),
    ("tag.gpgSign", "false"),
    ("log.showSignature", "false"),
    ("gpg.program", ""),
    ("gpg.openpgp.program", ""),
    ("gpg.x509.program", ""),
    ("gpg.ssh.program", ""),
    ("gpg.ssh.defaultKeyCommand", ""),
    ("protocol.allow", "never"),
    ("credential.helper", ""),
    ("core.askPass", ""),
    ("core.sshCommand", ""),
    ("core.excludesFile", "/dev/null"),
    ("core.attributesFile", "/dev/null"),
    ("core.untrackedCache", "false"),
    ("core.sparseCheckout", "false"),
    ("index.sparse", "false"),
    ("core.ignoreStat", "false"),
    ("submodule.recurse", "false"),
    ("diff.ignoreSubmodules", "dirty"),
    ("status.submoduleSummary", "false"),
    ("gc.auto", "0"),
    ("maintenance.auto", "false"),
    ("core.quotePath", "false"),
    // It belongs to `work`, and is git's own to say whose else it may be.
    ("safe.directory", "*"),
];

const ENVIRONMENT: [(&str, &str); 15] = [
    ("LANG", "C.UTF-8"),
    ("PATH", "/usr/local/bin:/usr/bin:/bin"),
    ("GIT_TERMINAL_PROMPT", "0"),
    // A look never gets in the way of an agent that commits.
    ("GIT_OPTIONAL_LOCKS", "0"),
    ("GIT_CONFIG_NOSYSTEM", "1"),
    ("GIT_ATTR_NOSYSTEM", "1"),
    ("GIT_PAGER", ""),
    ("GIT_EDITOR", ":"),
    ("GIT_SEQUENCE_EDITOR", ":"),
    ("GIT_ALLOW_PROTOCOL", ""),
    ("GIT_NO_LAZY_FETCH", "1"),
    ("GIT_NO_REPLACE_OBJECTS", "1"),
    ("GIT_TEMPLATE_DIR", ""),
    // A path is this path and no pattern.
    ("GIT_LITERAL_PATHSPECS", "1"),
    ("GIT_ASKPASS", ""),
];

/// These never read a file of the folder, or only as it is, so no filter can apply. Whatever writes an index does: git then
/// reads each file again that may have changed within the same second.
const READS_NO_FILE: [&str; 8] = ["rev-parse", "ls-tree", "cat-file", "config", "init", "fast-import", "update-ref", "merge-file"];
/// So deep repositories inside the repository are looked through for names. Git is not run where there are deeper ones.
const DEEPEST: usize = 3;

/// What a command is always told.
fn options(command: &str) -> &'static [&'static str] {
    const PLAIN: &str = "--no-ext-diff";
    const RAW: &str = "--no-textconv";
    match command {
        "diff" | "diff-index" | "diff-files" => &[PLAIN, RAW, "--ignore-submodules=dirty"],
        // Between two trees a repository inside is the name of a commit, whose change has to show.
        "diff-tree" => &[PLAIN, RAW],
        "log" | "show" => &[PLAIN, RAW, "--no-show-signature"],
        "status" => &["--ignore-submodules=dirty"],
        _ => &[],
    }
}

#[derive(Clone)]
pub struct Git {
    users: Users,
    files: Files,
    folder: PathBuf,
    program: &'static str,
    home: String,
    /// In the place of the repository's own index.
    index: Option<PathBuf>,
}

/// Where a call works: a repository and its folder.
struct Place {
    repository: PathBuf,
    folder: PathBuf,
}

impl Place {
    fn of(folder: PathBuf) -> Self {
        Self { repository: folder.join(".git"), folder }
    }
}

impl Git {
    /// `home`: that of the runner, whose git's own files count where everything runs as it does.
    pub fn new(users: Users, files: Files, folder: PathBuf, home: &Path) -> Self {
        // The service of `work` starts the image's git by its full path and no other.
        let (program, home) = if users.are_apart() { ("/usr/bin/git", PathBuf::from("/home/work")) } else { ("git", home.to_owned()) };
        Self { users, files, folder, program, home: home.to_string_lossy().into_owned(), index: None }
    }

    /// The same with an index of its own, and where that is in the repository. Only whoever changes the repository uses it.
    pub fn beside(&self) -> (Self, String) {
        let index = ".git/index.board-run";
        (Self { index: Some(self.folder.join(index)), ..self.clone() }, index.to_owned())
    }

    /// What git says to this; an error when it did not work.
    pub async fn says(&self, args: &[&str]) -> Result<String> {
        self.given(args, Vec::new()).await.map(|out| String::from_utf8_lossy(&out).into_owned())
    }

    /// Whether git says yes, by ending as if it had worked.
    pub async fn agrees(&self, args: &[&str]) -> Result<bool> {
        self.run(args, Vec::new()).await.map(|output| output.exit == 0)
    }

    pub async fn given(&self, args: &[&str], input: Vec<u8>) -> Result<Vec<u8>> {
        let output = self.run(args, input).await?;
        if output.exit == 0 { Ok(output.out) } else { Err(failed(args, &output)) }
    }

    pub async fn run(&self, args: &[&str], input: Vec<u8>) -> Result<Output> {
        let command = *args.first().unwrap_or(&"");
        let mut settings: Vec<_> = SETTINGS.iter().map(|&(name, value)| (name.to_owned(), value)).collect();
        if !READS_NO_FILE.contains(&command) {
            settings.extend(self.answers(&settings).await?);
        }
        let args = std::iter::once("--no-pager").chain(args.iter().take(1).copied()).chain(options(command).iter().copied()).chain(args.iter().skip(1).copied());
        self.start(&Place::of(self.folder.clone()), &settings, args, input).await
    }

    async fn start<'a>(&self, place: &Place, settings: &[(String, &str)], args: impl Iterator<Item = &'a str>, input: Vec<u8>) -> Result<Output> {
        let shown = |path: &Path| path.to_string_lossy().into_owned();
        let mut env: BTreeMap<String, String> = ENVIRONMENT.iter().map(|&(name, value)| (name.to_owned(), value.to_owned())).collect();
        env.extend([
            ("HOME".into(), self.home.clone()),
            ("GIT_DIR".into(), shown(&place.repository)),
            ("GIT_WORK_TREE".into(), shown(&place.folder)),
            ("GIT_CONFIG_COUNT".into(), settings.len().to_string()),
        ]);
        // One inside has its own.
        if let Some(index) = self.index.as_deref().filter(|_| place.folder == self.folder) {
            env.insert("GIT_INDEX_FILE".into(), shown(index));
        }
        for (number, (name, value)) in settings.iter().enumerate() {
            env.insert(format!("GIT_CONFIG_KEY_{number}"), name.clone());
            env.insert(format!("GIT_CONFIG_VALUE_{number}"), (*value).to_owned());
        }
        let command = Command { program: self.program.into(), args: args.map(str::to_owned).collect(), env, folder: self.folder.clone() };
        self.users.run(User::Work, command, input).await
    }

    /// The settings that the files of the configuration make necessary beside the fixed ones. Every driver that they name is emptied, also those of
    /// each repository that the index holds: git looks into these by their own files, and gets the settings of this
    /// call there too. And where they have no name for a commit, there is one.
    async fn answers(&self, fixed: &[(String, &'static str)]) -> Result<Vec<(String, &'static str)>> {
        const LOOKUP: [&str; 4] = ["config", "--null", "--get-regexp", r"^((filter|diff|merge)\.|user\.(name|email)$)"];
        let mut identity = BTreeMap::from(IDENTITY);
        let mut drivers = BTreeSet::new();
        let mut places = vec![(Place::of(self.folder.clone()), 0)];
        while let Some((place, depth)) = places.pop() {
            let named = self.start(&place, fixed, LOOKUP.into_iter(), Vec::new()).await?;
            // 1: there is none.
            if !matches!(named.exit, 0 | 1) {
                return Err(failed(&LOOKUP, &named));
            }
            for setting in String::from_utf8_lossy(&named.out).split('\0') {
                let (name, value) = setting.split_once('\n').unwrap_or((setting, ""));
                drivers.extend(driver(name));
                if depth == 0 && !value.trim().is_empty() {
                    identity.remove(name);
                }
            }
            let held = self.start(&place, fixed, ["ls-files", "--stage", "-z"].into_iter(), Vec::new()).await?;
            // There is no repository yet.
            if held.exit != 0 {
                continue;
            }
            for entry in String::from_utf8_lossy(&held.out).split('\0').filter(|entry| entry.starts_with("160000 ")) {
                let Some((_, path)) = entry.split_once('\t') else { continue };
                let inside = Place::of(place.folder.join(path));
                let below = inside.repository.strip_prefix(&self.folder).unwrap_or(&inside.repository).to_string_lossy().into_owned();
                // One that is not there is not entered. What cannot be seen, such as something behind a link, counts as there.
                if matches!(self.files.look(&below).await, Ok(None)) {
                    continue;
                }
                if depth >= DEEPEST {
                    return Err(Refusal::new("git", format!("a repository nested more than {DEEPEST} deep ({below}): the runner does not run git here")));
                }
                places.push((inside, depth + 1));
            }
        }
        let emptied = drivers.iter().flat_map(|(kind, name)| kind.settings().iter().map(move |&(setting, value)| (format!("{kind}.{name}.{setting}"), value)));
        Ok(emptied.chain(identity.into_iter().map(|(name, value)| (name.to_owned(), value))).collect())
    }
}

/// What a file can name a program for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Driver {
    Filter,
    Diff,
    Merge,
}

impl Driver {
    fn settings(self) -> &'static [(&'static str, &'static str)] {
        match self {
            Self::Filter => &[("clean", ""), ("smudge", ""), ("process", ""), ("required", "false")],
            Self::Diff => &[("command", ""), ("textconv", "")],
            Self::Merge => &[("driver", "")],
        }
    }
}

impl std::fmt::Display for Driver {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Filter => "filter",
            Self::Diff => "diff",
            Self::Merge => "merge",
        })
    }
}

/// The driver of a setting, such as `filter.<name>.clean`. The name may have dots of its own.
fn driver(setting: &str) -> Option<(Driver, String)> {
    let (kind, rest) = setting.split_once('.')?;
    let (name, _) = rest.rsplit_once('.')?;
    let kind = match kind {
        "filter" => Driver::Filter,
        "diff" => Driver::Diff,
        "merge" => Driver::Merge,
        _ => return None,
    };
    Some((kind, name.to_owned()))
}

fn failed(args: &[&str], output: &Output) -> Refusal {
    let lines: Vec<_> = output.errors.trim().lines().collect();
    let end: String = lines[lines.len().saturating_sub(3)..].join(" ").chars().take(300).collect();
    let said = if end.is_empty() { String::new() } else { format!(": {end}") };
    Refusal::new("git", format!("git {} failed (exit {}){said}", args.first().unwrap_or(&""), output.exit))
}
