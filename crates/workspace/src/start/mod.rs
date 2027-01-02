//! `board-start`, which runs first in a workspace's container, as root with exactly three rights: SETUID and
//! SETGID, to become other users, and NET_ADMIN, for the packet filter.
//!
//! It refuses a container that has more rights or volumes that are not prepared for this image, sets the
//! packet filter, starts one service for each user, and gives everything up: it goes on as `runner`, whose
//! command gets on its standard input what only root could make ([`handed`]). After that no process in the
//! container is root's, and none has a right.
//!
//! With `--connector` it is a connector's: the same image, with a service for each tile that its person said yes
//! to, each of which reaches exactly the addresses of its own places.

mod home_rules;
mod network;
mod services;

use std::ffi::{OsStr, OsString};
use std::fmt::Display;
use std::io;
use std::os::fd::{AsFd as _, OwnedFd};
use std::os::unix::net::{UnixListener, UnixStream};
use std::os::unix::process::CommandExt as _;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};

use nix::unistd::{getegid, geteuid, getuid, setegid};
use rustix::thread::CapabilitySet;
use serde::{Deserialize, Serialize};
use tilee_log::Log;

pub use network::{PROXY_FOR_ACTIONS, PROXY_FOR_PROJECTS};
pub(crate) use services::Keep;
pub use services::{ACTIONS, COMMANDS, PROJECTS};

use crate::database::Supervise;
use crate::folder::{Folder, Kind, mounted};
use crate::ids::{Account, group, status};
use crate::refusal::{About as _, Refusal, Result};
use crate::step::{self, Step};
use crate::volumes::{FILES, HOMES, KEPT, MARKER, Marked, REPO, RUNNERS, marked, residents};
use crate::wire;
pub use home_rules::{HomeRules, HomeTile, HomeUser, Places};

const TINI: &str = "/usr/bin/tini";
/// How a person puts the volumes right.
const RECREATE: &str = "Prepare it with: scripts/add-workspace <handle> --recreate.";
/// The rules of a connector's tiles, in the runner's home, which root cannot enter here.
pub const RULES_FILE: &str = "home-rules.json";
const RUNNER: &str = "/opt/board/bin/tilee-runner";
/// The rights that a container starts with.
const RIGHTS: CapabilitySet = CapabilitySet::SETUID.union(CapabilitySet::SETGID).union(CapabilitySet::NET_ADMIN);

fn say(event: &str, fields: &[(&str, &dyn Display)]) {
    Log::to_stdout().info(&format!("start.{event}"), fields);
}

/// What the container is for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Workspace,
    Connector,
}

impl Role {
    /// The file in the runner's folder that its token is in, and how the token begins.
    pub(crate) fn token_file(self) -> &'static str {
        match self {
            Self::Workspace => "workspace-token",
            Self::Connector => "connector-token",
        }
    }

    pub(crate) fn token_start(self) -> &'static str {
        match self {
            Self::Workspace => "bw_",
            Self::Connector => "bc_",
        }
    }
}

/// How the file space stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum FileSpace {
    Ready,
    /// There is no such volume, as in every connector.
    Missing,
    /// There is one, and the preparing step has not been there.
    NotPrepared,
}

/// What the runner gets from the start.
#[derive(Debug)]
pub struct Handed {
    pub role: Role,
    pub files: FileSpace,
    /// Where the token of the workspace or the connector is.
    pub token: PathBuf,
    /// The socket for `bin/board`, set up as root so that a program sees that it is the right one.
    pub front: UnixListener,
    /// The way to the database's supervisor: what it says of the database, and what the runner asks of it, each a
    /// line of JSON. A connector has none.
    pub database: Option<UnixStream>,
}

#[derive(Serialize, Deserialize)]
struct Letter {
    role: Role,
    files: FileSpace,
    token: PathBuf,
}

/// Takes what the start left on this process's standard input. An error when it was not started so, as on a
/// developer's machine.
pub fn handed() -> Result<Handed> {
    let socket = UnixStream::from(io::stdin().as_fd().try_clone_to_owned()?);
    let (Letter { role, files, token }, given) = wire::receive::<Letter>(&socket)?;
    let mut given = given.into_iter();
    let front = given.next().ok_or_else(|| Refusal::new("EINVAL", "the start handed no socket over"))?;
    let database = given.next().map(UnixStream::from);
    rustix::stdio::dup2_stdin(std::fs::File::open("/dev/null")?)?;
    Ok(Handed { role, files, token, front: front.into(), database })
}

