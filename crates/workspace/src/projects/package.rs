//! The main package of a project, as pip installed it: its programs, and what it says of itself in its contract. Its
//! files are read, and nothing of it is run.

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_rules::hash::sha256;
use tilee_rules::projects::contract::Contract;
use tilee_rules::projects::{Locked, PackageName};

use super::{MIB, text};
use crate::folder::Folder;
use crate::refusal::{Refusal, Result};

const LARGEST_CONTRACT: u64 = 256 * 1024;
const MOST_COMMANDS: usize = 20;

/// What the runner keeps of it.
#[derive(Debug, Serialize, Deserialize)]
pub struct Installed {
    /// Its programs in the environment's `bin`, by their names.
    pub commands: Vec<String>,
    pub contract: Contract,
    /// What was left out of the contract's settings, and why.
    pub notes: Vec<String>,
}

impl Installed {
    pub(super) fn nothing() -> Self {
        Self { commands: Vec::new(), contract: Contract::Missing, notes: Vec::new() }
    }

    pub(super) fn read(env: &Folder, main: &Locked) -> Result<Self> {
        let Some((packages, info)) = find(env, main)? else { return Ok(Self::nothing()) };
        let bin = env.enter("bin")?;
        let commands = text(&info, "entry_points.txt", MIB).map(|points| console_scripts(&points)).unwrap_or_default();
        let commands: Vec<_> = commands.into_iter().filter(|name| is_command(name) && bin.look(name).ok().flatten().is_some_and(|entry| entry.is_file())).collect();
        let (contract, notes) = match document(&packages, &info, &main.name) {
            Ok(Some(document)) => Contract::read(&document, &commands),
            Ok(None) => (Contract::Missing, Vec::new()),
            Err(why) => (Contract::Unreadable(why), Vec::new()),
        };
        Ok(Self { commands, contract, notes })
    }
}

/// The environment's folder of packages.
pub(super) fn site_packages(env: &Folder) -> Result<Folder> {
    let lib = env.enter("lib")?;
    let of_python = |name: &std::ffi::OsString| name.to_str().and_then(|name| name.strip_prefix("python3.")).is_some_and(|minor| minor.parse::<u8>().is_ok());
    let name = lib.names()?.into_iter().find(of_python).ok_or_else(|| Refusal::new("ENOENT", "the environment has no folder of packages"))?;
    Ok(lib.enter(name)?.enter("site-packages")?)
}

/// The folder of packages, and the one in it with what pip wrote about the main package.
fn find(env: &Folder, main: &Locked) -> Result<Option<(Folder, Folder)>> {
    let packages = site_packages(env)?;
    for name in packages.names()?.into_iter().filter(|name| name.to_string_lossy().ends_with(".dist-info")) {
        let Ok(info) = packages.enter(&name) else { continue };
        let about = text(&info, "METADATA", 4 * MIB).unwrap_or_default();
        let field = |name: &str| about.lines().take_while(|line| !line.is_empty()).find_map(|line| Some(line.strip_prefix(name)?.strip_prefix(':')?.trim()));
        let is_it = field("Name").is_some_and(|name| PackageName::try_from(name).is_ok_and(|name| name == main.name));
        if is_it && field("Version") == Some(&main.version) {
            return Ok(Some((packages, info)));
        }
    }
    Ok(None)
}

/// The names in the part `[console_scripts]`, one in each line `name = module:function`.
fn console_scripts(points: &str) -> Vec<String> {
    let mut is_it = false;
    let mut names = Vec::new();
    // A line that begins with a space goes on with the one before.
    for line in points.lines().filter(|line| !line.starts_with([' ', '\t', '#', ';'])).map(str::trim_end) {
        if let Some(part) = line.strip_prefix('[').and_then(|line| line.strip_suffix(']')) {
            is_it = part == "console_scripts";
        } else if is_it && let Some((name, _)) = line.split_once('=') {
            names.push(name.trim_end().to_owned());
        }
    }
    names.truncate(MOST_COMMANDS);
    names
}

/// Whether a program may be a project's own command: a plain name, and none of the environment's programs.
pub(super) fn is_command(name: &str) -> bool {
    let is_plain = name.len() <= 64 && name.starts_with(|c: char| c.is_ascii_alphanumeric()) && name.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b));
    is_plain && !["python", "pip", "activate", "Activate", "deactivate"].iter().any(|own| name.starts_with(own))
}

/// The package's `contract.toml`, in the folder of one of its modules; None when it has none, or why it cannot be read
/// as one.
fn document(packages: &Folder, info: &Folder, main: &PackageName) -> Result<Option<Value>, String> {
    // Each line is a file's path, its hash and its size.
    let record = text(info, "RECORD", 4 * MIB).unwrap_or_default();
    let found: Vec<_> = record.lines().filter_map(|line| line.split_once(',')).filter_map(|(path, rest)| Some((path, module_of(path)?, rest.split(',').next()?))).collect();
    let (path, module, hash) = match found[..] {
        [] => return Ok(None),
        [one] => one,
        _ => return Err(format!("the package names {} files contract.toml in its top-level folders; a package has one contract", found.len())),
    };
    let file = packages.enter(module).and_then(|module| module.open_file("contract.toml")).ok().filter(|file| file.entry.is_file());
    let mut file = file.ok_or_else(|| format!("the package's RECORD names {path}, which is not installed as a file"))?;
    let raw = file.read(LARGEST_CONTRACT).map_err(|error| format!("{path} could not be read ({error})"))?;
    let raw = raw.ok_or_else(|| format!("{path} is larger than {} KB; a contract is at most that", LARGEST_CONTRACT / 1024))?;
    let is_another = |hash: &str| URL_SAFE_NO_PAD.decode(hash).map_or(true, |hash| hash.iter().map(|byte| format!("{byte:02x}")).collect::<String>() != sha256(&raw));
    if hash.strip_prefix("sha256=").is_some_and(is_another) {
        return Err(format!("{path} is not the file the package's RECORD names (its hash differs)"));
    }
    let text = std::str::from_utf8(&raw).map_err(|_| format!("{path} is not UTF-8"))?;
    let document: Value = toml::from_str(text).map_err(|error| {
        let before = &text[..error.span().map_or(0, |span| span.start)];
        let line = before.rsplit('\n').next().unwrap_or_default();
        format!("{path} is not TOML (line {}, column {})", before.matches('\n').count() + 1, line.chars().count() + 1)
    })?;
    if document.get("schema_version").and_then(Value::as_i64) != Some(1) {
        return Err(format!("{path} has no schema_version = 1, the only form this workspace reads"));
    }
    let name = document.get("package").and_then(|package| package.get("name")).and_then(Value::as_str);
    if !name.is_some_and(|name| PackageName::try_from(name).is_ok_and(|name| name == *main)) {
        return Err(format!("[package].name of {path} is not {main}, the project's main package"));
    }
    Ok(Some(document))
}

/// The module `coach` of `coach/contract.toml`.
fn module_of(path: &str) -> Option<&str> {
    let module = path.strip_suffix("/contract.toml")?;
    let is_one = (1..=100).contains(&module.len()) && !module.starts_with(|c: char| c.is_ascii_digit()) && module.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
    is_one.then_some(module)
}
