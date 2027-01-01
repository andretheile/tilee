//! How the server is, for the window that looks after it: said at once, and again whenever something has changed, until nobody
//! listens any more.

use std::io::Write as _;
use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;
use semver::Version;
use tilee_setup::{Copies, Event, Model, Person, Reached, Room, Runs, State, Way};
use tokio::select;
use tokio::sync::mpsc;
use tokio::time::{Instant, sleep};

use crate::input::Input;
use crate::machine::memory;
use crate::program::Program;
use crate::server::{Container, Server, version_of};
use crate::set::SETTINGS;
use crate::settings::Settings;
use crate::way;

/// How long until Docker is asked again which containers there are.
const BEAT: Duration = Duration::from_secs(5);
/// Everything else is looked at when one of them changed, and else so seldom: a small computer would feel it for as long as the
/// window is open.
const SLOW: Duration = Duration::from_secs(30);
/// Whether there is a new release.
const RELEASES: Duration = Duration::from_secs(60 * 60);
/// Whether somebody gets in, once somebody did. A new name at Tailscale takes its time, and somebody may be waiting for it, so
/// it is looked at more often until then.
const REACHED: Duration = Duration::from_secs(5 * 60);
const NOT_REACHED: Duration = Duration::from_secs(60);

/// What can take a minute, and is looked at beside the rest.
enum Found {
    Newest(Option<Version>),
    Reached(Reached),
}

/// What is asked for only now and then.
#[derive(Default)]
struct Seen {
    people: Option<Vec<Person>>,
    models: Option<Vec<Model>>,
    ends: String,
    awaits: String,
    disk: Room,
    memory: Room,
}

/// Says how the server is until its input ends. A line there has it look at everything at once.
pub async fn watch(server: &Arc<Server>) -> Result<()> {
    if !server.is_set_up() {
        return says(State::default());
    }
    let mut input = Input::new();
    let (finds, mut found) = mpsc::unbounded_channel();
    let (mut containers, mut seen, mut last) = (None, Seen::default(), None);
    let (mut newest, mut reached, mut picture) = (None, Reached::Untold, (String::new(), String::new()));
    let [mut seen_until, mut newest_until, mut reached_until] = [Instant::now(); 3];
    loop {
        let (now, settings) = (Instant::now(), server.settings());
        let there = server.containers().await.unwrap_or_default();
        let runs = server.runs(&there);
        if now >= seen_until || containers.as_ref() != Some(&there) {
            seen = server.sees(&settings, runs).await;
            seen_until = now + SLOW;
        }
        if now >= newest_until {
            newest_until = now + RELEASES;
            let (server, finds) = (Arc::clone(server), finds.clone());
            tokio::spawn(async move { finds.send(Found::Newest(server.newest_release().await)) });
        }
        if runs != Runs::Yes {
            (reached, reached_until) = (Reached::Untold, now);
        } else if now >= reached_until {
            reached_until = now + if reached == Reached::Yes { REACHED } else { NOT_REACHED };
            let (server, finds) = (Arc::clone(server), finds.clone());
            tokio::spawn(async move { finds.send(Found::Reached(server.is_reached().await)) });
        }
        let url = way::url(&settings);
        if url != picture.0 {
            picture = (url.clone(), Program::new("qrencode", &["-t", "SVG", "-m", "2", "-o", "-", "--", &url]).says().await.unwrap_or_default());
        }
        let state = server.state(&settings, &there, &seen, newest.as_ref(), reached, &picture.1);
        if last.as_ref() != Some(&state) {
            says(state.clone())?;
            last = Some(state);
        }
        containers = Some(there);

        select! {
            line = input.line() => match line {
                Some(_) => seen_until = Instant::now(),
                None => return Ok(()),
            },
            Some(found) = found.recv() => match found {
                Found::Newest(version) => newest = version.or(newest),
                Found::Reached(is) => reached = is,
            },
            () = sleep(BEAT) => {}
        }
    }
}

fn says(state: State) -> Result<()> {
    let mut out = std::io::stdout().lock();
    serde_json::to_writer(&mut out, &Event::State { state: Box::new(state) })?;
    out.write_all(b"\n")?;
    Ok(out.flush()?)
}

impl Server {
    fn state(&self, settings: &Settings, containers: &[Container], seen: &Seen, newest: Option<&Version>, reached: Reached, picture: &str) -> State {
        let machine = settings.get("PROVISION_MACHINE");
        let (version, here) = (version_of(&self.folder), version_of(&self.release));
        let newest = newest.max(here.as_ref()).filter(|newest| Some(*newest) > version.as_ref());
        let is_of_workspace = |one: &&Container| one.whose(&machine).is_some();
        let workspaces = containers.iter().filter(|one| one.is_workspace()).filter_map(|one| Some((one.whose(&machine)?.to_owned(), one.state.clone())));
        let copies = std::fs::read(self.folder.join("copies/state.json")).ok().and_then(|text| serde_json::from_slice(&text).ok());
        let logs = self.own(containers).chain(containers.iter().filter(is_of_workspace)).map(|one| &*one.name);
        State {
            version: version.map(|version| version.to_string()).unwrap_or_default(),
            newest: newest.map(ToString::to_string).unwrap_or_default(),
            url: way::url(settings),
            picture: picture.to_owned(),
            way: way::way(settings),
            runs: self.runs(containers),
            makes: containers.iter().any(|one| one.name == self.provisioner && one.state == "running"),
            reached,
            ends: seen.ends.clone(),
            awaits: seen.awaits.clone(),
            people: seen.people.clone(),
            workspaces: workspaces.collect(),
            models: seen.models.clone(),
            disk: seen.disk,
            memory: seen.memory,
            copies: Some(copies.unwrap_or_else(|| Copies { kept: 7, ..Copies::default() })),
            settings: SETTINGS.iter().map(|name| ((*name).to_owned(), settings.get(name))).filter(|(_, value)| !value.is_empty()).collect(),
            cannot: way::cannot(settings),
            logs: logs.chain(["server.log"]).map(str::to_owned).collect(),
        }
    }

    async fn sees(&self, settings: &Settings, runs: Runs) -> Seen {
        let mut seen = Seen { disk: self.disk(), memory: memory(), ..Seen::default() };
        if runs == Runs::Yes {
            seen.people = self.people().await;
            // None from a hub that cannot say it.
            seen.models = self.admin(&["models"]).says().await.ok().and_then(|said| serde_json::from_str(&said).ok());
            seen.awaits = seen.people.as_ref().and_then(|people| self.awaits(people)).unwrap_or_default();
            if way::way(settings) == Way::Tailscale {
                seen.ends = self.tunnel_ends().await.unwrap_or_default();
            }
        }
        seen
    }

    /// Docker has its data where this volume is.
    fn disk(&self) -> Room {
        let blocks = rustix::fs::statvfs(&self.mounted).ok();
        let gigabytes = |blocks: u64, size: u64| (u128::from(blocks) * u128::from(size)).div_ceil(1_000_000_000).try_into().unwrap_or(u64::MAX);
        blocks.map(|disk| Room { free: gigabytes(disk.f_bavail, disk.f_frsize), size: gigabytes(disk.f_blocks, disk.f_frsize) }).unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn there_is_a_disk() {
        let room = Server { mounted: "/".into(), ..Server::from_env() }.disk();
        assert!(room.size > 0 && room.free <= room.size, "{room:?}");
    }
}
