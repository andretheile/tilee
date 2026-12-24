//! Tilee's hub: its areas put together, with one way to start it, one to stop it, and one to give it an operator's commands.
//!
//! `src/main.rs` is the program. The program for the tests (`crates/trial`) starts hubs with the same function.

mod archive;
mod areas;
mod monitoring;
mod page;
mod process;

use std::io;
use std::sync::Arc;
use std::time::Duration;

use tilee_kit::settings::{Env, HubKind, Wrong};
use tilee_kit::{Answer, Clock, Console, Kit, Log, Tuning};
use tilee_net::Net;
use tilee_web::{Ports, Serving};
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

/// A hub at work.
pub struct Hub {
    kit: Arc<Kit>,
    serving: Serving,
    /// What the operator set for its ports.
    ports: Vec<(&'static str, String)>,
}

impl Hub {
    pub async fn start(env: &Env, parts: Parts) -> Result<Self, NotStarted> {
        let kit = Kit::open(env, parts.tuning, parts.clock, parts.log)?;
        let net = Net::new(parts.net).map_err(|error| Wrong(error.to_string()))?;
        let ports = Ports::read(env, &kit.settings)?;
        let monitoring = Monitoring::read(env)?;
        let page = Page::read(env, &kit.settings)?;
        let Areas { routes, tiles } = Areas::make(&kit, env, &net, &page)?;
        let of_ports = ports.settings();
        let (listening, for_monitoring) = (ports.listen().await?, monitoring.listen().await?);
        let serving = listening.serve(&kit, page.around(routes, &kit), tiles, |_| false);
        monitoring.begin(&kit, &serving, for_monitoring);
        look_who_may(&kit);
        Ok(Self { kit, serving, ports: of_ports })
    }

    /// What all of its areas have.
    #[must_use]
    pub fn kit(&self) -> &Arc<Kit> {
        &self.kit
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

/// Has an operator's command done, whether a hub runs beside it or not, and gives the exit code. `words` are the command
/// and what it was given.
pub async fn admin(env: &Env, words: &[String], clock: Clock, console: Arc<dyn Console>) -> u8 {
    let says = Arc::clone(&console);
    let log = Log::new(Box::new(move |line| says.say(line)));
    let net = Net::new(tilee_net::Parts::default()).expect("the authorities that everybody trusts are there");
    areas::commands(&net).run(words, env, console, || Kit::open(env, Tuning::default(), clock, log)).await
}
