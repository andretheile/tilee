//! A workspace's runner: its parts, put together, for as long as the workspace runs.

use std::error::Error;
use std::io;
use std::os::unix::net::UnixListener;
use std::path::PathBuf;
use std::pin::pin;
use std::sync::Arc;
use std::time::Duration;

use tilee_log::Log;
use tilee_rules::abilities::{Abilities, Ability};
use tilee_workspace::memory::Memory;
use tilee_workspace::start::FileSpace;
use tokio::sync::mpsc::unbounded_channel;
use tokio::task::JoinSet;

use crate::agents::{Agents, PROGRAMS, Programs, Starts, packages};
use crate::allowance::Allowance;
use crate::board::{self, Awaited, Board};
use crate::callers::Callers;
use crate::check::{self, Checks};
use crate::database::{Database, Tables};
use crate::hub::{Came, Hub};
use crate::kept::Kept;
use crate::mail::{self, Mail};
use crate::notes::NotesPage;
use crate::person::Person;
use crate::projects::{self, Projects};
use crate::repo::{Held, Repository};
use crate::reports::{Kind, Reporter, Reports};
use crate::runs::{self, Runs};
use crate::scripts::{Actions, Internet, Jobs, Launcher, ReaderParts, Readers, Scripts, Starter, Writable};
use crate::secrets::Secrets;
use crate::see::{self, Sees};
use crate::settings::Settings;
use crate::sleep;
use crate::socket::{self, Door, Socket};
use crate::tidy::{self, Tidy};
use crate::triggers::{Kinds, Triggers};
use crate::uploads::Uploads;
use crate::users::{Seat, Slot, User, Users};

const LINE: &str = "/api/workspace/triggers";
const SECRETS: &str = ".board/secrets.json";
const MAIL: &str = ".board/mail.json";
const SOCKET: &str = ".board/board.sock";
/// What the runner writes down of its own work.
const WORK: &str = ".board-runner";

/// What of it is still to be done when it is told to stop may take so long: the container is killed soon after.
const ENDING: Duration = Duration::from_secs(5);

/// What the start of the container prepared.
pub struct Place {
    /// Where `bin/board` finds the runner. Without one, as on a developer's machine, the runner makes its own.
    pub front: Option<UnixListener>,
    pub files: FileSpace,
}

