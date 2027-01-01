//! Which services there are, who may ask each of them, and which ids they have.

use std::collections::BTreeSet;
use std::os::fd::{AsFd as _, OwnedFd};
use std::os::unix::fs::PermissionsExt as _;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::Path;
use std::process::ExitCode;
use std::time::Duration;

use rustix::fs::Mode;
use serde::{Deserialize, Serialize};
use tilee_rules::projects::MAX;

use super::{HomeUser, Role, say, share};
use crate::agents::CLIS;
use crate::exec::{DIR, Rules, Serve};
use crate::folder::Folder;
use crate::ids::{Account, group};
use crate::refusal::{About as _, Refusal, Result};
use crate::step::{self, Step};
use crate::volumes::REPO;
use crate::wire::borrowed;

/// One user for each project, and one for the commands of each that the runner runs for an agent.
pub const PROJECTS: [&str; MAX] = ["project1", "project2", "project3", "project4"];
pub const COMMANDS: [&str; MAX] = ["projcmd1", "projcmd2", "projcmd3", "projcmd4"];
/// As whom the script of a tile does an action, one at a time each.
pub const ACTIONS: [&str; 2] = ["action1", "action2"];
/// As whom a tile's own reader of a file runs.
const READER: &str = "intake";
/// As whom the browser runs in which a builder sees a tile.
const BROWSER: &str = "browser";
/// The users that send nothing at all.
pub const FENCED: [&str; 6] = [COMMANDS[0], COMMANDS[1], COMMANDS[2], COMMANDS[3], READER, BROWSER];
/// The user of the mail helper.
pub const MAIL: &str = "imap";

/// Where the image has the programs that a service starts for the runner and no others.
const PROGRAMS: &str = "/opt/board/runner/exec";

/// A service's user, its rules, and:
struct Service {
    user: &'static str,
    rules: Rules,
    /// the id that keeps the service from its own user's signals ([`crate::ids::Ids`]). No user of the image has
    /// one of these. A CLI's service has none: its user runs the CLI alone, and what an agent writes runs as
    /// somebody else.
    keeper: Option<u32>,
    /// whether it is started again when it goes, which is then a fault of one project's. A workspace without one
    /// of the others is over.
    starts_again: bool,
}

/// The services of a workspace.
fn of_a_workspace() -> Result<Vec<Service>> {
    let runner = Account::of("runner")?.uid;
    let clis = CLIS.iter().map(|cli| Ok(Account::of(cli.user)?.uid)).collect::<Result<BTreeSet<_>>>()?;
    let any = Rules { runner, starts: None, agents: BTreeSet::new(), ends_when_idle: true, fresh: false };
    let only = |programs: &[&str]| Rules { starts: Some(programs.iter().map(|name| (*name).to_owned()).collect()), ..any.clone() };
    let own = |name: &str| format!("{PROGRAMS}/{name}");
    let service = |user, rules, keeper| Service { user, rules, keeper, starts_again: false };
    let again = |user, rules, keeper| Service { user, rules, keeper: Some(keeper), starts_again: true };

    let mut all: Vec<Service> = CLIS.iter().map(|cli| service(cli.user, any.clone(), None)).collect();
    // Each tile's script and job runs with that tile's secrets, and as the same user as the next one's.
    all.push(service("script", Rules { fresh: true, ..any.clone() }, Some(1343)));
    all.push(service("job", Rules { fresh: true, ..any.clone() }, Some(1344)));
    all.extend(ACTIONS.into_iter().zip(1327..).map(|(user, keeper)| again(user, Rules { fresh: true, ..any.clone() }, keeper)));
    // An agent's commands: a builder's as work, an assistant's as quiet. The runner has git and its own helpers
    // run as work, and as quiet the board's command, for what an assistant's run begins with; what either leaves it has
    // removed. It says when a run of either kind begins and ends.
    let commands = |starts: &[&str]| Rules { agents: clis.clone(), ends_when_idle: false, ..only(starts) };
    all.push(service("work", commands(&["/usr/bin/git", &own("board-repo"), &own("board-upload"), &own("board-tidy")]), Some(1341)));
    all.push(service("quiet", commands(&[&format!("{REPO}/bin/board"), &own("board-tidy")]), Some(1342)));
    all.push(service(MAIL, only(&[&own("board-mail")]), None));
    all.extend(PROJECTS.into_iter().zip(1301..).map(|(user, keeper)| again(user, any.clone(), keeper)));
    all.extend(COMMANDS.into_iter().zip(1321..).map(|(user, keeper)| again(user, only(&[&own("board-command")]), keeper)));
    all.push(again(READER, only(&[&own("board-intake")]), 1325));
    all.push(again(BROWSER, only(&[&own("board-see")]), 1326));
    Ok(all)
}

