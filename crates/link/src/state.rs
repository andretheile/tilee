//! What each end keeps in its folder. The hub's end has its key and the machines it knows, one line for
//! each: its name, its public key and when it was made. A machine's end has the hub it belongs to and its
//! own key. Every file is written whole beside its place and then moved there, so that a reader never
//! sees half of one, and only the link's user can read them.

use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Write as _};
use std::os::unix::fs::OpenOptionsExt as _;
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::time::SystemTime;

use anyhow::{Context, Result, anyhow, bail};
use tilee_clock::Time;

use crate::keys::{PublicKey, SecretKey};

/// The name of a machine: 1 to 40 lowercase letters, digits, `_` and `-`, as the hub and the provisioner have it.
#[derive(Clone, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub struct MachineName(String);

impl FromStr for MachineName {
    type Err = anyhow::Error;
    fn from_str(text: &str) -> Result<Self> {
        let letter = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit();
        if text.len() > 40 || !text.starts_with(letter) || !text.chars().all(|c| letter(c) || c == '_' || c == '-') {
            bail!("{text:?} is not a machine's name: 1 to 40 lowercase letters, digits, \"_\" and \"-\", starting with a letter or digit");
        }
        Ok(Self(text.to_owned()))
    }
}

impl std::fmt::Display for MachineName {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

fn read(file: &Path) -> Result<Option<String>> {
    match fs::read_to_string(file) {
        Ok(text) => Ok(Some(text)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error).with_context(|| format!("{} cannot be read", file.display())),
    }
}

fn write(file: &Path, text: &str) -> Result<()> {
    let next = file.with_extension("next");
    let written = || -> std::io::Result<()> {
        match fs::remove_file(&next) {
            Err(error) if error.kind() != ErrorKind::NotFound => return Err(error),
            _ => {}
        }
        let mut open = OpenOptions::new().write(true).create_new(true).mode(0o600).open(&next)?;
        open.write_all(text.as_bytes())?;
        open.sync_all()?;
        fs::rename(&next, file)?;
        // The folder too, so that the file is there after a power cut once this says so.
        File::open(file.parent().unwrap_or(Path::new("/")))?.sync_all()
    };
    written().with_context(|| format!("{} cannot be written", file.display()))
}

/// A machine the hub's end lets in.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Machine {
    pub name: MachineName,
    pub key: PublicKey,
    pub since: String,
}

/// The folder of the hub's end.
#[derive(Clone)]
pub struct HubState {
    folder: PathBuf,
}

impl HubState {
    pub fn new(folder: impl Into<PathBuf>) -> Self {
        Self { folder: folder.into() }
    }

    /// The hub's own key, made at the first call.
    pub fn key(&self) -> Result<SecretKey> {
        let file = self.folder.join("key");
        if let Some(text) = read(&file)? {
            return SecretKey::from_secret_text(text.trim()).with_context(|| format!("{} is damaged", file.display()));
        }
        let key = SecretKey::generate()?;
        write(&file, &format!("{}\n", key.secret_text()))?;
        Ok(key)
    }

    pub fn machines(&self) -> Result<Vec<Machine>> {
        let file = self.folder.join("machines");
        let text = read(&file)?.unwrap_or_default();
        let line = |line: &str| -> Result<Machine> {
            let [name, key, since] = line.split(' ').collect::<Vec<_>>().try_into().map_err(|_| anyhow!("a line has three parts"))?;
            Ok(Machine { name: name.parse()?, key: key.parse()?, since: since.to_owned() })
        };
        text.lines().map(line).collect::<Result<_>>().with_context(|| format!("{} is damaged", file.display()))
    }

    /// Lets the holder of `key` in as `name`. A key the machine had before no longer counts.
    pub fn add(&self, name: MachineName, key: PublicKey) -> Result<()> {
        let mut machines = self.machines()?;
        machines.retain(|machine| machine.name != name);
        machines.push(Machine { name, key, since: Time::from(SystemTime::now()).to_string() });
        self.keep(&machines)
    }