/// Prepares the workspace, and then does what the hub asks for until `stop`. It ends by itself only when it cannot go on.
pub async fn run(
    settings: &Settings,
    hub: Hub,
    users: Users,
    database: Database,
    Place { front, files }: Place,
    log: &Log,
    stop: impl Future<Output = ()>,
) -> Result<(), Box<dyn Error>> {
    let mut stop = pin!(stop);
    let repository = Arc::new(Repository::new(users.clone(), settings.repository.clone(), &settings.home, log.clone()));
    let prepared = async {
        let held = Held::on(&hub, log).await;
        let taken = repository.prepare(&settings.template, &settings.hub, held.as_ref()).await;
        taken.map(|taken| (held, taken))
    };
    let (held, taken) = tokio::select! {
        prepared = prepared => prepared?,
        () = &mut stop => return Ok(()),
    };

    let apart = users.are_apart();
    let reports = Reports::new(log.clone());
    let allowance = Allowance::new(settings.allowance.as_deref(), files, database.clone(), reports.clone(), log.clone());
    let tables = Tables::new(database.clone(), allowance.clone(), reports.clone(), log.clone());
    let (tell, news) = unbounded_channel();
    let secrets = Secrets::open(settings.home.join(SECRETS), tell, reports.clone(), log.clone())?;
    let (front, path) = listen(front, settings)?;
    let mut env = settings.passed_on.clone();
    env.insert("BOARD_SOCKET".to_owned(), path.display().to_string());
    let programs = Programs::open(PROGRAMS.into(), &settings.home, packages(), settings.programs.net_over_tls()?, log.clone())?;
    let agents =
        Agents::open(Starts { users: users.clone(), env: env.clone() }, settings.home.clone(), Arc::clone(&repository), programs, hub.clone(), reports.clone(), log.clone())?;
    let (callers, person) = (Callers::default(), Person::default());
    if settings.projects.are_any() {
        log.warn("projects.test-settings", &[("note", &"settings for tests with a stand-in git host")]);
    }
    if settings.mail.are_any() {
        log.warn("mail.test-settings", &[("note", &"settings for tests with a stand-in mail server")]);
    }
    if settings.programs.are_any() {
        log.warn("programs.test-settings", &[("note", &"settings for tests with a stand-in for where programs come from")]);
    }
    if settings.internet.are_any() {
        log.warn("internet.test-settings", &[("note", &"settings for tests with a stand-in for the internet")]);
    }
    let work = settings.home.join(WORK);
    let parts = projects::Parts {
        repository: Arc::clone(&repository),
        users: users.clone(),
        secrets: secrets.clone(),
        database: database.clone(),
        allowance: allowance.clone(),
        person: person.clone(),
        reports: reports.clone(),
        hub: hub.clone(),
        env: env.clone(),
        stand_ins: settings.projects.clone(),
        log: log.clone(),
    };
    let projects = Projects::open(parts, &work)?;
    let writers = [User::Script, User::Job].into_iter().chain(Slot::all().map(User::Project)).chain(Seat::all().map(User::Action));
    let writable = Writable::open(&users, &settings.home.join(".board"), writers)?;
    let starter = Arc::new(Starter {
        repository: Arc::clone(&repository),
        database: database.clone(),
        allowance: allowance.clone(),
        projects: projects.clone(),
        internet: Internet::of(settings.internet.net()?, env.keys()),
        launcher: Launcher { users: users.clone(), callers: callers.clone(), secrets: secrets.clone(), person: person.clone(), env: env.clone(), writable },
    });
    let jobs = Jobs::open(Arc::clone(&starter), work.join("jobs.json"), hub.clone(), log.clone())?;
    let actions = Actions::open(Arc::clone(&starter), settings.projects.clone(), hub.clone(), log.clone())?;
    let scripts = Scripts::new(starter, hub.clone(), reports.clone(), log.clone());
    let parts = board::Parts {
        repository: Arc::clone(&repository),
        secrets: secrets.clone(),
        scripts: scripts.clone(),
        projects: projects.clone(),
        reports: reports.clone(),
        hub: hub.clone(),
        log: log.clone(),
    };
    let board = Board::new(parts, Awaited::new(held, taken));
    let kept = Kept::new(files, users.clone(), allowance.clone(), hub.clone(), log.clone());
    let uploads = Uploads { space: files, allowance: allowance.clone(), hub: hub.clone(), users: users.clone(), log: log.clone() };
    let parts =
        mail::Parts { users: users.clone(), secrets: secrets.clone(), uploads: uploads.clone(), stand_ins: settings.mail.clone(), reports: reports.clone(), log: log.clone() };
    let mail = Mail::open(parts, settings.home.join(MAIL))?;
    let readers = Readers::new(ReaderParts {
        repository: Arc::clone(&repository),
        users: users.clone(),
        uploads: uploads.clone(),
        person: person.clone(),
        hub: hub.clone(),
        log: log.clone(),
    });
    let sees = Sees::new(see::Parts {
        repository: Arc::clone(&repository),
        secrets: secrets.clone(),
        users: users.clone(),
        person: person.clone(),
        reports: reports.clone(),
        hub: hub.clone(),
        log: log.clone(),
    });
    let socket = Socket::new(socket::Parts {
        door: Door::new(callers.clone(), scripts.refreshes().clone(), hub.clone(), log),
        board: board.clone(),
        database: database.clone(),
        allowance: allowance.clone(),
        projects: projects.clone(),
        kept: kept.clone(),
        mail: mail.clone(),
        readers: readers.clone(),
        sees,
        users: users.clone(),
    });
    let memory = Memory::of(settings.repository.clone());
    let parts = runs::Parts {
        agents: agents.clone(),
        repository: Arc::clone(&repository),
        board: board.clone(),
        uploads,
        callers,
        secrets: secrets.clone(),
        projects: projects.clone(),
        person: person.clone(),
        env,
    };
    let runs = Runs::open(parts, memory.clone(), &settings.home, log.clone())?;
    runs.close_notes().await;
    let parts = tidy::Parts { agents: agents.clone(), runs: runs.clone(), repository: Arc::clone(&repository), users: users.clone(), hub: hub.clone(), log: log.clone() };
    let tidy = Tidy::open(parts, &work)?;
    let checks = Checks::new(check::Parts { agents: agents.clone(), runs: runs.clone(), repository, users, hub: hub.clone(), log: log.clone() });
    let notes = NotesPage::new(memory, runs.clone(), person, hub.clone(), log.clone());

    let mut reporter = Reporter::new(reports.clone(), hub.clone());
    board.report(&mut reporter);
    reporter.add(Kind::Agents, agents.report());
    reporter.add(Kind::Secrets, secrets.report("/api/workspace/secrets", apart));
    reporter.add(Kind::Mailbox, mail.report());
    reporter.add(Kind::Projects, projects.report());
    reporter.add(Kind::Scripts, scripts.report());
    reporter.add(Kind::Usage, allowance.report());
    reporter.add(Kind::AssistantTables, tables.report());

    let mut kinds = Kinds::default();
    secrets.answer(&mut kinds);
    mail.answer(&mut kinds);
    readers.answer(&mut kinds);
    reporter.answer(&mut kinds);
    board.answer(&mut kinds);
    scripts.answer(&mut kinds);
    jobs.answer(&mut kinds);
    actions.answer(&mut kinds);
    projects.answer(&mut kinds);
    agents.answer(&mut kinds);
    runs.answer(&mut kinds);
    notes.answer(&mut kinds);
    checks.answer(&mut kinds);
    database.answer(&mut kinds);
    tables.answer(&mut kinds);
    kept.answer(&mut kinds);
    let parts = sleep::Parts {
        board: board.clone(),
        scripts: scripts.clone(),
        jobs: jobs.clone(),
        agents: agents.clone(),
        checks: checks.clone(),
        runs: runs.clone(),
        projects: projects.clone(),
        reports: reports.clone(),
    };
    sleep::answer(&mut kinds, parts, log.clone());

    // Nothing goes up before the hub has the workspace on its line.
    let watch = board.clone().watch().await;
    let all = reporter.kinds();
    let mut triggers = Triggers::new(kinds, LINE, hub.clone(), log.clone());
    // A file is read for a tile, and an action done, only where that has a user of its own.
    let abilities: Abilities = if apart { Ability::ALL.into_iter().collect() } else { [Ability::Scripts, Ability::Receive].into_iter().collect() };
    let mut line = hub.line(LINE, &abilities, log.clone());
    log.info("runner.start", &[("dir", &settings.repository.display()), ("hub", &settings.hub)]);
    // What it sends of a board is much to put together, and nothing else is to wait for it.
    let mut beside = JoinSet::new();
    beside.spawn(reporter.send());
    beside.spawn(watch);
    beside.spawn(board.clone().keep_edits());
    beside.spawn(scripts.clone().keep(news));
    beside.spawn(agents.clone().keep());
    beside.spawn(database.keep());
    beside.spawn(allowance.keep());
    beside.spawn(tables.keep());
    beside.spawn(projects.clone().keep());
    beside.spawn(kept.keep_order());
    beside.spawn(jobs.clone().keep());
    beside.spawn(actions.keep());
    beside.spawn(tidy.keep());
    log.info("socket.listening", &[("path", &path.display())]);
    beside.spawn(socket::serve(socket, front));
    loop {
        tokio::select! {
            came = line.next() => match came {
                Came::Connected => {
                    reports.anew(all.iter().copied());
                    agents.connected();
                    projects.connected();
                }
                Came::Asked(trigger) => triggers.take(trigger),
            },
            Some(Err(failed)) = beside.join_next() => return Err(failed.into()),
            () = &mut stop => break,
        }
    }
    // Whatever changes the repository now is through then, and nothing changes it any more. The same goes for the script
    // that runs, for a job, and for a sign-in or a sign-out. What a run leaves is still put in order.
    let _last = tokio::time::timeout(ENDING, async {
        runs.stop().await;
        tokio::join!(board.turn(), scripts.stop(), jobs.stop(), agents.stop(), checks.stop())
    })
    .await;
    Ok(())
}

/// The socket of `bin/board`, and where it is.
fn listen(front: Option<UnixListener>, settings: &Settings) -> io::Result<(tokio::net::UnixListener, PathBuf)> {
    let own = || {
        let path = settings.home.join(SOCKET);
        std::fs::create_dir_all(path.parent().unwrap_or(&path))?;
        let _ = std::fs::remove_file(&path);
        UnixListener::bind(&path)
    };
    socket::ready(front.map_or_else(own, Ok)?)
}
