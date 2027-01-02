//! `board-prep`, which makes a workspace's volumes ready for this image, before its container is made.
//!
//! `scripts/add-workspace` starts it each time, and `compose.workspace.yaml` at every `up`, in a container of its
//! own without a network, as root with the rights to change owners and modes. It may run beside the workspace: what
//! the workspace's users can rename is held by descriptors ([`walk`]). Running it again changes nothing that is
//! right already, and what the volumes hold keeps its content.

mod walk;

use std::ffi::OsString;
use std::fmt::Display;
use std::io::{BufRead as _, Read as _};
use std::path::Path;
use std::process::ExitCode;

use nix::unistd::geteuid;
use rustix::io::Errno;

use crate::folder::{Entry, Folder, Kind, Writing, mounted};
use crate::ids::{Account, group};
use crate::memory::{self, MEMORY, Owners};
use crate::refusal::{About as _, Refusal, Result};
use crate::start::Role;
use crate::volumes::{DATABASE, FILES, HOMES, KEPT, MARKER, Marked, REPO, RUNNERS, few, mark, marked, residents};
use walk::{Wanted, put_right};

const USAGE: &str = "usage: board-prep forward [--connector] [--token-stdin | --token-file FILE]";

fn say(text: impl Display) {
    println!("board-prep: {text}");
}

/// The program. Its first argument is a word that has been there since it had more than one way to go.
pub(crate) fn run(args: &[OsString]) -> ExitCode {
    let mut role = Role::Workspace;
    let mut source = None;
    let mut args = args.iter();
    let mut is_right = args.next().is_some_and(|word| word == "forward");
    while let Some(arg) = args.next() {
        match arg.to_str() {
            Some("--connector") => role = Role::Connector,
            Some("--token-stdin") if source.is_none() => source = Some(None),
            Some("--token-file") if source.is_none() => match args.next() {
                Some(file) => source = Some(Some(Path::new(file))),
                None => is_right = false,
            },
            _ => is_right = false,
        }
    }
    if !is_right {
        eprintln!("{USAGE}");
        return ExitCode::from(2);
    }
    let prepared = (|| {
        if !geteuid().is_root() {
            return Err(Refusal::new("EPERM", "runs as root, in the short-lived container that scripts/add-workspace starts"));
        }
        let token = source.map(|file| read_token(role, file)).transpose()?;
        prepare(role, token.as_deref())
    })();
    match prepared {
        Ok(()) => ExitCode::SUCCESS,
        Err(refusal) => {
            eprintln!("board-prep: {refusal}");
            ExitCode::FAILURE
        }
    }
}

fn prepare(role: Role, token: Option<&str>) -> Result<()> {
    let homes = Folder::open(HOMES).about(HOMES)?;
    let residents = residents()?;
    let found = marked(&homes).map_err(|refusal| {
        let message = format!("{HOMES}/{MARKER} cannot be read ({refusal}); look at it before anything else is changed. Nothing was changed.");
        Refusal::new(&refusal.code, message)
    })?;
    let is_new = match found {
        Marked::Prepared => false,
        Marked::Not => true,
        Marked::Otherwise(found) => {
            return Err(Refusal::new(
                "EINVAL",
                format!(
                    "{HOMES}/{MARKER} says {found}; this image takes volumes as prepared only with layout \"users\", phase \"done\" and a manifest. \
                     Look at it before anything else is changed. Nothing was changed."
                ),
            ));
        }
    };
    if is_new {
        let foreign = foreign(&homes, &residents)?;
        if !foreign.is_empty() {
            return Err(Refusal::new(
                "EINVAL",
                format!(
                    "{HOMES} has no marker ({MARKER}) and holds what this image does not make: {}. These volumes were not prepared for this image, \
                     so nothing was changed. Look at them before anything else is done.",
                    few(&foreign)
                ),
            ));
        }
        say(format_args!("no marker in {HOMES}: preparing the volumes as a new workspace's"));
    }
    let mut notes = Vec::new();
    repository(&mut notes)?;
    for account in &residents {
        home(&homes, account)?;
    }
    if let Some(token) = token {
        keep_token(&homes, role, token)?;
    }
    database(&mut notes)?;
    file_space()?;
    for note in notes {
        say(format_args!("note: {note}"));
    }
    if is_new {
        homes.set_owner(Some(0), Some(0))?;
        homes.set_mode(0o755)?;
        mark(&homes)?;
    }
    say("the volumes are ready for this image");
    Ok(())
}

/// What the home volume holds beside this image's homes and what a disk or an earlier try has there.
fn foreign(homes: &Folder, residents: &[Account]) -> Result<Vec<String>> {
    let mut found = Vec::new();
    for name in homes.names()? {
        let of = residents.iter().find(|account| account.home.file_name() == Some(&*name));
        let is_home = |entry: Entry| entry.is_folder() && of.is_some_and(|account| [account.uid, 0].contains(&entry.uid()));
        let text = name.to_string_lossy();
        if text != "lost+found" && !text.starts_with(&format!(".{MARKER}.")) && !text.starts_with(&format!("{MARKER}.")) && !homes.look(&name)?.is_some_and(is_home) {
            found.push(text.into_owned());
        }
    }
    Ok(found)
}