/// The program. `command` is what runs as `runner`, in place of the runner of the image.
pub(crate) fn run(mut command: &[OsString]) -> ExitCode {
    let mut role = Role::Workspace;
    if let Some((first, rest)) = command.split_first()
        && first == "--connector"
    {
        (role, command) = (Role::Connector, rest);
    }
    let Err(refusal) = start(role, command);
    eprintln!("board-start: {refusal}");
    ExitCode::FAILURE
}

/// Returns only when the container cannot start.
fn start(role: Role, command: &[OsString]) -> Result<std::convert::Infallible> {
    let (program, args) = command.split_first().map_or((OsStr::new(RUNNER), command), |(program, args)| (program, args));
    rights()?;
    let runner = Account::of("runner")?;
    let token = runner.home.join(RUNNERS).join(role.token_file());
    if role == Role::Connector {
        check_connector_token(&token)?;
    }
    homes(role)?;
    let files = match role {
        Role::Workspace => {
            network::for_a_workspace()?;
            file_space()?
        }
        Role::Connector => {
            network::for_a_connector(&rules_of_the_home(&runner)?)?;
            FileSpace::Missing
        }
    };
    services::start(role)?;
    let front = services::listen("runner", "board.sock")?;

    // Nobody waits for the database: a slow set-up or a volume that is full holds up nothing.
    let database = if role == Role::Workspace { Some(step::start(&Supervise, "db", &[]).about("the database's supervisor")?.socket) } else { None };

    let (here, theirs) = UnixStream::pair()?;
    let handed: Vec<_> = [front.as_fd()].into_iter().chain(database.as_ref().map(|socket| socket.as_fd())).collect();
    wire::send(&here, &Letter { role, files, token }, &handed)?;
    drop(here);
    runner.enter(None)?;
    std::env::set_current_dir(REPO).about(REPO)?;
    say("runner", &[("uid", &runner.uid)]);
    let mut tini = Command::new(TINI);
    tini.arg("--").arg(program).args(args).stdin(OwnedFd::from(theirs)).env("HOME", &runner.home).env("USER", "runner").env("LOGNAME", "runner");
    Err(tini.exec()).about(TINI)
}

/// The container has the three rights and no other, no way to more, and no token where everybody sees it.
fn rights() -> Result<()> {
    let no = |problem: String| Err(Refusal::new("EPERM", problem));
    if !getuid().is_root() || !geteuid().is_root() {
        return no("the container must start as root (it gives that up at once); do not pass --user. Start it with scripts/add-workspace.".to_owned());
    }
    if status("NoNewPrivs")? != 1 {
        return no("the container needs --security-opt no-new-privileges:true. Start it with scripts/add-workspace.".to_owned());
    }
    let names = |rights: CapabilitySet| rights.iter_names().map(|(name, _)| name).collect::<Vec<_>>().join(", ");
    let rights = |line: &str| status(line).map(CapabilitySet::from_bits_retain);
    let (may_have, has) = (rights("CapBnd")?, rights("CapEff")?);
    if !RIGHTS.contains(may_have) {
        return no(format!(
            "the container may only have SETUID, SETGID and NET_ADMIN, but also has {}. Start it with --cap-drop ALL --cap-add SETUID --cap-add SETGID \
             --cap-add NET_ADMIN (scripts/add-workspace does).",
            names(may_have.difference(RIGHTS))
        ));
    }
    if !has.contains(RIGHTS) {
        return no(format!("the container lacks {}; add it with --cap-add (scripts/add-workspace does).", names(RIGHTS.difference(has))));
    }
    if std::env::var_os("BOARD_TOKEN").is_some() {
        return no("the workspace token is in the container's environment, where every docker exec would see it. \
             scripts/add-workspace puts it into a file that only the runner reads."
            .to_owned());
    }
    Ok(())
}

