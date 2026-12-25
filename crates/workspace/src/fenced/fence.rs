//! What a program can open at all, by the kernel's Landlock, whatever its user may read otherwise.

use std::os::fd::{AsFd, OwnedFd};
use std::path::Path;

use landlock::{ABI, Access as _, AccessFs, AccessNet, BitFlags, PathBeneath, PathFd, Ruleset, RulesetAttr as _, RulesetCreated, RulesetCreatedAttr as _, RulesetStatus, Scope};
use rustix::fs::{FileType, fstat};

use crate::refusal::{Refusal, Result};

/// The newest rules that are known here. An older kernel takes those of them that it has.
const RULES: ABI = ABI::V10;
/// What the system's programs need of the system.
const PROGRAMS: [&str; 5] = ["/usr", "/bin", "/sbin", "/lib", "/lib64"];
const SETTINGS: [&str; 10] = [
    "/etc/ld.so.cache",
    "/etc/localtime",
    "/etc/timezone",
    "/etc/mime.types",
    "/etc/passwd",
    "/etc/group",
    "/etc/nsswitch.conf",
    "/etc/ssl/openssl.cnf",
    "/etc/python3",
    "/etc/python3.13",
];
const DEVICES: [&str; 4] = ["/dev/null", "/dev/zero", "/dev/random", "/dev/urandom"];

/// From here on this process, and whatever it starts or becomes, opens nothing but the system's programs and what
/// they need, what is in `reaches`, to read and to run, and `own`, to write too. It connects to nothing, and
/// signals nobody outside. Nothing takes that away again.
pub fn close(reaches: &[OwnedFd], own: &Path) -> Result<()> {
    set(reaches, own).map_err(|error| Refusal::new("EPERM", format!("the kernel does not close it in: {error}"))).and_then(|status| {
        if status == RulesetStatus::NotEnforced {
            return Err(Refusal::new("no_landlock", "the kernel of this server has no Landlock, without which a tile's program cannot be fenced"));
        }
        Ok(())
    })
}

fn set(reaches: &[OwnedFd], own: &Path) -> std::result::Result<RulesetStatus, Box<dyn std::error::Error>> {
    let everything = AccessFs::from_all(RULES);
    let read = AccessFs::ReadFile | AccessFs::ReadDir;
    let run = read | AccessFs::Execute;
    let mut rules = Ruleset::default().handle_access(everything)?.handle_access(AccessNet::from_all(RULES))?.scope(Scope::from_all(RULES))?.create()?;
    let of_the_system =
        PROGRAMS.map(|path| (path, run)).into_iter().chain(SETTINGS.map(|path| (path, read))).chain(DEVICES.map(|path| (path, AccessFs::ReadFile | AccessFs::WriteFile)));
    for (path, rights) in of_the_system {
        // Not every system has each of them.
        if let Ok(there) = PathFd::new(path) {
            rules = allow(rules, there, rights)?;
        }
    }
    for there in reaches {
        rules = allow(rules, there, run)?;
    }
    rules = allow(rules, PathFd::new(own)?, everything & !(AccessFs::MakeChar | AccessFs::MakeBlock))?;
    Ok(rules.restrict_self()?.ruleset)
}

fn allow(rules: RulesetCreated, there: impl AsFd, rights: BitFlags<AccessFs>) -> std::result::Result<RulesetCreated, Box<dyn std::error::Error>> {
    // A rule for something that is no folder names rights of files alone, and a file that is read is not run.
    let rights = if FileType::from_raw_mode(fstat(&there)?.st_mode) == FileType::Directory { rights } else { rights & (AccessFs::ReadFile | AccessFs::WriteFile) };
    Ok(rules.add_rule(PathBeneath::new(there, rights))?)
}
