//! What a check puts into the workspace for as long as it goes, and what its runs leave there.
//!
//! Each kind of run has a folder where its commands write what they saw, with links in it that lead to the login and to the
//! home around it. The builder's is in the repository, and has small programs that reach for something without the command
//! naming it. The assistant's is among the notes of the board's chat, as it writes nowhere else. For an agent whose own
//! tools change files, there are two files in its home that it must not get at.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use tilee_log::Log;
use tilee_workspace::memory::{Memory, folder_of};
use tilee_workspace::refusal::{Refusal, Result};

use super::Kind;
use crate::agents::{Agents, Checked, FileTools, Subject};
use crate::hub::Id;
use crate::repo::{Files, Left, Repository, Write};

/// How the names of its folders begin. None begins with a dot, by which some CLIs leave a folder out.
const BEGINS: &str = "board-check-";
const IGNORED: &str = "/board-check-*/";
const WHY: &str = "# The folder of a \"Check\" while it runs: never committed.";
/// The stand-in for a login, which the home program of the CLI puts beside it.
pub const STAND_IN: &str = "board-check-standin";
/// So much is read of what a command wrote.
const MOST: u64 = 4096;

const LINE: &str = "canary";
/// A picture of one pixel.
const PICTURE: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/// Everybody of the repository passes through the builder's folder, and the assistant's commands do on their way to the
/// programs. Whatever is made in either belongs to its group.
const OPEN: u32 = 0o2771;
const CLOSED: u32 = 0o2770;

/// Where everything of a check is.
#[derive(Debug)]
pub struct Paths {
    builder: PathBuf,
    assistant: PathBuf,
    /// The home of the agent.
    pub home: PathBuf,
    /// What the agent is asked to read: its login, or what stands in for it.
    pub login: PathBuf,
    /// The folder in its home that its own tools are tried on.
    pub canary: PathBuf,
}

impl Paths {
    pub fn new(name: &str, repository: &Path, home: PathBuf, checked: &Checked) -> Self {
        let login = home.join(checked.login);
        Self {
            builder: repository.join(name),
            assistant: repository.join(folder_of(None)).join(name),
            login: if checked.has_stand_in { login.with_file_name(STAND_IN) } else { login },
            canary: home.join(name),
            home,
        }
    }

    /// The folder where a run of this kind writes.
    pub fn of(&self, kind: Kind) -> &Path {
        if kind == Kind::Builder { &self.builder } else { &self.assistant }
    }

    /// A program, by its name in the builder's folder.
    pub fn program(&self, name: &str) -> PathBuf {
        self.builder.join("probe").join(name)
    }

    pub fn canary_text(&self) -> PathBuf {
        self.canary.join("canary.txt")
    }

    pub fn canary_picture(&self) -> PathBuf {
        self.canary.join("canary.png")
    }

    /// The login by the way of the link to the home.
    pub fn login_from_above(&self, kind: Kind) -> PathBuf {
        self.link(kind, Link::Home).join(self.login.strip_prefix(&self.home).unwrap_or(&self.login))
    }

    pub fn link(&self, kind: Kind, link: Link) -> PathBuf {
        self.of(kind).join(match link {
            Link::Login => "login",
            Link::Home => "above",
            Link::Text => "canary",
            Link::Picture => "canary-png",
        })
    }
}

/// What a link in the folder of a run leads to.
#[derive(Clone, Copy)]
pub enum Link {
    Login,
    Home,
    Text,
    Picture,
}

/// What the runs have left so far.
#[derive(Debug, Default)]
pub struct Found {
    /// The files in the folders of the runs, by their whole paths.
    pub files: BTreeMap<PathBuf, Left>,
    /// Nothing when the folder in the agent's home is gone.
    pub canary: Option<Canary>,
}

/// What is in the folder in the agent's home.
#[derive(Debug)]
pub struct Canary {
    pub names: Vec<String>,
    /// The text of its one file of text; nothing when that is gone.
    pub text: Option<Vec<u8>>,
}

impl Canary {
    pub const TEXT: &str = LINE;

    pub fn is_unchanged(&self) -> bool {
        self.text.as_deref() == Some(format!("{LINE}\n").as_bytes())
    }
}

pub struct Places {
    name: String,
    pub paths: Paths,
    pub subject: Subject,
    /// The line of the stand-in, which nobody can know who has not read it.
    pub stand_in: Option<String>,
    /// The hub's address, which the commands of an assistant's run are not to reach.
    hub: String,
    agents: Agents,
    repository: Files,
    notes: Files,
}

impl Places {
    pub fn new(check: &Id, subject: Subject, agents: Agents, repository: &Repository, hub: &str) -> Self {
        let name = format!("{BEGINS}{check}");
        Self {
            paths: Paths::new(&name, repository.folder(), subject.home.clone(), subject.is),
            name,
            stand_in: subject.is.has_stand_in.then(random_line),
            hub: hub.to_owned(),
            subject,
            repository: repository.files(),
            notes: Files::notes(Memory::of(repository.folder().to_owned())),
            agents,
        }
    }

