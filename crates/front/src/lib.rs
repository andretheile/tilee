//! Tilee's web front. It answers on the hub's two ports, passes every request on to the hub over a Unix
//! socket, and holds the live connections itself: the hub says once what goes to which of them, and what
//! many open connections take (writing, waiting for slow readers, signs of life) happens here, off the hub's
//! one main loop. The files of the page's build it answers without the hub, and it compresses the tiles'
//! documents and keeps them so. A file the hub hands to a caller it reads from the disk. Routes move from the hub into this program one at a time.
//!
//! The hub starts it (`hub/src/front.ts`) with a private folder that has three sockets of the hub's:
//! `link.sock` ([`link`]), and `page.sock` and `tiles.sock`, which speak HTTP. It ends with the hub.

mod documents;
mod files;
mod handed;
pub mod link;
mod negotiate;
mod pass;
mod serve;
mod streams;

use std::io;
use std::path::Path;
use std::time::Duration;

use anyhow::{Context as _, bail};
use tilee_log::Log;
use tokio::io::BufReader;
use tokio::net::{UnixStream, unix::OwnedWriteHalf};
use tokio::sync::{mpsc, watch};

use documents::Documents;
use files::Files;
use link::{Listen, Order, Refused, Report, read_order, write_report};
use pass::Hub;
use streams::Streams;

/// How long the requests under way may still take once the hub stops.
const LAST_REQUESTS: Duration = Duration::from_secs(1);
const LOOK_FOR_UNCLAIMED: Duration = Duration::from_secs(5);
const LOOK_FOR_UNUSED: Duration = Duration::from_secs(60);

/// Runs until the hub stops or goes away.
pub async fn run(folder: &Path, log: Log) -> anyhow::Result<()> {
    let link = UnixStream::connect(folder.join("link.sock")).await.context("no way to the hub")?;
    let (from_hub, mut to_hub) = link.into_split();
    let mut from_hub = BufReader::with_capacity(64 * 1024, from_hub);
    let Some(Order::Listen(mut wanted)) = read_order(&mut from_hub).await? else {
        bail!("the hub did not say where to listen");
    };

    let files = wanted.shell.take().map(Files::new).transpose()?;
    let (page, tiles) = match listeners(&wanted).await {
        Ok(both) => both,
        Err(refused) => {
            write_report(&mut to_hub, &Report::Refused(refused)).await?;
            return Ok(());
        }
    };
    let (gone, heard) = mpsc::unbounded_channel();
    let streams = Streams::new(gone);
    let (stop, stopping) = watch::channel(());
    let documents = Documents::default();
    let limit = Duration::from_millis(wanted.headers_ms);
    for (listener, socket, files, documents) in [(page, "page.sock", files, None), (tiles, "tiles.sock", None, Some(documents.clone()))] {
        let hub = Hub::new(&folder.join(socket), streams.clone(), files, documents, log.clone());
        tokio::spawn(serve::accept(listener, hub, limit, stopping.clone(), log.clone()));
    }
    drop(stopping);
    write_report(&mut to_hub, &Report::Listening).await?;
    tokio::spawn(report_gone(heard, to_hub));

    let mut look = tokio::time::interval(LOOK_FOR_UNCLAIMED);
    // Reading an order is not to be given up in the middle, so the look has a task of its own.
    let looked_at = streams.clone();
    tokio::spawn(async move {
        loop {
            look.tick().await;
            looked_at.drop_unclaimed();
        }
    });
    let looked_at = documents.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(LOOK_FOR_UNUSED).await;
            looked_at.drop_unused();
        }
    });
    loop {
        match read_order(&mut from_hub).await? {
            Some(Order::Open(id)) => streams.open(id),
            Some(Order::Send(ids, bytes)) => streams.send(&ids, &bytes),
            Some(Order::End(id)) => streams.end(id),
            Some(Order::Forget(account)) => documents.forget(&account),
            Some(Order::Stop) => break,
            Some(Order::Listen(_)) => bail!("the hub said twice where to listen"),
            // The hub is gone, and nobody can answer any more.
            None => return Ok(()),
        }
    }
    // Every connection holds a receiver until it ends.
    stop.send_replace(());
    let _ = tokio::time::timeout(LAST_REQUESTS, stop.closed()).await;
    Ok(())
}

async fn report_gone(mut heard: mpsc::UnboundedReceiver<link::StreamId>, mut to_hub: OwnedWriteHalf) {
    while let Some(id) = heard.recv().await {
        // When the hub is gone, the reading side says so.
        if write_report(&mut to_hub, &Report::Gone(id)).await.is_err() {
            return;
        }
    }
}

async fn listeners(wanted: &Listen) -> Result<(tokio::net::TcpListener, tokio::net::TcpListener), Refused> {
    let listen = async |port: u16| {
        let host = wanted.host.trim_start_matches('[').trim_end_matches(']');
        tokio::net::TcpListener::bind((host, port)).await.map_err(|error| Refused {
            code: match error.kind() {
                io::ErrorKind::AddrInUse => "EADDRINUSE",
                io::ErrorKind::AddrNotAvailable => "EADDRNOTAVAIL",
                io::ErrorKind::PermissionDenied => "EACCES",
                _ => "",
            },
            message: format!("{} port {port}: {error}", wanted.host),
        })
    };
    Ok((listen(wanted.page).await?, listen(wanted.tiles).await?))
}
