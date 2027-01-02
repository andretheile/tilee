//! Fetches large files that others published, and takes only what has the checksum that is known here.

use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use aws_lc_rs::digest::{Context, SHA256};
use tilee_net::{Ask, Failure, Net, StatusCode, Url, header};
use tokio::fs::{self, File, OpenOptions};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::time::{sleep, timeout};

/// Where a file is, and how one knows that it is that.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Source<'a> {
    pub url: &'a str,
    pub size: u64,
    pub sha256: &'a str,
}

#[derive(Debug, thiserror::Error)]
pub enum NotFetched {
    #[error("there is not enough room on the disk")]
    Disk,
    #[error("it cannot be written: {0}")]
    Write(io::Error),
    #[error(transparent)]
    Net(#[from] Failure),
    #[error("{0} sent something else than the file")]
    Another(String),
}

impl From<io::Error> for NotFetched {
    fn from(error: io::Error) -> Self {
        if matches!(error.kind(), io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded) { Self::Disk } else { Self::Write(error) }
    }
}

impl NotFetched {
    /// How often in a row it is tried in all, with at most so many `tries`.
    fn tries(&self, tries: u32) -> u32 {
        match self {
            Self::Net(_) => tries,
            // A part of it may have been damaged on its way, but hardly twice.
            Self::Another(_) => 2,
            Self::Disk | Self::Write(_) => 1,
        }
    }
}

/// How often in a row a file is asked for that nobody waits for, which takes two minutes.
pub const PATIENTLY: u32 = 8;
/// The same where somebody sits before it: some seconds.
pub const AWAITED: u32 = 3;
/// One connection brings as much as it can in this time. The next one goes on from there.
const CONNECTION: Duration = Duration::from_secs(60 * 60);
/// When nothing came for so long, the connection is given up.
const QUIET: Duration = Duration::from_secs(60);
/// The services that have the files send whoever asks on to another address.
const REDIRECTS: usize = 5;

/// Brings the file to `to`, which is there only once all of it is, and right. What was fetched before is kept and gone on
/// from, also after the program was stopped. It is asked for so many `tries` in a row (`PATIENTLY`, `AWAITED`). `comes` hears how
/// much is there.
pub async fn fetch(net: &Net, source: &Source<'_>, to: &Path, tries: u32, mut comes: impl FnMut(u64)) -> Result<(), NotFetched> {
    if fs::metadata(to).await.is_ok_and(|there| there.len() == source.size) {
        return Ok(());
    }
    if let Some(folder) = to.parent() {
        fs::create_dir_all(folder).await?;
    }
    let part = beside(to, ".part");
    let mut failed = 0;
    loop {
        let before = length(&part).await;
        let failure = if before == source.size {
            if sum(&part).await? == source.sha256 {
                fs::rename(&part, to).await?;
                return Ok(());
            }
            fs::remove_file(&part).await?;
            NotFetched::Another(host(source.url))
        } else {
            match go_on(net, source, &part, before, &mut comes).await {
                Ok(()) => continue,
                Err(failure) => failure,
            }
        };
        failed = if length(&part).await > before { 0 } else { failed + 1 };
        if failed >= failure.tries(tries) {
            return Err(failure);
        }
        sleep(Duration::from_secs(1 << failed.min(5))).await;
    }
}

/// Asks for what is missing, and writes it down as it comes.
async fn go_on(net: &Net, source: &Source<'_>, part: &Path, from: u64, comes: &mut impl FnMut(u64)) -> Result<(), NotFetched> {
    let mut url: Url = source.url.parse().map_err(|_| NotFetched::Another(host(source.url)))?;
    let another = || NotFetched::Another(host(source.url));
    for _ in 0..REDIRECTS {
        let mut ask = Ask::get(url.clone()).with(header::USER_AGENT, "tilee-ai");
        ask.headers.insert(header::RANGE, format!("bytes={from}-").try_into().map_err(|_| another())?);
        let mut answer = net.ask(ask, CONNECTION).await?;
        if answer.status.is_redirection() {
            let next = answer.header(header::LOCATION).and_then(|next| url.join(next).ok());
            url = next.ok_or_else(another)?;
            continue;
        }
        // A server may send all of it anew.
        let mut has = match answer.status {
            StatusCode::PARTIAL_CONTENT => from,
            StatusCode::OK => 0,
            status => return Err(Failure::Status { host: answer.host().to_owned(), status }.into()),
        };
        let mut file = OpenOptions::new().create(true).write(true).append(has > 0).truncate(has == 0).open(part).await?;
        loop {
            let quiet = Failure::Timeout { host: answer.host().to_owned(), within: QUIET };
            let Some(piece) = timeout(QUIET, answer.piece()).await.map_err(|_| quiet)?? else { break };
            has += piece.len() as u64;
            if has > source.size {
                drop(file);
                fs::remove_file(part).await?;
                return Err(another());
            }
            file.write_all(&piece).await?;
            comes(has);
        }
        file.flush().await?;
        file.sync_all().await?;
        return if has == source.size { Ok(()) } else { Err(Failure::BrokeOff(host(source.url)).into()) };
    }
    Err(another())
}

fn host(url: &str) -> String {
    url.parse::<Url>().ok().and_then(|url| url.host_str().map(str::to_owned)).unwrap_or_default()
}

/// The file of this name with something more at its end.
pub fn beside(file: &Path, more: &str) -> PathBuf {
    let mut name = file.as_os_str().to_owned();
    name.push(more);
    name.into()
}

async fn length(file: &Path) -> u64 {
    fs::metadata(file).await.map_or(0, |there| there.len())
}

async fn sum(file: &Path) -> io::Result<String> {
    let (mut file, mut sum, mut piece) = (File::open(file).await?, Context::new(&SHA256), vec![0; 1 << 20]);
    loop {
        match file.read(&mut piece).await? {
            0 => return Ok(sum.finish().as_ref().iter().map(|byte| format!("{byte:02x}")).collect()),
            read => sum.update(&piece[..read]),
        }
    }
}
