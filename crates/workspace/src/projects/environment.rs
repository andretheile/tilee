//! The environment of a project: what its lock names, and nothing else.
//!
//! Only packages that are ready to be used are installed: building one from its source would run its code, with the
//! network open. So the project itself is not built either, but put on Python's path as it lies there. What pip and npm
//! print is the packages' own text; its end goes to whoever builds with the project.

use std::collections::HashSet;
use std::ffi::OsStr;
use std::io::{Seek as _, Write as _};
use std::path::{Path, PathBuf};
use std::process::Command;

use rustix::fs::{MemfdFlags, memfd_create};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_rules::projects::{LockFile, Packages};
use tilee_rules::text::spelled_out;

use super::package::{Installed, is_command, site_packages};
use super::uv::UvLock;
use super::{Kind, MIB, Programs, Slot, WRITING, lock_file, program, remove_own, text};
use crate::folder::{Folder, Writing};
use crate::refusal::{Refusal, Result};
use crate::request::Failure;

const PRINTED: usize = MIB as usize;
/// How many characters of the end of what the programs print are passed on.
const LOG: usize = 4000;
const NEW: &str = "env.new";
const MOST_COMMANDS: usize = 20;

/// The way to what is installed.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Way {
    /// The runner's proxy, which lets through to the index of packages and to the project's hosts.
    pub proxy: Option<String>,
    /// The certificate of a test's index, and its address.
    pub ca: Option<String>,
    pub index: Option<String>,
}

/// An environment that was built.
#[derive(Debug, Serialize, Deserialize)]
pub struct Built {
    pub kind: Kind,
    /// The file that said what to install.
    pub file: String,
    #[serde(flatten)]
    pub installed: Installed,
    /// The end of what the programs said that built it.
    pub log: String,
}

struct Builder<'a> {
    slot: &'a Slot,
    way: &'a Way,
    programs: Programs,
    log: String,
}

/// Builds what the lock file of the checkout names.
pub(super) fn of_repository(slot: &Slot, way: &Way, programs: Programs) -> Result<Built, Failure> {
    let repo = slot.repo()?;
    let file = lock_file::find(&repo)?;
    let kind = lock_file::kind(file);
    built(slot, way, programs, kind, file.as_str(), |builder| {
        let commands = if kind == Kind::Python { builder.python_of(&repo, file)? } else { builder.node_of(&repo, file)? };
        Ok(Installed { commands, ..Installed::nothing() })
    })
}

/// Builds the environment of exactly these packages.
pub(super) fn of_packages(slot: &Slot, packages: &Packages, way: &Way, programs: Programs) -> Result<Built, Failure> {
    built(slot, way, programs, Kind::Python, "packages.lock", |builder| {
        let env = builder.new_environment(&[])?;
        let lock = String::from(packages.lock().clone());
        builder.install(&lock, true, "the packages of the lock could not be installed (only ready-made packages are installed, each checked against its hash)")?;
        let installed = Installed::read(&env, packages.main())?;
        // Nothing is said to be there until all of it is. What a repository of the same name left goes.
        for mark in ["packages.sha256", "commit"] {
            slot.remove(mark)?;
        }
        builder.take_place(&env)?;
        slot.remove("repo")?;
        slot.folder.write("packages.lock", lock.as_bytes(), WRITING)?;
        slot.mark("packages.sha256", &packages.lock().sha256())?;
        Ok(installed)
    })
}