/// Everything is the group's to read and write, and what is made in a folder is the group's too. `.git` is closed
/// to others, and `memory/` is another module's ([`memory`]).
fn repository(notes: &mut Vec<String>) -> Result<()> {
    if !Path::new(REPO).is_dir() {
        return Err(Refusal::new("ENOENT", format!("{REPO} is not mounted")));
    }
    let (repo, owners) = (group("repo")?, Owners { runner: Account::of("runner")?.uid, group: group("memory")? });
    let folder = Folder::open(REPO).about(REPO)?;
    let mut of_the_notes = vec![MEMORY.to_owned()];
    of_the_notes.extend(the_notes(&folder, owners).map_err(|refusal| {
        let message = format!("{REPO}/{MEMORY} could not be put right ({refusal}); nothing of the notes was removed");
        Refusal::new(&refusal.code, message)
    })?);
    if folder.names()? == [MEMORY] {
        // Nobody has made anything here yet.
        folder.set_owner(Some(Account::of("work")?.uid), Some(repo))?;
    }
    put_right(&folder, Path::new(REPO), notes, |path, entry| {
        if entry.kind() == Kind::Link {
            return Wanted::default();
        }
        let mut parts = path.iter();
        let in_notes = parts.next().is_some_and(|top| of_the_notes.iter().any(|name| top == name.as_str()));
        // The folders of the sets have the modes that open them to a run or do not.
        if in_notes && (parts.next().is_none() || path.starts_with(MEMORY) && memory::is_place(path)) {
            return Wanted::default();
        }
        let mut mode = entry.mode();
        if entry.is_folder() {
            mode |= 0o2070;
            if path == Path::new(".git") {
                mode &= !0o007;
            }
        } else {
            mode |= if mode & 0o100 == 0 { 0o060 } else { 0o070 };
        }
        Wanted { uid: None, gid: Some(if in_notes { owners.group } else { repo }), mode: Some(mode) }
    });
    let mode = folder.entry()?.mode();
    folder.set_owner(None, Some(repo))?;
    Ok(folder.set_mode(mode | 0o2075)?)
}

/// `memory/` as the runner's folder, with what lies in it sorted. It has to be there before the container is made,
/// which mounts it once more by itself, so that `work` cannot rename it. Answers the other folders of the runner's
/// notes, when there are several.
fn the_notes(repo: &Folder, owners: Owners) -> Result<Vec<String>> {
    let kept = memory::keep(repo, owners)?;
    if let Some(aside) = &kept.aside {
        let was = if aside.contains("not-a-folder") { "no folder" } else { "not the runner's folder" };
        say(format_args!("note: {REPO}/{MEMORY} was {was}; moved it to {REPO}/{aside}"));
    }
    if let Some(restored) = &kept.restored {
        say(format_args!("note: {REPO}/{restored} is the runner's {MEMORY}/; gave it its name back"));
    }
    if !kept.others.is_empty() {
        say(format_args!("note: several folders of the runner's notes ({}); made a new {MEMORY}/ and left them closed", few(&kept.others)));
    }
    let folder = repo.enter(MEMORY)?;
    if folder.entry()?.uid() != owners.runner {
        return Err(Refusal::new("EAGAIN", format!("{MEMORY}/ changed while the notes were being put in order")));
    }
    // Perhaps a run goes on beside this: what is open for it stays open.
    let settled = memory::settle(&folder, owners, memory::Opens::AsBefore)?;
    if settled.moved > 0 {
        say(format_args!("note: moved what lay in {REPO}/{MEMORY} ({}) into {REPO}/{MEMORY}/board, the notes of the board's chat", settled.moved));
    }
    if !settled.stuck.is_empty() {
        say(format_args!("note: could not move {} in {REPO}/{MEMORY}; tile chats do not run until that is done", few(&settled.stuck)));
    }
    Ok(kept.others)
}

/// A home belongs to its user and is closed to everybody else. A missing one is made: a new workspace's, or that of
/// a user whom the image has not had before.
fn home(homes: &Folder, account: &Account) -> Result<()> {
    let (shown, name) = (account.home.display(), account.home.file_name().unwrap_or_default());
    let is_made = homes.look(name)?.is_none();
    let home = homes.enter_or_make(name, 0o700).map_err(|error| match error {
        Errno::LOOP | Errno::NOTDIR => Refusal::new("ELOOP", format!("{shown} is a symbolic link or no folder; look at it, then run this again.")),
        error => Refusal::from(error).about(account.home.display()),
    })?;
    let entry = home.entry()?;
    if (entry.uid(), entry.gid()) != (account.uid, account.gid) {
        home.set_owner(Some(account.uid), Some(account.gid))?;
    }
    if entry.mode() != 0o700 {
        if !is_made {
            say(format_args!("note: {shown} was mode {:o}; closed again (0700)", entry.mode()));
        }
        home.set_mode(0o700)?;
    }
    Ok(())
}