/// The volume of the homes is prepared for this image, and each home belongs to its user.
fn homes(role: Role) -> Result<()> {
    let no = |problem: String| Err(Refusal::new("EPERM", problem));
    let homes = Folder::open(HOMES).about(HOMES)?;
    match marked(&homes)? {
        Marked::Prepared => {}
        Marked::Not => return no(format!("the home volume is not prepared for this image ({HOMES}/{MARKER} is missing). {RECREATE}")),
        Marked::Otherwise(found) => {
            return no(format!(
                "the home volume is not prepared for this image: {HOMES}/{MARKER} says {found}, not layout \"users\" and phase \"done\". \
                 Look at it before anything else is changed."
            ));
        }
    }
    let mut names = vec![MARKER.into(), "lost+found".into()];
    for account in residents()? {
        let (shown, name) = (account.home.display(), account.home.file_name().unwrap_or_default());
        let Some(entry) = homes.look(name)? else { return no(format!("the home folder {shown} is missing. {RECREATE}")) };
        if !entry.is_folder() || entry.uid() != account.uid {
            return no(format!("{shown} must be a folder of {}. {RECREATE}", account.name));
        }
        if entry.mode() & 0o077 != 0 {
            // A user who opened its own home does not keep the workspace from starting; the next preparing
            // closes it.
            let mode = format!("0o{:o}", entry.mode());
            say("home-open", &[("home", &shown), ("mode", &mode), ("fix", &"scripts/add-workspace <handle> closes it")]);
        }
        names.push(name.to_owned());
    }
    for name in homes.names()?.into_iter().filter(|name| !names.contains(name)) {
        if homes.look(&name)?.is_some_and(|entry| entry.kind() != Kind::Link && entry.mode() & 0o077 != 0) {
            return no(format!("{HOMES}/{} is no home of this image and is open to others: close it (chmod go-rwx) or take it off the home volume.", name.display()));
        }
    }
    let repo = group("repo")?;
    let workspace = Folder::trusted(REPO).and_then(|folder| folder.entry()).about(REPO)?;
    if workspace.gid() != repo || workspace.mode() & 0o2070 != 0o2070 {
        // A connector's is in the image itself.
        let how = if role == Role::Workspace { RECREATE } else { "This image is not built right." };
        return no(format!("{REPO} must belong to the group repo, writable by it, with new files inheriting it. {how}"));
    }
    Ok(())
}

/// What is not right with the file space is said, and the workspace starts anyway: the runner then says that
/// there is none.
fn file_space() -> Result<FileSpace> {
    const HOW: &str = "scripts/add-workspace <handle> --recreate";
    if !mounted(FILES) {
        say("files-missing", &[("path", &FILES), ("fix", &format!("{HOW} adds the volume"))]);
        return Ok(FileSpace::Missing);
    }
    let folder = Folder::open(FILES).about(FILES)?;
    let entry = folder.entry()?;
    if entry.uid() != 0 || entry.gid() != group("files")? {
        say("files-not-prepared", &[("path", &FILES), ("fix", &format!("{HOW} prepares it"))]);
        return Ok(FileSpace::NotPrepared);
    }
    share(&folder, 0o2775)?;
    let kept = format!("{FILES}/{KEPT}");
    if !mounted(&kept) {
        say("files-kept-missing", &[("path", &kept), ("fix", &format!("{HOW} mounts it; until then nothing is kept"))]);
    }
    Ok(FileSpace::Ready)
}

/// Gives a folder of root's the mode by which it is shared with its group. The mark that hands the group on to
/// what is made in it (0o2000) sets only somebody of that group, or root with a right that it does not have here.
fn share(folder: &Folder, mode: u32) -> Result<()> {
    let entry = folder.entry()?;
    if entry.mode() == mode {
        return Ok(());
    }
    let own = getegid();
    setegid(entry.gid().into())?;
    let set = folder.set_mode(mode);
    setegid(own)?;
    Ok(set?)
}

fn check_connector_token(token: &Path) -> Result<()> {
    let shown = token.display();
    let no = |problem: String| Err(Refusal::new("ENOENT", problem));
    match (AsRunner::LookAtToken { token: token.to_owned() }).ask()? {
        Seen::Text(_) => Ok(()),
        Seen::Nothing => no(format!(
            "the connector's token is not in {shown}. Save it in the file connector-token beside compose.connector.yaml (docs/running-a-server.md, \"A connector at home\"); \
             connector-prep puts it there."
        )),
        Seen::Refused(refusal) => no(format!(
            "the connector's token file {shown} is there, but the runner cannot read it ({refusal}). Run `docker compose -f compose.connector.yaml up -d` again: \
             connector-prep gives it back to the runner."
        )),
    }
}