fn built(slot: &Slot, way: &Way, programs: Programs, kind: Kind, file: &str, build: impl FnOnce(&mut Builder<'_>) -> Result<Installed>) -> Result<Built, Failure> {
    let mut builder = Builder { slot, way, programs, log: String::new() };
    let installed = build(&mut builder);
    let log = end_of(&builder.log);
    if installed.is_err() {
        // What stays goes with the next.
        let _ = slot.remove(NEW);
    }
    match installed {
        Ok(installed) => Ok(Built { kind, file: file.to_owned(), installed, log }),
        Err(refusal) => Err(Failure { log, ..refusal.into() }),
    }
}

impl Builder<'_> {
    /// Runs a program to its end; `what` says what did not come of it when it fails.
    fn run(&mut self, command: Command, what: &str) -> Result<Vec<u8>> {
        let done = self.programs.run(command, PRINTED)?;
        for said in [&done.printed.out, &done.printed.err] {
            self.log.push_str(&String::from_utf8_lossy(said));
        }
        if done.status.success() { Ok(done.printed.out) } else { Err(Refusal::new("env_failed", what)) }
    }

    fn program(&self, name: impl AsRef<OsStr>, folder: &Path) -> Result<Command> {
        let mut command = program(name, folder);
        command.env("HOME", self.slot.own("home")?).env("TMPDIR", self.slot.own("tmp")?);
        command.envs(self.way.proxy.iter().flat_map(|proxy| ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"].map(|name| (name, proxy))));
        Ok(command)
    }

    /// Python in the new environment, which sees neither the folder it is started in nor what a home holds.
    fn python(&self) -> Result<Command> {
        let mut python = self.program(self.path().join("bin/python"), &self.slot.path)?;
        python.arg("-I");
        Ok(python)
    }

    fn path(&self) -> PathBuf {
        self.slot.path.join(NEW)
    }

    fn new_environment(&mut self, options: &[&str]) -> Result<Folder> {
        self.slot.remove(NEW)?;
        let mut python = self.program("python3", &self.slot.path)?;
        python.args(["-I", "-m", "venv"]).args(options).arg(self.path());
        self.run(python, "the Python environment could not be made")?;
        Ok(self.slot.folder.enter(NEW)?)
    }

    /// Installs these lines, each a package with its version, and nothing that they need besides.
    fn install(&mut self, lines: &str, is_hashed: bool, what: &str) -> Result<()> {
        let mut pip = self.python()?;
        pip.args(["-m", "pip", "install", "--no-deps", "--only-binary=:all:", "--no-cache-dir", "--no-input", "--disable-pip-version-check", "--progress-bar", "off"]);
        pip.args(["--index-url", self.way.index.as_deref().unwrap_or("https://pypi.org/simple")]);
        pip.args(self.way.ca.iter().flat_map(|ca| ["--cert", ca])).args(is_hashed.then_some("--require-hashes"));
        // No file of a configuration is read but what is said here.
        pip.env("PIP_CONFIG_FILE", "/dev/null").args(["-r", "/dev/stdin"]).stdin(given(lines.as_bytes())?);
        self.run(pip, what).map(drop)
    }

    /// Puts the new environment in the place of the old one.
    fn take_place(&self, env: &Folder) -> Result<()> {
        // Its programs begin with the path of the Python that runs them, which is about to change.
        let (old, new) = (format!("#!{}/bin/", self.path().display()), format!("#!{}/bin/", self.slot.path.join("env").display()));
        let bin = env.enter("bin")?;
        for name in bin.names()? {
            let Some(entry) = bin.look(&name)?.filter(|entry| entry.is_file()) else { continue };
            if let Some(script) = text(&bin, &name, MIB).as_deref().and_then(|script| script.strip_prefix(&*old)) {
                bin.write(&name, format!("{new}{script}").as_bytes(), Writing { mode: entry.mode(), ..WRITING })?;
            }
        }
        self.slot.replace("env", NEW)
    }

    /// The Python environment of a checkout, beside which it also has the packages of the image. Answers the
    /// project's own commands.
    fn python_of(&mut self, repo: &Folder, file: LockFile) -> Result<Vec<String>> {
        let env = self.new_environment(&["--system-site-packages"])?;
        let wanted = if file == LockFile::Uv { self.requirements_of_uv(repo)? } else { lock_file::requirements(repo, file)? };
        if !wanted.is_empty() {
            let what = format!("the packages {file} names could not be installed (only wheels are installed: building one from source would run its code)");
            self.install(&wanted.written()?, wanted.is_hashed(), &what)?;
        }
        let path = self.slot.path.join("repo").display().to_string();
        let sources = if repo.enter("src").is_ok() { format!("{path}/src\n") } else { String::new() };
        site_packages(&env)?.write("board-project.pth", format!("{path}\n{sources}").as_bytes(), Writing { mode: 0o644, ..WRITING })?;

        let scripts = text(repo, "pyproject.toml", MIB).map(|manifest| scripts(&manifest)).unwrap_or_default();
        let bin = env.enter("bin")?;
        for (name, script) in &scripts {
            bin.write(name, format!("#!{}/bin/python\n{script}", self.path().display()).as_bytes(), Writing { mode: 0o755, ..WRITING })?;
        }
        self.take_place(&env)?;
        Ok(scripts.into_iter().map(|(name, _)| name).collect())
    }

    fn requirements_of_uv(&mut self, repo: &Folder) -> Result<lock_file::Requirements> {
        /// Pip has the rules for the conditions in a lock, and this Python is what they are about.
        const HOLDS: &str = "import json, sys; from pip._vendor.packaging.markers import Marker\n\
                             print(json.dumps([Marker(marker).evaluate({'extra': ''}) for marker in json.load(sys.stdin)]))";
        const WHAT: &str = "the conditions in uv.lock could not be read";
        let lock = text(repo, "uv.lock", lock_file::most(LockFile::Uv)).ok_or_else(|| Refusal::new("env_failed", "uv.lock could not be read"))?;
        let lock = UvLock::read(&lock)?;
        let markers = lock.markers();
        let mut python = self.python()?;
        python.args(["-c", HOLDS]).stdin(given(&serde_json::to_vec(&markers).unwrap_or_default())?);
        let holds: Vec<bool> = serde_json::from_slice(&self.run(python, WHAT)?).map_err(|_| Refusal::new("env_failed", WHAT))?;
        // That was for this program, and nobody's to read.
        self.log.clear();
        let holds: HashSet<&str> = markers.iter().zip(holds).filter_map(|(marker, holds)| holds.then_some(*marker)).collect();
        lock_file::Requirements::read(&lock.requirements(&holds)?)
    }

    /// Node's modules, in the checkout. No script of a package's runs. Answers the project's own commands.
    fn node_of(&mut self, repo: &Folder, file: LockFile) -> Result<Vec<String>> {
        const REGISTRY: &str = "--registry=https://registry.npmjs.org/";
        let folder = self.slot.path.join("repo");
        let is_npm = file == LockFile::Npm;
        let mut node = self.program(if is_npm { "npm" } else { "yarn" }, &folder)?;
        node.envs([("npm_config_userconfig", "/dev/null"), ("npm_config_globalconfig", "/dev/null"), ("npm_config_update_notifier", "false")]);
        node.envs([("NODE_OPTIONS", "--max-old-space-size=1536"), ("NODE_USE_ENV_PROXY", "1")]);
        node.envs(self.way.ca.iter().flat_map(|ca| [("NODE_EXTRA_CA_CERTS", ca), ("npm_config_cafile", ca)]));
        if is_npm {
            node.args(["ci", "--ignore-scripts", "--omit=dev", "--no-audit", "--no-fund", REGISTRY]);
        } else {
            node.env("YARN_CACHE_FOLDER", self.slot.path.join("home/.yarn-cache"));
            node.args(["install", "--frozen-lockfile", "--ignore-scripts", "--non-interactive", "--no-default-rc", "--production", REGISTRY]);
        }
        let made = self.run(node, if is_npm { "npm ci failed" } else { "yarn install failed" });
        if made.is_err() {
            // The modules are built where they stay, and some of them are no environment.
            remove_own(repo, &folder, "node_modules")?;
        }
        made?;
        Ok(text(repo, "package.json", MIB).map(|manifest| commands_of_node(&manifest)).unwrap_or_default())
    }
}

/// A program's standard input: it is in the memory, so that nobody else reads it and nobody waits for it to be read.
fn given(input: &[u8]) -> Result<std::fs::File> {
    let mut file = std::fs::File::from(memfd_create("input", MemfdFlags::CLOEXEC)?);
    file.write_all(input)?;
    file.rewind()?;
    Ok(file)
}

/// The project's own commands (`[project.scripts]`), each as the text of a program without its first line.
fn scripts(manifest: &str) -> Vec<(String, String)> {
    let manifest: toml::Table = manifest.parse().unwrap_or_default();
    let scripts = manifest.get("project").and_then(|project| project.get("scripts")?.as_table());
    let script = |(name, target): (&String, &toml::Value)| {
        let (module, function) = target.as_str()?.split_once(':').map(|(module, function)| (module.trim(), function.trim()))?;
        let is_dotted = |name: &str| {
            name.split('.').all(|part| !part.is_empty() && !part.starts_with(|c: char| c.is_ascii_digit()) && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'))
        };
        if !is_command(name) || !is_dotted(module) || !is_dotted(function) {
            return None;
        }
        let first = function.split('.').next().unwrap_or_default();
        Some((name.clone(), format!("import sys\nfrom {module} import {first}\nsys.exit({function}())\n")))
    };
    scripts.into_iter().flatten().take(MOST_COMMANDS).filter_map(script).collect()
}

/// The project's own commands, as the `bin` of its `package.json` names them.
fn commands_of_node(manifest: &str) -> Vec<String> {
    let manifest: Value = serde_json::from_str(manifest).unwrap_or_default();
    let names = match &manifest["bin"] {
        Value::String(_) => manifest["name"].as_str().and_then(|name| name.rsplit('/').next()).into_iter().collect(),
        Value::Object(bin) => bin.keys().map(String::as_str).collect(),
        _ => Vec::new(),
    };
    names.into_iter().take(MOST_COMMANDS).filter(|name| is_command(name)).map(str::to_owned).collect()
}

/// The end of what the programs printed, from the start of a line where one is near. Nothing in it hides, so that only
/// a line feed starts a line.
fn end_of(log: &str) -> String {
    let log = spelled_out(log);
    let Some((start, _)) = log.char_indices().rev().nth(LOG - 1) else { return log };
    let end = &log[start..];
    match end.split_once('\n') {
        Some((begun, rest)) if begun.len() < 200 => rest.to_owned(),
        _ => end.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_projects_commands_are_programs_that_call_what_it_names() {
        let manifest = "[project]\nname = \"x\"\n[project.scripts]\ncoach = \"coach.cli:main\"\nplan = \" a : B.run \"\npython3 = \"a:b\"\n\"../x\" = \"a:b\"\nbad = \"a:b()\"\nnone = \"a\"\nnumber = 1\n";
        assert_eq!(
            scripts(manifest),
            [("coach", "import sys\nfrom coach.cli import main\nsys.exit(main())\n"), ("plan", "import sys\nfrom a import B\nsys.exit(B.run())\n")]
                .map(|(a, b)| (a.to_owned(), b.to_owned()))
        );
        assert_eq!(scripts("[project"), []);
        assert_eq!(commands_of_node(r#"{ "name": "@anna/plan", "bin": "./cli.js" }"#), ["plan"]);
        assert_eq!(commands_of_node(r#"{ "bin": { "a": "a.js", "b/c": "b.js", "activate": "x" } }"#), ["a"]);
        assert_eq!(commands_of_node("[]"), Vec::<String>::new());
    }

    #[test]
    fn the_end_of_a_long_log_begins_with_a_line_and_hides_nothing() {
        assert_eq!(end_of("one\r\ntwo\u{202e}"), "one<U+000D>\ntwo<U+202E>");
        let long = format!("{}\nlast ä\n", "x".repeat(100)).repeat(60);
        let end = end_of(&long);
        assert!(end.starts_with("xxx") || end.starts_with("last"), "{end}");
        assert!(end.chars().count() <= LOG && end.chars().count() > LOG - 200);
        assert_eq!(end_of(&"y".repeat(9000)).len(), LOG);
    }
}
