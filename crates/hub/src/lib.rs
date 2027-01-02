//! Tilee's hub: its areas put together, with one way to start it, one to stop it, and one to give it an operator's commands.
//!
//! `src/main.rs` is the program. The program for the tests (`crates/trial`) starts hubs with the same function.

mod archive;
mod areas;
mod for_apps;
pub mod image;
mod itself;
mod monitoring;
mod page;
mod process;
mod scripts;

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use std::{fs, io};

use tilee_boards::Boards;
use tilee_kit::settings::{Env, HubKind, Wrong};
use tilee_kit::{Answer, Clock, Console, Kit, Log, Tuning};
use tilee_net::Net;
use tilee_web::{Door, Ports, Serving};
use tilee_workspaces::Printed;
use tokio::time::sleep;

use areas::Areas;
use monitoring::Monitoring;
use page::Page;

/// How often it is looked whether those who are connected still may be: another process, such as an operator's command, can
/// end a session or a token too.
const LOOK_WHO_MAY: Duration = Duration::from_secs(2);
/// How long who is connected may take to hear the last of it once the hub stops.
const LAST_WORDS: Duration = Duration::from_millis(500);

/// What a hub is made of besides its settings. A trial has others than a real one.
pub struct Parts {
    pub tuning: Tuning,
    pub clock: Clock,
    pub log: Log,
    /// The way out to other machines.
    pub net: tilee_net::Parts,
}

