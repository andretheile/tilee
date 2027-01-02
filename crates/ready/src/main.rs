//! The ready server's program (docs/running-a-server.md, "The ready server"): sets a whole Tilee up on a machine that has Docker and
//! nothing else, says at the end whether people get in, and looks after it later. It is the program of the image
//! `ghcr.io/andretheile/tilee-server` (docker/server.Dockerfile), which holds the release's compose files and scripts.
//!
//! - `program.rs`, `log.rs`: the other programs that it starts, and what they said.
//! - `talk.rs`, `input.rs`: what is said to whoever started it, in English and German, and what they answer.
//! - `settings.rs`, `server.rs`, `way.rs`, `machine.rs`: what is there. The server's settings, its containers, how people get to
//!   it, and the computer around it.
//! - `first.rs`: the container that somebody starts, which starts the one that works.
//! - `keeper.rs`: one command, from its words to what is put back when it ends early. What each does is beside it: `setup.rs` and
//!   `tunnel.rs`, `check.rs` and `reach.rs`, `people.rs`, `ai.rs`, `running.rs`, `set.rs`, `backup.rs`, `update.rs`,
//!   `moving.rs`, `remove.rs`, and `watch.rs` for the window.
//!
//! Everything about the server itself is done by the release's scripts, which a person can start as well.

mod ai;
mod backup;
mod check;
mod first;
mod input;
mod keeper;
mod log;
mod machine;
mod moving;
mod people;
mod program;
mod reach;
mod remove;
mod running;
mod server;
mod set;
mod settings;
mod setup;
mod talk;
mod tunnel;
mod update;
mod watch;
mod way;

use std::process::ExitCode;

use tokio::select;
use tokio::signal::unix::{SignalKind, signal};

use crate::first::first;
use crate::keeper::Keeper;
use crate::program::all_ended;
use crate::server::Server;
use crate::talk::{Ended, Language, words};

/// What `help` says.
const HELP: &str = "\
The ready server: sets up a whole Tilee on a machine that has Docker and nothing else, says at the end
whether people get in, and looks after it later.

  docker run --rm -it -v /var/run/docker.sock:/var/run/docker.sock ghcr.io/andretheile/tilee-server [command]

  (none)              a few questions, then Tilee runs; once it does, a menu of what people do most often
  setup               the questions again: another way to reach it, another address
  address             takes this machine's new address, when the router in a home network gave it another one
  check               whether it runs and people get in, and what is wrong if not
  invite [<handle>]   an invitation, as a link and as a picture to scan
  password <handle>   a link to set a new password with
  suspend <handle>    locks this person out, and unsuspend <handle> lets them in again; nothing is deleted
  ai <handle>         gives this person's OpenCode the key of an AI provider
  set <NAME>=<value>  changes a setting, such as APP_NAME=\"Our Tilee\"; without one, it says which there are
  stop                stops it until somebody says start, also over a restart of the machine; restart does both
  update              the newest release, after a backup
  backup [<folder>]   a backup into that folder of this machine; without one, beside the server
  restore [<folder>]  brings a backup back, with everybody's accounts, boards and data; asks which one, and first
  copies [now]        an encrypted copy of a backup in another place every night: asks where, and later what to do
  shell [<command>]   a shell in the server's folder, where every command of docs/running-a-server.md works
  remove              deletes this Tilee from the machine, with everybody's boards and data; asks first
";

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    let given: Vec<String> = std::env::args().skip(1).collect();
    let words: Vec<&str> = given.iter().map(String::as_str).collect();
    if matches!(words.first(), Some(&("-h" | "--help" | "help"))) {
        print!("{HELP}");
        return ExitCode::SUCCESS;
    }
    let env = |name: &str| std::env::var(name).unwrap_or_default();
    let (language, is_program) = (env("TILEE_LANGUAGE"), !env("TILEE_TALK").is_empty());
    if !language.is_empty() && Language::named(&language).is_none() {
        eprintln!("TILEE_LANGUAGE is de or en");
        return ExitCode::FAILURE;
    }
    let server = Server::from_env();
    let is_first = server.folder.as_os_str().is_empty();
    let mut keeper = Keeper::new(server, Language::named(&language), is_program);
    let ended = select! {
        ended = async { if is_first { first(&keeper.server, &keeper.talk, &words).await } else { keeper.does(&words).await } } => ended,
        // Somebody left: what is done here is broken off, and put back.
        () = is_told_to_end() => Err(Ended::Quietly),
    };
    select! {
        () = all_ended() => {}
        // Nor do they wait for that.
        () = is_told_to_end() => {}
    }
    let Err(why) = ended else { return ExitCode::SUCCESS };
    match why {
        Ended::Quietly => {}
        Ended::Stop(why) => keeper.talk.says_the_end(&why),
        Ended::Unexpected(why) => keeper.talk.says_the_end(&words!(
            "Something unexpected went wrong ({why:#}). Please report it: https://github.com/andretheile/tilee/issues",
            "Etwas Unerwartetes ist schiefgegangen ({why:#}). Bitte melde es: https://github.com/andretheile/tilee/issues"
        )),
    }
    _ = keeper.puts_back().await;
    ExitCode::FAILURE
}

/// Waits for what a terminal sends for Ctrl-C or when it closes, or Docker when it stops the container.
async fn is_told_to_end() {
    let [mut left, mut closed, mut stopped] = [SignalKind::interrupt(), SignalKind::hangup(), SignalKind::terminate()].map(|kind| signal(kind).expect("the three can be caught"));
    select! {
        _ = left.recv() => {}
        _ = closed.recv() => {}
        _ = stopped.recv() => {}
    }
}
