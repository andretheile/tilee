//! `tilee-embed` is the embedding service. `tilee-embed --check` makes sure that the model is there and right, which the
//! build of the image does, and `tilee-embed healthy` asks the service that runs.
//!
//! Settings: `EMBED_BACKEND` (`model`, or `hash` for tests), `EMBED_PORT` (8080), `EMBED_MODEL_DIR` (/opt/embed/model),
//! `EMBED_RUNTIME` (/opt/embed/lib/libonnxruntime.so).

use std::io::{Read as _, Write as _};
use std::net::{Ipv4Addr, TcpStream};
use std::process::ExitCode;
use std::time::{Duration, Instant};

use anyhow::{Context as _, Result, bail};
use tilee_embed::{Gemma, Hashed, Model as _, serve};
use tilee_log::Log;
use tokio::net::TcpListener;
use tokio::signal::unix::{SignalKind, signal};

fn setting(name: &str, default: &str) -> String {
    std::env::var(name).ok().map(|value| value.trim().to_owned()).filter(|value| !value.is_empty()).unwrap_or_else(|| default.to_owned())
}

fn port() -> Result<u16> {
    setting("EMBED_PORT", "8080").parse().context("EMBED_PORT is no port")
}

fn model() -> Result<Gemma> {
    Gemma::load(setting("EMBED_MODEL_DIR", "/opt/embed/model").as_ref(), setting("EMBED_RUNTIME", "/opt/embed/lib/libonnxruntime.so").as_ref())
}

fn check() -> Result<()> {
    let from = Instant::now();
    println!("{} is right, after {} ms", model()?.name(), from.elapsed().as_millis());
    Ok(())
}

fn is_healthy() -> Result<()> {
    let mut to = TcpStream::connect((Ipv4Addr::LOCALHOST, port()?))?;
    to.set_read_timeout(Some(Duration::from_secs(4)))?;
    to.write_all(b"GET /healthz HTTP/1.1\r\nHost: localhost\r\n\r\n")?;
    let mut answer = [0; 12];
    to.read_exact(&mut answer)?;
    if &answer == b"HTTP/1.1 200" { Ok(()) } else { bail!("it is not ready") }
}

#[tokio::main]
async fn run() -> Result<()> {
    let log = Log::to_stdout();
    let (backend, port) = (setting("EMBED_BACKEND", "model"), port()?);
    let listener = TcpListener::bind((Ipv4Addr::UNSPECIFIED, port)).await?;
    log.info("start", &[("backend", &backend), ("port", &port)]);
    let (mut term, mut int) = (signal(SignalKind::terminate())?, signal(SignalKind::interrupt())?);
    let serving = async {
        match &backend[..] {
            "model" => serve(listener, model, log).await,
            "hash" => serve(listener, || Ok(Hashed), log).await,
            other => bail!("EMBED_BACKEND is \"model\" or \"hash\", not {other:?}"),
        }
        Ok(())
    };
    tokio::select! {
        ended = serving => ended,
        _ = term.recv() => Ok(()),
        _ = int.recv() => Ok(()),
    }
}

fn main() -> ExitCode {
    let words: Vec<_> = std::env::args().skip(1).collect();
    let done = match words.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        [] => run(),
        ["--check"] => check(),
        ["healthy"] => is_healthy(),
        _ => bail_usage(),
    };
    match done {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("tilee-embed: {error:#}");
            ExitCode::FAILURE
        }
    }
}

fn bail_usage() -> Result<()> {
    bail!("without a word it is the service; it knows --check and healthy")
}
