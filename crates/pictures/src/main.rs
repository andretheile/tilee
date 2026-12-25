//! Draws one picture anew and ends: `tilee-picture <kind> <given> <drawn> <limits>`. The hub starts one for
//! every picture, with nothing in its environment. What a file does to a decoder then ends with a process
//! that has none of the hub's secrets, and one that takes too long can be stopped.
//!
//! It says what became of the picture in one line of JSON.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::process::ExitCode;

use anyhow::{Context, bail};
use rustix::process::{Resource, Rlimit, setrlimit};
use serde::{Deserialize, Serialize};
use tilee_pictures::{Bounds, Kind, Refusal, draw};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Limits {
    #[serde(flatten)]
    bounds: Bounds,
    /// Bytes of memory the process may take.
    memory: u64,
    /// Seconds of a processor's time.
    seconds: u64,
}

#[derive(Serialize)]
#[serde(untagged)]
enum Said {
    Drawn { width: u32, height: u32, frames: u64, size: usize },
    Refused(Refusal),
}

fn main() -> ExitCode {
    match run() {
        Ok(said) => {
            println!("{said}");
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("{error:#}");
            ExitCode::FAILURE
        }
    }
}

fn run() -> anyhow::Result<String> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [kind, given, to, limits] = &args[..] else { bail!("usage: tilee-picture <kind> <given> <drawn> <limits>") };
    let kind: Kind = serde_json::from_value(kind.as_str().into()).context("the kind")?;
    let limits: Limits = serde_json::from_str(limits).context("the limits")?;
    for (resource, most) in [(Resource::Core, 0), (Resource::Cpu, limits.seconds), (Resource::As, limits.memory)] {
        setrlimit(resource, Rlimit { current: Some(most), maximum: Some(most) }).context("the limits")?;
    }
    let given = fs::read(given).context("reading the picture")?;
    let said = match draw(kind, &given, &limits.bounds) {
        Ok(drawn) => {
            let mut file = OpenOptions::new().write(true).create_new(true).mode(0o600).open(to).context("writing the picture")?;
            file.write_all(&drawn.bytes).context("writing the picture")?;
            Said::Drawn { width: drawn.width, height: drawn.height, frames: drawn.frames, size: drawn.bytes.len() }
        }
        Err(refusal) => Said::Refused(refusal),
    };
    Ok(serde_json::to_string(&said)?)
}