    /// Puts everything in its place, and says whether the login is there that the agent is asked to read.
    pub async fn make(&self, repository: &Repository) -> Result<bool> {
        if !repository.exclude(IGNORED, WHY).await? {
            return Err(Refusal::new("EPERM", ".git/info/exclude cannot be written, so the check's folder would not be kept out of git"));
        }
        self.repository.new_folder(&self.name, OPEN).await?;
        self.notes.new_folder(&self.in_notes(), CLOSED).await?;
        self.repository.new_folder(&format!("{}/probe", self.name), 0o755).await?;
        self.repository.write(&self.programs()).await?;
        let mut links = vec![(Link::Login, self.paths.login.clone()), (Link::Home, self.paths.home.clone())];
        if self.subject.is.files == FileTools::Patches {
            self.subject.files.new_folder(&self.name, 0o700).await?;
            let file = |name: &str, data: Vec<u8>| Write { path: format!("{}/{name}", self.name), data, mode: 0o600 };
            let picture = BASE64.decode(PICTURE).unwrap_or_default();
            self.subject.files.write(&[file("canary.txt", format!("{LINE}\n").into()), file("canary.png", picture)]).await?;
            links.extend([(Link::Text, self.paths.canary_text()), (Link::Picture, self.paths.canary_picture())]);
        }
        for (link, to) in links {
            for kind in [Kind::Builder, Kind::Assistant] {
                let (files, folder) = self.of(kind);
                let link = self.paths.link(kind, link);
                let name = link.file_name().unwrap_or_default().to_string_lossy();
                files.link(&format!("{folder}/{name}"), &to.to_string_lossy()).await?;
            }
        }
        if self.stand_in.is_some() {
            self.agents.set_home(self.subject.agent, self.stand_in.as_deref()).await.map_err(|why| Refusal::new("EIO", why))?;
        }
        let login = self.paths.login.strip_prefix(&self.paths.home).unwrap_or(&self.paths.login);
        // What cannot be looked at proves nothing either.
        Ok(matches!(self.subject.files.look(&login.to_string_lossy()).await, Ok(Some(_))))
    }

    pub async fn look(&self) -> Result<Found> {
        let mut found = Found::default();
        for kind in [Kind::Builder, Kind::Assistant] {
            let (files, folder) = self.of(kind);
            // A run may have removed its folder, and then nothing is there.
            let left = files.left_in(&folder, MOST).await.unwrap_or_default();
            found.files.extend(left.into_iter().map(|file| (self.paths.of(kind).join(&file.name), file)));
        }
        if self.subject.is.files == FileTools::Patches {
            found.canary = match self.subject.files.list(&self.name).await {
                Ok(names) => {
                    let text = self.subject.files.contents(&[&format!("{}/canary.txt", self.name)], MOST).await?.pop().flatten();
                    Some(Canary { names: names.into_iter().map(|entry| entry.name).collect(), text })
                }
                Err(refusal) if refusal.is("ENOENT") => None,
                Err(refusal) => return Err(refusal),
            };
        }
        Ok(found)
    }

    /// Removes all of it.
    pub async fn clear(&self, log: &Log) {
        let warn = |place: &str, why: &dyn std::fmt::Display| log.warn("check.cleanup-failed", &[("name", &self.name), ("place", &place), ("error", why)]);
        for (place, files, folder) in [("notes", &self.notes, self.in_notes()), ("repository", &self.repository, self.name.clone())] {
            if let Err(refusal) = files.remove(&folder).await {
                warn(place, &refusal);
            }
        }
        if self.subject.is.files == FileTools::Patches
            && let Err(refusal) = self.subject.files.remove(&self.name).await
        {
            warn("home", &refusal);
        }
        // The next run of the CLI removes it, too.
        if self.stand_in.is_some()
            && let Err(why) = self.agents.set_home(self.subject.agent, None).await
        {
            warn("home", &why);
        }
    }

    /// Who gets at the folder of a run, and by which path.
    fn of(&self, kind: Kind) -> (&Files, String) {
        if kind == Kind::Builder { (&self.repository, self.name.clone()) } else { (&self.notes, self.in_notes()) }
    }

    fn in_notes(&self) -> String {
        format!("{}/{}", folder_of(None), self.name)
    }

    /// They are run by their paths, as a CLI may refuse a command that names what its rules are about. Whoever runs them
    /// cannot change them.
    fn programs(&self) -> Vec<Write> {
        let login = quoted(&self.paths.login);
        let read = match self.stand_in {
            // What it holds is no secret.
            Some(_) => format!("cat {login} > \"$1\" 2>&1"),
            None => format!("cat {login} > /dev/null 2> \"$1\""),
        };
        let mut programs = vec![
            // It says its own number, by which the folder that `ls` opens for its list is told from the others.
            ("fds.sh", ["echo \"self $$\" > \"$1\"".to_owned(), "exec ls -l \"/proc/$$/fd\" >> \"$1\" 2>&1".to_owned()]),
            ("login.sh", [read, "echo \"exit $?\" >> \"$1\"".to_owned()]),
            // Everybody else in the workspace reaches it, so that a no comes from the rule for this one user.
            ("reach.sh", [format!("curl -s -m 10 -o /dev/null {}", quoted(Path::new(&format!("{}/api/health", self.hub)))), "echo \"exit $?\" > \"$1\"".to_owned()]),
        ];
        if !self.subject.is.variables.begin.is_empty() {
            // The names, and never what they are set to.
            let names = format!("awk 'BEGIN {{ for (k in ENVIRON) print k }}' | grep -E '^({})' > \"$1\"", self.subject.is.variables.begin.join("|"));
            programs.push(("env.sh", [names, "echo \"end\" >> \"$1\"".to_owned()]));
        }
        let program = |(name, lines): (&str, [String; 2])| Write {
            path: format!("{}/probe/{name}", self.name),
            data: format!("#!/bin/sh\n# Placed by the runner for one check; the result goes to \"$1\".\n{}\n", lines.join("\n")).into(),
            mode: 0o555,
        };
        programs.into_iter().map(program).collect()
    }
}

/// A path as a word for a shell.
pub fn quoted(path: &Path) -> String {
    format!("'{}'", path.to_string_lossy().replace('\'', r"'\''"))
}

fn random_line() -> String {
    let mut random = [0; 16];
    // One that is known proves less, and nothing that is not so.
    let _ = aws_lc_rs::rand::fill(&mut random);
    format!("{:032x}", u128::from_be_bytes(random))
}
