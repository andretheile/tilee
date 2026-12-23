//! `tilee-link <command>`: the two ends of the link, and what the scripts ask of them. A secret comes in
//! on standard input and goes out on standard output only where a script hands it on; it is never an
//! argument and never in a log.

use std::io::Read as _;
use std::process::ExitCode;
use std::str::FromStr;

use anyhow::{Context, Result, bail};
use rustix::process::{Resource, Rlimit, getrlimit, setrlimit};
use tilee_link::code::{Code, check_address, check_token};
use tilee_link::gate::{Gate, GateSettings};
use tilee_link::keys::SecretKey;
use tilee_link::machine::{Machine, MachineSettings, check};
use tilee_link::state::{HubState, MachineName, MachineState, Membership};
use tilee_log::Log;
use tokio::signal::unix::{SignalKind, signal};

const USAGE: &str = "Usage: tilee-link <command>

On the hub's machine:
  gate                          the hub's end: lets the other machines in
  invite <machine> <host:port>  read the machine's provisioner token from standard input and print
                                the code for that machine, once; its earlier code no longer works
  machines                      the machines that are let in
  forget <machine>              no longer let that machine in, and cut it off

On another machine:
  accept                        read a code from standard input and belong to its hub; prints the
                                machine's name
  code-token                    read a code from standard input and print its provisioner token
  machine                       this machine's end: stands in for the hub
  name                          the name this machine has at its hub
  check                         ask the hub whether it knows this machine

Settings (environment), each with its default:
  LINK_STATE=/var/lib/tilee-link                     the folder with the keys
  LINK_PROVISIONER=/run/board-provision/hub.sock     the socket between hub and provisioner
  LINK_HUB=hub:4400                                  gate: the hub as its workspaces see it
  LINK_LISTEN=0.0.0.0:4443 (gate), 0.0.0.0:4400 (machine)";

fn setting(name: &str, default: &str) -> String {
    std::env::var(name).ok().filter(|value| !value.is_empty()).unwrap_or_else(|| default.to_owned())
}

fn parsed<T: FromStr<Err: std::fmt::Display>>(name: &str, default: &str) -> Result<T> {
    let value = setting(name, default);
    value.parse().map_err(|error| anyhow::anyhow!("{name}={value:?}: {error}"))
}

fn state() -> String {
    setting("LINK_STATE", "/var/lib/tilee-link")
}

fn provisioner_socket() -> String {
    setting("LINK_PROVISIONER", "/run/board-provision/hub.sock")
}

/// What a script or a person hands in, at most as much as a code can be.
fn from_stdin() -> Result<String> {
    let mut text = String::new();
    std::io::stdin().take(16 * 1024).read_to_string(&mut text).context("standard input cannot be read")?;
    Ok(text)
}

fn membership() -> Result<Membership> {
    MachineState::new(state()).membership()?.context("this machine belongs to no hub yet: scripts/join-hub")
}

/// Every connection of a workspace takes two open files here, and Docker starts a container with a limit
/// of 1024 on some machines. A program may raise its own as far as the machine's administrator allows.
fn allow_many_files() {
    let limit = getrlimit(Resource::Nofile);
    // Refused, the program works on with what it has, and says so when that runs out.
    let _ = setrlimit(Resource::Nofile, Rlimit { current: limit.maximum, maximum: limit.maximum });
}

/// Ends when Docker asks the container to stop. The connections it carried end with it, and whoever held
/// one connects again.
async fn stopped() -> Result<()> {
    let (mut term, mut int) = (signal(SignalKind::terminate())?, signal(SignalKind::interrupt())?);
    tokio::select! {
        _ = term.recv() => {}
        _ = int.recv() => {}
    }
    Ok(())
}

async fn run(command: &str, args: &[String]) -> Result<()> {
    match (command, args) {
        ("gate", []) => {
            allow_many_files();
            let settings = GateSettings {
                listen: parsed("LINK_LISTEN", "0.0.0.0:4443")?,
                state: HubState::new(state()),
                provisioner: provisioner_socket().into(),
                hub: setting("LINK_HUB", "hub:4400"),
            };
            let gate = Gate::bind(settings, Log::to_stdout()).await?;
            tokio::select! {
                () = gate.serve() => Ok(()),
                stop = stopped() => stop,
            }
        }
        ("machine", []) => {
            allow_many_files();
            let settings = MachineSettings { to: membership()?, provisioner: provisioner_socket().into(), listen: parsed("LINK_LISTEN", "0.0.0.0:4400")? };
            let machine = Machine::bind(settings, Log::to_stdout()).await?;
            tokio::select! {
                () = machine.serve() => Ok(()),
                stop = stopped() => stop,
            }
        }
        ("invite", [name, address]) => {
            let name: MachineName = name.parse()?;
            check_address(address)?;
            let token = from_stdin()?.trim().to_owned();
            check_token(&token).context("standard input")?;
            let hub = HubState::new(state());
            let key = SecretKey::generate()?;
            let membership = Membership { name: name.clone(), address: address.clone(), hub: hub.key()?.public()?, key };
            hub.add(name, membership.key.public()?)?;
            println!("{}", Code { membership, token }.secret_text());
            Ok(())
        }
        ("machines", []) => {
            for machine in HubState::new(state()).machines()? {
                println!("{} since {}", machine.name, machine.since);
            }
            Ok(())
        }
        ("forget", [name]) => match HubState::new(state()).forget(&name.parse()?)? {
            true => Ok(()),
            false => bail!("no machine {name} is let in (see: machines)"),
        },
        ("accept", []) => {
            let code: Code = from_stdin()?.parse()?;
            MachineState::new(state()).join(&code.membership)?;
            println!("{}", code.membership.name);
            Ok(())
        }
        ("code-token", []) => {
            println!("{}", from_stdin()?.parse::<Code>()?.token);
            Ok(())
        }
        ("name", []) => {
            println!("{}", membership()?.name);
            Ok(())
        }
        ("check", []) => {
            check(&membership()?).await?;
            println!("The hub knows this machine.");
            Ok(())
        }
        ("help" | "--help" | "-h", _) => {
            println!("{USAGE}");
            Ok(())
        }
        _ => bail!("{USAGE}"),
    }
}

#[tokio::main]
async fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (command, rest) = args.split_first().map_or(("", &[][..]), |(command, rest)| (command.as_str(), rest));
    match run(command, rest).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("tilee-link: {error:#}");
            ExitCode::FAILURE
        }
    }
}