/// The rules of the tiles at home. A file that is not right is moved aside, and no tile reaches anything until the
/// runner has written it again from what the hub says.
fn rules_of_the_home(runner: &Account) -> Result<HomeRules> {
    let file = runner.home.join(RUNNERS).join(RULES_FILE);
    let problem = match (AsRunner::ReadRules { file: file.clone() }).ask()? {
        Seen::Nothing => return Ok(HomeRules::default()),
        Seen::Text(text) => match HomeRules::read(text.as_bytes()) {
            Ok(rules) => return Ok(rules),
            Err(problem) => problem,
        },
        Seen::Refused(problem) => problem,
    };
    let shown = file.display();
    if let Seen::Refused(moved) = (AsRunner::MoveAside { file: file.clone() }).ask()? {
        return Err(Refusal::new("EPERM", format!("the rules file {shown} is not right ({problem}) and cannot be moved aside ({moved}).")));
    }
    let effect = "no tile reaches anything until the runner writes the rules again";
    say("rules-refused", &[("file", &shown), ("reason", &problem), ("moved", &format!("{shown}.refused")), ("effect", &effect)]);
    Ok(HomeRules::default())
}

/// Something in the runner's home, which is closed even to root here: the runner's user looks.
#[derive(Serialize, Deserialize)]
pub(crate) enum AsRunner {
    LookAtToken { token: PathBuf },
    ReadRules { file: PathBuf },
    MoveAside { file: PathBuf },
}

/// What the runner's user saw.
#[derive(Serialize, Deserialize)]
enum Seen {
    Nothing,
    Text(String),
    Refused(Refusal),
}

impl AsRunner {
    fn ask(self) -> Result<Seen> {
        let mut asked = step::start(&self, "runner", &[])?;
        let seen = wire::receive(&asked.socket).map(|(seen, _)| seen);
        let _ = asked.child.wait();
        seen.about("the check as the runner ended without an answer")
    }

    fn look(&self) -> Result<Option<String>> {
        const MOST: u64 = 64 * 1024;
        let (Self::LookAtToken { token: file } | Self::ReadRules { file } | Self::MoveAside { file }) = self;
        let (Some(folder), Some(name)) = (file.parent(), file.file_name()) else { return Ok(None) };
        let folder = match Folder::open(folder) {
            Err(rustix::io::Errno::NOENT) => return Ok(None),
            folder => folder?,
        };
        if matches!(self, Self::MoveAside { .. }) {
            let mut aside = name.to_owned();
            aside.push(".refused");
            folder.rename(name, &folder, aside)?;
            return Ok(None);
        }
        if folder.look(name)?.is_none() {
            return Ok(None);
        }
        let mut open = folder.open_file(name)?;
        if !open.entry.is_file() {
            return Err(Refusal::new("EINVAL", "not a plain file"));
        }
        if matches!(self, Self::LookAtToken { .. }) {
            // That it can be opened is all that anybody hears of it.
            return Ok(Some(String::new()));
        }
        if open.entry.uid() != geteuid().as_raw() || open.entry.mode() & 0o022 != 0 {
            return Err(Refusal::new("EPERM", "it is not a file of the runner's that only the runner may write"));
        }
        let text = open.read(MOST)?.ok_or_else(|| Refusal::new("EFBIG", format!("it is larger than {} KB", MOST / 1024)))?;
        String::from_utf8(text).map(Some).map_err(|_| Refusal::new("EINVAL", "it is not text"))
    }
}

impl Step for AsRunner {
    const NAME: &'static str = "look-as-runner";

    fn run(self, _files: Vec<OwnedFd>, starter: UnixStream) -> ExitCode {
        let seen = match Account::of("runner").and_then(|runner| runner.enter(None)).and_then(|_| self.look()) {
            Ok(Some(text)) => Seen::Text(text),
            Ok(None) => Seen::Nothing,
            Err(refusal) => Seen::Refused(refusal),
        };
        let _ = wire::send(&starter, &seen, &[]);
        ExitCode::SUCCESS
    }
}