/// Those of a connector: `work` makes the tiles' Python environments, and each tile runs as a user that may have
/// another one the next time.
fn of_a_connector() -> Result<Vec<Service>> {
    let runner = Account::of("runner")?.uid;
    let rules = |fresh| Rules { runner, starts: None, agents: BTreeSet::new(), ends_when_idle: true, fresh };
    let mut all = vec![Service { user: "work", rules: rules(false), keeper: Some(1341), starts_again: false }];
    all.extend(HomeUser::ALL.into_iter().zip(1345..).map(|(user, keeper)| Service { user: user.name(), rules: rules(true), keeper: Some(keeper), starts_again: false }));
    Ok(all)
}

/// Starts every service, each on a socket that is set up here, as root: no user of the image can replace it, and
/// whoever connects sees who set it up. Returns once all of them take requests.
pub fn start(role: Role) -> Result<()> {
    let services = match role {
        Role::Workspace => of_a_workspace()?,
        Role::Connector => of_a_connector()?,
    };
    let mut started = Vec::new();
    for Service { user, rules, keeper, starts_again } in services {
        let listener = listen(user, "exec.sock")?;
        let serve = Serve { user: user.to_owned(), keeper, rules };
        let files = [listener.as_fd()];
        started.push((user, if starts_again { step::start(&Keep(serve), user, &files) } else { step::start(&serve, user, &files) }.about(user)?));
    }
    for (user, service) in started {
        if !is_ready(&service.socket) {
            return Err(Refusal::new("EIO", format!("the exec service of {user} did not start.")));
        }
        say("service", &[("user", &user), ("pid", &service.child.id())]);
    }
    Ok(())
}

fn is_ready(service: &UnixStream) -> bool {
    matches!(rustix::io::retry_on_intr(|| rustix::io::read(service, &mut [0])), Ok(1))
}

/// A listening socket in a user's folder. The folder is root's and of the group of those who may ask that user;
/// a mode that is off is put right, and anything else that is off stops the start.
pub fn listen(user: &str, name: &str) -> Result<UnixListener> {
    let path = Path::new(DIR).join(user);
    let folder = Folder::open(&path).about(path.display())?;
    let entry = folder.entry()?;
    if entry.uid() != 0 || entry.gid() != group(&format!("ask-{user}"))? {
        return Err(Refusal::new("EPERM", format!("{} must be a folder of root and the group ask-{user}; this image is not built right.", path.display())));
    }
    share(&folder, 0o2750)?;
    folder.remove(name)?;
    let socket = path.join(name);
    // Nobody may ask before the socket is its group's.
    let before = rustix::process::umask(Mode::from_raw_mode(0o177));
    let listener = UnixListener::bind(&socket);
    rustix::process::umask(before);
    let listener = listener.about(socket.display())?;
    std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o660))?;
    Ok(listener)
}

/// Holds a service's socket, with the service's ids, and starts the service again whenever it ends: nothing of
/// its user can end it, but the kernel can.
#[derive(Serialize, Deserialize)]
pub(crate) struct Keep(Serve);

impl Step for Keep {
    const NAME: &'static str = "keep";

    fn run(self, files: Vec<OwnedFd>, starter: UnixStream) -> ExitCode {
        let Self(service) = self;
        let user = &service.user;
        let (account, ids) = match Account::of(user).and_then(|account| account.enter(service.keeper).map(|ids| (account, ids))) {
            Ok(entered) => entered,
            Err(refusal) => {
                eprintln!("board-start: the {user} service failed: {refusal}");
                return ExitCode::FAILURE;
            }
        };
        let mut starter = Some(starter);
        loop {
            match step::split(c"tilee-serve", &borrowed(&files), |files, starter| {
                service.serve(account.clone(), ids, files, starter).about(format_args!("the {user} service failed"))
            }) {
                Ok(served) => {
                    if let Some(starter) = starter.take()
                        && is_ready(&served.socket)
                    {
                        let _ = rustix::io::write(&starter, b"1");
                    }
                    let status = served.wait().map_or_else(|error| error.to_string(), |status| status.to_string());
                    say("service-restarted", &[("user", user), ("status", &status)]);
                }
                // The container may have as many processes as it can for a moment.
                Err(error) => say("service-fork-failed", &[("user", user), ("error", &error)]),
            }
            std::thread::sleep(Duration::from_secs(1));
        }
    }
}