/// Why a hub does not start.
#[derive(Debug, thiserror::Error)]
pub enum NotStarted {
    #[error(transparent)]
    Settings(#[from] Wrong),
    /// A port that cannot be taken.
    #[error(transparent)]
    Port(#[from] io::Error),
}

/// What the page may ask of a hub, as its `shell/src/server/api.ts`.
pub fn api(env: &Env, parts: Parts) -> Result<String, NotStarted> {
    let kit = Kit::open(env, parts.tuning, parts.clock, parts.log)?;
    let (net, page) = (way_out(env, parts.net)?, Page::read(env, &kit.settings)?);
    let Areas { routes, .. } = kit.makes(|| Areas::make(&kit, env, &net, &page))?;
    Ok(routes.as_typescript())
}

/// A hub at work.
pub struct Hub {
    kit: Arc<Kit>,
    boards: Boards,
    serving: Serving,
    /// What the operator set for its ports.
    ports: Vec<(&'static str, String)>,
}

impl Hub {
    pub async fn start(env: &Env, parts: Parts) -> Result<Self, NotStarted> {
        let kit = Kit::open(env, parts.tuning, parts.clock, parts.log)?;
        let net = way_out(env, parts.net)?;
        let ports = Ports::read(env, &kit.settings)?;
        let monitoring = Monitoring::read(env, ports.numbers())?;
        let page = Page::read(env, &kit.settings)?;
        let Areas { routes, tiles, is_site, boards, sharing, workspaces } = kit.makes(|| Areas::make(&kit, env, &net, &page))?;
        let of_ports = ports.settings();
        let (listening, for_monitoring) = (ports.listen().await?, monitoring.listen().await?);
        let serving = listening.serve(&kit, page.around(routes, &boards, &sharing, &kit), tiles, is_site);
        monitoring.begin(&kit, &serving, for_monitoring);
        let (env, clock) = (env.clone(), kit.clock.clone());
        // The scripts on a machine without a hub give their commands on the line that its provisioner has to this one.
        let commands = move |words: Vec<String>| {
            let (env, clock, net, printer) = (env.clone(), clock.clone(), net.clone(), Arc::new(Printer::default()));
            async move {
                let code = command(&env, &words, clock, &net, Arc::<Printer>::clone(&printer)).await;
                Printed { code, ..std::mem::take(&mut *printer.printed()) }
            }
        };
        if let Some((socket, provisioners)) = workspaces.listen(commands).await? {
            serving.also(Door::Socket(socket), provisioners);
        }
        look_who_may(&kit);
        Ok(Self { kit, boards, serving, ports: of_ports })
    }

    /// What all of its areas have.
    #[must_use]
    pub fn kit(&self) -> &Arc<Kit> {
        &self.kit
    }

    /// The boards of its accounts, for a trial, which makes accounts without the pages that people make them on.
    #[must_use]
    pub fn boards(&self) -> &Boards {
        &self.boards
    }

    /// What it is and where it is found, for whoever started it.
    pub async fn about(&self) -> Answer<String> {
        let settings = &self.kit.settings;
        let mode = if settings.is_local() { "local" } else { "server" };
        let mut about = vec![("Board", settings.origin.to_string()), ("Widgets", settings.tiles.to_string())];
        if let HubKind::Local { workspace } = &settings.kind {
            let missing = if workspace.is_dir() { "" } else { "  (missing: run \"pnpm dev:init\")" };
            about.push(("Workspace", format!("{}{missing}", workspace.display())));
        }
        about.push(("Data", settings.data_dir.display().to_string()));
        if !settings.is_local() {
            let count = self.kit.look_at_all(|everyone| Ok(everyone.count()?.accounts)).await?;
            about.push(("Accounts", if count == 0 { "none yet: \"tilee-hub admin invite\" makes an invitation".to_owned() } else { count.to_string() }));
        }
        about.extend(self.ports.iter().cloned());
        let lines: String = about.into_iter().map(|(what, value)| format!("\n  {what:<10} {value}")).collect();
        Ok(format!("{} hub, {mode} mode{lines}", settings.name))
    }

    /// Lets who is connected hear the last of it, ends all that goes on, and closes what is stored.
    pub async fn stop(&self) {
        self.kit.live.end_all(LAST_WORDS).await;
        self.serving.stop().await;
        self.kit.close().await;
    }
}

fn look_who_may(kit: &Arc<Kit>) {
    let looks = Arc::clone(kit);
    kit.work.stay(async move {
        loop {
            sleep(looks.tuning.wait("token-check", LOOK_WHO_MAY)).await;
            looks.end_those_who_may_not(None).await;
        }
    });
}

/// Keeps what a command prints for whoever gave it from another machine.
#[derive(Default)]
struct Printer(Mutex<Printed>);

impl Printer {
    fn printed(&self) -> MutexGuard<'_, Printed> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Console for Printer {
    fn out(&self, line: String) {
        self.printed().out.push(line);
    }

    fn say(&self, line: String) {
        self.printed().err.push(line);
    }

    /// There is nothing to read there.
    fn read(&self, _: u64) -> io::Result<Vec<u8>> {
        Ok(Vec::new())
    }
}

/// The way out to other machines. Whoever has a mail relay or a sign-in service with a certificate of their own authority names
/// the authority's in `EXTRA_CA_FILE`.
fn way_out(env: &Env, mut parts: tilee_net::Parts) -> Result<Net, Wrong> {
    if let Some(file) = env.get("EXTRA_CA_FILE") {
        parts.authorities.push(fs::read(file).map_err(|error| Wrong(format!("EXTRA_CA_FILE cannot be read: {file} ({error})")))?);
    }
    Net::new(parts).map_err(|error| Wrong(format!("EXTRA_CA_FILE: {error}")))
}

/// Has an operator's command done, whether a hub runs beside it or not, and gives the exit code. `words` are the command
/// and what it was given, `net` its way out to other machines.
pub async fn admin(env: &Env, words: &[String], clock: Clock, net: tilee_net::Parts, console: Arc<dyn Console>) -> u8 {
    match way_out(env, net) {
        Ok(net) => command(env, words, clock, &net, console).await,
        Err(wrong) => {
            console.say(format!("Configuration error: {wrong}"));
            1
        }
    }
}

async fn command(env: &Env, words: &[String], clock: Clock, net: &Net, console: Arc<dyn Console>) -> u8 {
    let says = Arc::clone(&console);
    let log = Log::new(Box::new(move |line| says.say(line)));
    areas::commands(env, net).run(words, env, console, || Kit::open(env, Tuning::default(), clock, log)).await
}
