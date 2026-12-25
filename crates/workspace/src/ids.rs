//! Who a process is.

use std::ffi::CString;
use std::path::PathBuf;

use nix::unistd::{Gid, Group, Uid, User, geteuid, getresgid, getresuid, setgroups, setresgid, setresuid};
use rustix::process::{DumpableBehavior, dumpable_behavior, set_dumpable_behavior};
use rustix::thread::set_thread_res_uid;
use serde::{Deserialize, Serialize};

use crate::refusal::{About as _, Refusal, Result};

/// A user of the image.
#[derive(Clone, Debug)]
pub struct Account {
    pub name: String,
    pub uid: u32,
    pub gid: u32,
    pub home: PathBuf,
}

impl Account {
    pub fn of(name: &str) -> Result<Self> {
        let user = User::from_name(name).about(name)?.ok_or_else(|| Refusal::new("ENOENT", format!("the user {name} is missing from this image")))?;
        Ok(Self { name: user.name, uid: user.uid.as_raw(), gid: user.gid.as_raw(), home: user.dir })
    }

    /// Turns this process, which is root's, into one of this user's for good: no way leads back, and no right of
    /// root's is left.
    pub(crate) fn enter(&self, keeper: Option<u32>) -> Result<Ids> {
        let name = CString::new(self.name.as_str()).map_err(|_| Refusal::new("EINVAL", "a user's name holds no zero byte"))?;
        let gid = Gid::from_raw(self.gid);
        setgroups(&nix::unistd::getgrouplist(&name, gid)?)?;
        setresgid(gid, gid, gid)?;
        let now = getresgid()?;
        let ids = Ids { user: self.uid, keeper };
        ids.take()?;
        if (now.real, now.effective, now.saved) != (gid, gid, gid) || status("CapEff")? != 0 || status("CapPrm")? != 0 {
            return Err(Refusal::new("EPERM", format!("a right of root's is left to {}", self.name)));
        }
        rustix::process::umask(rustix::fs::Mode::from_raw_mode(0o002));
        std::env::set_current_dir("/")?;
        Ok(ids)
    }
}

/// The number of a group of the image.
pub(crate) fn group(name: &str) -> Result<u32> {
    let group = Group::from_name(name).about(name)?.ok_or_else(|| Refusal::new("ENOENT", format!("the group {name} is missing from this image")))?;
    Ok(group.gid.as_raw())
}

/// A line of numbers of this process's in `/proc/self/status`, which are hexadecimal for a set of rights.
pub(crate) fn status(name: &str) -> Result<u64> {
    let text = std::fs::read_to_string("/proc/self/status").about("/proc/self/status")?;
    let value = text.lines().find_map(|line| line.strip_prefix(name)?.strip_prefix(":\t"));
    value.and_then(|value| u64::from_str_radix(value.trim(), 16).ok()).ok_or_else(|| Refusal::new("EIO", format!("/proc/self/status says nothing of {name}")))
}

/// The ids of a process that works for a user.
///
/// With a keeper it acts as the user, whose id is only its effective one; its real and saved ones are the
/// keeper's, which no file and no other process has. So no process of that user can signal, stop or trace it.
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub(crate) struct Ids {
    pub user: u32,
    pub keeper: Option<u32>,
}

impl Ids {
    /// Takes these ids. A program that is started has its effective id as its saved one, so a process with a
    /// keeper has to take its own again; until then a signal of the user's reaches it.
    pub fn take(self) -> Result<()> {
        become_exactly(Uid::from_raw(self.keeper.unwrap_or(self.user)), Uid::from_raw(self.user))?;
        if self.keeper.is_some() {
            // Whatever the machine's settings say of a process whose ids changed.
            set_dumpable_behavior(DumpableBehavior::NotDumpable)?;
            if dumpable_behavior()? != DumpableBehavior::NotDumpable {
                return Err(Refusal::new("EPERM", "this process can be traced"));
            }
        }
        Ok(())
    }

    /// Does something with this thread as the user alone, so that a signal to everybody reaches the user's processes and
    /// not its keeper's.
    pub fn as_the_user_alone<T>(self, what: impl FnOnce() -> T) -> Result<T> {
        let (user, keeper) = (rustix::process::Uid::from_raw(self.user), rustix::process::Uid::from_raw(self.keeper.unwrap_or(self.user)));
        set_thread_res_uid(user, user, keeper)?;
        let done = what();
        set_thread_res_uid(keeper, user, keeper)?;
        Ok(done)
    }

    /// Becomes the user alone, as every program is that is started for them: nothing leads back.
    pub fn user_alone() -> Result<()> {
        become_exactly(geteuid(), geteuid())
    }
}

fn become_exactly(outer: Uid, user: Uid) -> Result<()> {
    if user.is_root() || outer.is_root() {
        return Err(Refusal::new("EPERM", "this never works as root"));
    }
    setresuid(outer, user, outer)?;
    let now = getresuid()?;
    if (now.real, now.effective, now.saved) != (outer, user, outer) {
        return Err(Refusal::new("EPERM", "the ids are not those that were taken"));
    }
    Ok(())
}