/// The token of the workspace or the connector, where the runner alone reads it. It is in no refusal.
fn read_token(role: Role, file: Option<&Path>) -> Result<String> {
    const MOST: u64 = 4096;
    let (what, form) = match role {
        Role::Workspace => ("workspace token", "bw_ and 43 characters, from Settings, Workspace"),
        Role::Connector => ("connector token", "bc_ and 43 characters, from Settings, Connectors"),
    };
    let mut text = Vec::new();
    let (source, is_not) = match file {
        None => {
            std::io::stdin().lock().take(MOST).read_until(b'\n', &mut text).about("stdin")?;
            (format!("the {what} on stdin"), "one".to_owned())
        }
        Some(file) => {
            let shown = file.display();
            let folder = file.parent().filter(|folder| !folder.as_os_str().is_empty()).unwrap_or(Path::new("."));
            let mut opened = Folder::trusted(folder).and_then(|folder| folder.open_file(file.file_name().unwrap_or_default())).map_err(|error| {
                let code = Refusal::from(error).code;
                let message = format!("the {what} file {shown} cannot be opened ({code}): save the token in it first, readable only by you (docs/running-a-server.md)");
                Refusal::new(&code, message)
            })?;
            if !opened.entry.is_file() {
                return Err(Refusal::new("EINVAL", format!("the {what} file {shown} is not a plain file")));
            }
            text = opened.read(MOST)?.unwrap_or_default();
            (format!("the first line of {shown}"), format!("a {what}"))
        }
    };
    let text = String::from_utf8_lossy(&text);
    let token = text.lines().next().unwrap_or_default().trim();
    let is_one = token.strip_prefix(role.token_start()).is_some_and(|rest| rest.len() == 43 && rest.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-')));
    if is_one { Ok(token.to_owned()) } else { Err(Refusal::new("EINVAL", format!("{source} does not look like {is_not} ({form})"))) }
}

fn keep_token(homes: &Folder, role: Role, token: &str) -> Result<()> {
    let runner = Account::of("runner")?;
    let kept = || {
        let folder = homes.enter(runner.home.file_name().unwrap_or_default())?.enter_or_make(RUNNERS, 0o700)?;
        folder.set_owner(Some(runner.uid), Some(runner.gid))?;
        folder.write(role.token_file(), format!("{token}\n").as_bytes(), Writing { mode: 0o600, synced: true, over_folder: false })?;
        Ok::<_, Refusal>(folder.hold(role.token_file())?.set_owner(Some(runner.uid), Some(runner.gid))?)
    };
    kept().map_err(|refusal| {
        let message = format!("the token could not be saved in {}/{RUNNERS} ({refusal}); look at it, then run this again.", runner.home.display());
        Refusal::new(&refusal.code, message)
    })
}

/// The database's volume is its server's alone. What an administrator put back there as root is given to it.
fn database(notes: &mut Vec<String>) -> Result<()> {
    if !mounted(DATABASE) {
        say(format_args!("note: no database volume is mounted at {DATABASE}; scripts/add-workspace makes the volume"));
        return Ok(());
    }
    let db = Account::of("db")?;
    let folder = Folder::open(DATABASE).about(DATABASE)?;
    folder.set_owner(Some(db.uid), Some(db.gid))?;
    folder.set_mode(0o700)?;
    let given = put_right(&folder, Path::new(DATABASE), notes, |_, _| Wanted { uid: Some(db.uid), gid: Some(db.gid), mode: None });
    if given > 0 {
        say(format_args!("note: gave {given} entries of the database volume back to db"));
    }
    Ok(())
}

/// The file space is root's, so that nobody can close it, and open to the group `files`. What is in it is the
/// workspace's own and is not looked at, but for the runner's folder of kept originals. Whatever else has that
/// one's name is moved aside, and never taken over.
fn file_space() -> Result<()> {
    if !mounted(FILES) {
        say(format_args!("note: no file space is mounted at {FILES}; scripts/add-workspace makes the volume"));
        return Ok(());
    }
    let (runner, files) = (Account::of("runner")?.uid, group("files")?);
    let folder = Folder::open(FILES).about(FILES)?;
    folder.set_owner(Some(0), Some(files))?;
    folder.set_mode(0o2775)?;
    if folder.look(KEPT)?.is_some_and(|entry| !(entry.is_folder() && entry.uid() == runner)) {
        let now: String = tilee_clock::Clock::new().now().to_string().chars().filter(char::is_ascii_digit).collect();
        let (day, time) = (now.get(..8).unwrap_or_default(), now.get(8..14).unwrap_or_default());
        let aside = folder
            .free_name(&format!("{KEPT}.moved-aside-{day}-{time}"))
            .about(format_args!("{FILES}/{KEPT} is not the folder of kept originals and could not be moved aside: in {FILES}"))?;
        folder.rename(KEPT, &folder, &aside)?;
        say(format_args!("note: {FILES}/{KEPT} was not the folder of kept originals; it was moved to {FILES}/{aside}, unchanged"));
    }
    let kept = folder.enter_or_make(KEPT, 0o755)?;
    kept.set_owner(Some(runner), Some(files))?;
    Ok(kept.set_mode(0o2755)?)
}