    /// No longer lets `name` in; whether it was known.
    pub fn forget(&self, name: &MachineName) -> Result<bool> {
        let mut machines = self.machines()?;
        let before = machines.len();
        machines.retain(|machine| machine.name != *name);
        self.keep(&machines)?;
        Ok(machines.len() < before)
    }

    fn keep(&self, machines: &[Machine]) -> Result<()> {
        let lines: String = machines.iter().map(|m| format!("{} {} {}\n", m.name, m.key, m.since)).collect();
        write(&self.folder.join("machines"), &lines)
    }
}

/// What a machine's end needs to reach its hub.
#[derive(Clone)]
pub struct Membership {
    pub name: MachineName,
    /// `host:port` of the hub's end.
    pub address: String,
    pub hub: PublicKey,
    pub key: SecretKey,
}

/// The folder of a machine's end.
pub struct MachineState {
    folder: PathBuf,
}

impl MachineState {
    pub fn new(folder: impl Into<PathBuf>) -> Self {
        Self { folder: folder.into() }
    }

    fn file(&self) -> PathBuf {
        self.folder.join("hub")
    }

    pub fn join(&self, to: &Membership) -> Result<()> {
        write(&self.file(), &format!("{}\n{}\n{}\n{}\n", to.name, to.address, to.hub, to.key.secret_text()))
    }

    /// The hub this machine belongs to, or none before it joined one.
    pub fn membership(&self) -> Result<Option<Membership>> {
        let Some(text) = read(&self.file())? else { return Ok(None) };
        let parse = || -> Result<Membership> {
            let [name, address, hub, key] = text.lines().collect::<Vec<_>>().try_into().map_err(|_| anyhow!("it has four lines"))?;
            Ok(Membership { name: name.parse()?, address: address.to_owned(), hub: hub.parse()?, key: SecretKey::from_secret_text(key)? })
        };
        parse().map(Some).with_context(|| format!("{} is damaged", self.file().display()))
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt as _;

    use super::*;

    fn key() -> PublicKey {
        SecretKey::generate().unwrap().public().unwrap()
    }

    #[test]
    fn the_hub_keeps_its_key_and_its_machines() {
        let folder = tempfile::tempdir().unwrap();
        let state = HubState::new(folder.path());
        assert_eq!(state.key().unwrap().secret_text(), state.key().unwrap().secret_text());
        assert_eq!(fs::metadata(folder.path().join("key")).unwrap().permissions().mode() & 0o777, 0o600);
        assert!(state.machines().unwrap().is_empty());
        let (first, second, east): (_, _, MachineName) = (key(), key(), "east".parse().unwrap());
        state.add(east.clone(), first).unwrap();
        state.add("west".parse().unwrap(), key()).unwrap();
        // A new code for a machine ends the one before.
        state.add(east.clone(), second).unwrap();
        let machines = state.machines().unwrap();
        assert_eq!(machines.len(), 2);
        assert_eq!(machines.iter().find(|m| m.name == east).unwrap().key, second);
        assert!(state.forget(&east).unwrap());
        assert!(!state.forget(&east).unwrap());
        assert_eq!(state.machines().unwrap().len(), 1);
    }

    #[test]
    fn a_damaged_file_is_said_and_not_taken_for_an_empty_one() {
        let folder = tempfile::tempdir().unwrap();
        fs::write(folder.path().join("machines"), "east\n").unwrap();
        assert!(HubState::new(folder.path()).machines().unwrap_err().to_string().contains("damaged"));
        fs::write(folder.path().join("hub"), "east\nhub:4443\n").unwrap();
        assert!(MachineState::new(folder.path()).membership().err().unwrap().to_string().contains("damaged"));
    }

    #[test]
    fn names_are_the_hubs() {
        for good in ["main", "a", "0-east_2", &"a".repeat(40)] {
            assert!(good.parse::<MachineName>().is_ok(), "{good}");
        }
        for bad in ["", "-a", "_a", "East", "a b", "a\nb", "é", &"a".repeat(41)] {
            assert!(bad.parse::<MachineName>().is_err(), "{bad:?}");
        }
    }
}
