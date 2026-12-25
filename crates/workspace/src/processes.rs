//! The processes of this machine, as `/proc` shows them, and their end.

use std::fs;

use nix::sys::signal::{Signal, kill, killpg};
use nix::unistd::Pid;

struct Stat {
    state: u8,
    parent: i32,
    group: i32,
    session: i32,
}

/// None when it is gone.
fn stat(pid: i32) -> Option<Stat> {
    let text = fs::read(format!("/proc/{pid}/stat")).ok()?;
    // The name of its program may hold anything; what follows the last parenthesis does not.
    let after = text.iter().rposition(|&byte| byte == b')')? + 2;
    let mut parts = std::str::from_utf8(text.get(after..)?).ok()?.split(' ');
    let state = *parts.next()?.as_bytes().first()?;
    let mut number = || parts.next()?.parse().ok();
    Some(Stat { state, parent: number()?, group: number()?, session: number()? })
}

fn all() -> impl Iterator<Item = i32> {
    fs::read_dir("/proc").into_iter().flatten().filter_map(|entry| entry.ok()?.file_name().to_str()?.parse().ok())
}

/// One that has ended is a zombie until its parent heard of it.
fn lives(stat: &Stat) -> bool {
    !matches!(stat.state, b'Z' | b'X')
}

/// The process and its parents, nearest first, up to the first of the machine.
pub(crate) fn chain(pid: i32) -> Vec<i32> {
    let mut chain = Vec::new();
    let mut next = Some(pid);
    while let Some(pid) = next.filter(|&pid| pid > 1 && !chain.contains(&pid) && chain.len() < 128) {
        chain.push(pid);
        next = stat(pid).map(|stat| stat.parent);
    }
    chain
}

/// What a process belongs to: itself, its parents, and who leads its session and its group. A leader outside of this
/// container is not there.
pub fn above(pid: i32) -> Vec<i32> {
    let leaders = stat(pid).into_iter().flat_map(|stat| [stat.session, stat.group]).filter(|&leader| leader > 0);
    chain(pid).into_iter().chain(leaders).collect()
}

/// A signal stopped it, and nothing has let it go on.
pub(crate) fn is_stopped(pid: i32) -> bool {
    stat(pid).is_some_and(|stat| stat.state == b'T')
}

/// Every living process below this one.
fn below_me() -> Vec<i32> {
    let living: Vec<(i32, i32)> = all().filter_map(|pid| stat(pid).filter(lives).map(|stat| (pid, stat.parent))).collect();
    let mut found = vec![Pid::this().as_raw()];
    let mut next = 0;
    while let Some(&parent) = found.get(next) {
        found.extend(living.iter().filter(|(_, its)| *its == parent).map(|(pid, _)| *pid));
        next += 1;
    }
    found.split_off(1)
}

/// Sends a signal to every group of processes below this one, but not to its own: to the program it started,
/// and to what that put into groups of its own.
pub(crate) fn signal_below_me(signal: Signal) {
    let mut groups: Vec<i32> = below_me().into_iter().filter_map(|pid| stat(pid).map(|stat| stat.group)).collect();
    groups.sort_unstable();
    groups.dedup();
    let own = nix::unistd::getpgrp().as_raw();
    for group in groups.into_iter().filter(|&group| group > 1 && group != own) {
        // It may have ended since.
        let _ = killpg(Pid::from_raw(group), signal);
    }
}

/// Ends every process below this one, which is where also what detached itself has come (this is a subreaper).
pub(crate) fn end_below_me() {
    for _ in 0..200 {
        let left = below_me();
        if left.is_empty() {
            return;
        }
        for pid in left {
            let _ = kill(Pid::from_raw(pid), Signal::SIGKILL);
        }
        while let Ok(Some(_)) = rustix::process::wait(rustix::process::WaitOptions::NOHANG) {}
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
}

/// The living processes that a user's signal reaches, but this one: those whose real or saved id is the user's.
pub(crate) fn of_user(uid: u32) -> Vec<i32> {
    let me = Pid::this().as_raw();
    let is_theirs = |pid: i32| {
        let status = fs::read_to_string(format!("/proc/{pid}/status")).ok()?;
        let ids: Vec<u32> = status.lines().find_map(|line| line.strip_prefix("Uid:"))?.split_whitespace().filter_map(|id| id.parse().ok()).collect();
        Some(matches!(ids[..], [real, _, saved, _] if real == uid || saved == uid))
    };
    all().filter(|&pid| pid != me && is_theirs(pid) == Some(true) && stat(pid).is_some_and(|stat| lives(&stat))).collect()
}

#[cfg(test)]
mod tests {
    use std::process::Command;

    use super::*;

    #[test]
    fn a_chain_leads_from_a_process_to_its_parents() {
        let me = Pid::this().as_raw();
        let mut child = Command::new("sleep").arg("60").spawn().unwrap();
        let pid = i32::try_from(child.id()).unwrap();
        assert_eq!(chain(pid)[..2], [pid, me]);
        assert!(below_me().contains(&pid));
        assert!(above(pid).ends_with(&[nix::unistd::getsid(None).unwrap().as_raw(), nix::unistd::getpgrp().as_raw()]));
        assert!(of_user(nix::unistd::geteuid().as_raw()).contains(&pid));
        assert!(!of_user(4_000_000_000).contains(&pid));
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(chain(pid).len() <= 1);
        assert!(chain(1).is_empty());
        assert_eq!(above(pid), [pid]);
    }

    #[test]
    fn a_program_with_a_parenthesis_in_its_name_is_read_right() {
        let dir = tempfile::tempdir().unwrap();
        let program = dir.path().join("a) Z 1 (b");
        fs::copy("/bin/sleep", &program).unwrap();
        let mut child = Command::new(&program).arg("60").spawn().unwrap();
        let stat = stat(i32::try_from(child.id()).unwrap()).unwrap();
        assert_eq!((stat.parent, lives(&stat)), (Pid::this().as_raw(), true));
        child.kill().unwrap();
        child.wait().unwrap();
    }
}
