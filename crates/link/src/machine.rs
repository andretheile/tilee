//! The other machine's end of the link. There it stands in for the hub: its provisioner finds the
//! hub's socket, and its workspaces find the hub at `hub:4400`, where they would on the hub's own
//! machine. Each connection made to it goes on to the hub's end, encrypted, through the door it is for.

use std::fs::{self, Permissions};
use std::io::ErrorKind;
use std::net::SocketAddr;
use std::os::unix::fs::{FileTypeExt as _, PermissionsExt as _};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU8, Ordering};
use std::time::Duration;

use anyhow::{Context as _, Result, anyhow, bail};
use tokio::io::{AsyncRead, AsyncReadExt as _, AsyncWrite};
use tokio::net::{TcpListener, TcpStream, UnixListener};
use tokio::time::timeout;
use tokio_rustls::TlsConnector;
use tokio_rustls::client::TlsStream;
use tokio_rustls::rustls::{AlertDescription, Error as TlsError};

use crate::gate::OPEN;
use crate::pipe::{carry, notice_loss};
use crate::state::Membership;
use crate::tls::{self, Door};
use tilee_log::Log;

const REACH: Duration = Duration::from_secs(10);

/// The way to the hub's end.
struct Way {
    address: String,
    provisioner: TlsConnector,
    workspaces: TlsConnector,
    check: TlsConnector,
}

impl Way {
    fn new(to: &Membership) -> Result<Self> {
        let through = |door| Ok::<_, anyhow::Error>(TlsConnector::from(tls::client(&to.key, to.hub, door)?));
        Ok(Self { address: to.address.clone(), provisioner: through(Door::Provisioner)?, workspaces: through(Door::Workspaces)?, check: through(Door::Check)? })
    }

    /// A connection through `door`, once the hub's end says that it leads somewhere.
    async fn open(&self, door: Door) -> Result<TlsStream<TcpStream>> {
        let connector = match door {
            Door::Provisioner => &self.provisioner,
            Door::Workspaces => &self.workspaces,
            Door::Check => &self.check,
        };
        let reach = async {
            let socket = TcpStream::connect(&self.address).await?;
            notice_loss(&socket)?;
            let mut stream = connector.connect(tls::unnamed()?, socket).await?;
            match stream.read_u8().await {
                Ok(OPEN) => Ok(stream),
                Ok(_) => bail!("an answer that is not the hub's"),
                Err(error) if error.kind() == ErrorKind::UnexpectedEof => bail!("the link is there, but the hub behind it is not"),
                Err(error) => Err(error.into()),
            }
        };
        timeout(REACH, reach).await.unwrap_or_else(|_| bail!("no answer within {} seconds", REACH.as_secs()))
    }
}

/// Why the hub's end cannot be used, in words for the person who set the machine up.
fn explain(error: &anyhow::Error) -> String {
    let tls = error.chain().find_map(|cause| {
        let inside = cause.downcast_ref::<std::io::Error>().and_then(|io| io.get_ref()).and_then(|inner| inner.downcast_ref::<TlsError>());
        inside.or_else(|| cause.downcast_ref::<TlsError>())
    });
    match tls {
        Some(TlsError::AlertReceived(AlertDescription::AccessDenied)) => "the hub does not know this machine: make a new code there with scripts/machines add".into(),
        Some(TlsError::InvalidCertificate(_)) => "another server answers at this address, not the hub this machine belongs to".into(),
        _ => format!("{error:#}"),
    }
}

/// Asks the hub's end whether it knows this machine.
pub async fn check(to: &Membership) -> Result<()> {
    let known = Way::new(to)?.open(Door::Check).await;
    known.map(|_| ()).map_err(|error| anyhow!("{}: {}", to.address, explain(&error)))
}

pub struct MachineSettings {
    pub to: Membership,
    /// Where this machine's provisioner finds the hub's socket.
    pub provisioner: PathBuf,
    /// Where this machine's workspaces find the hub.
    pub listen: SocketAddr,
}

pub struct Machine {
    provisioner: UnixListener,
    workspaces: TcpListener,
    shared: Arc<Shared>,
}

struct Shared {
    way: Way,
    log: Log,
    /// Whether the hub's end was reached last time, so that only a change is logged.
    reached: AtomicU8,
}

const UNKNOWN: u8 = 0;
const YES: u8 = 1;
const NO: u8 = 2;

impl Machine {
    pub async fn bind(settings: MachineSettings, log: Log) -> Result<Self> {
        let MachineSettings { to, provisioner, listen } = settings;
        let shared = Shared { way: Way::new(&to)?, log, reached: AtomicU8::new(UNKNOWN) };
        let workspaces = TcpListener::bind(listen).await.with_context(|| format!("the link cannot listen on {listen}"))?;
        let provisioner = listen_on_socket(&provisioner)?;
        shared.log.info("link.started", &[("machine", &to.name), ("hub", &to.address)]);
        Ok(Self { provisioner, workspaces, shared: Arc::new(shared) })
    }

    pub fn address(&self) -> Result<SocketAddr> {
        Ok(self.workspaces.local_addr()?)
    }

    /// Serves until it is dropped.
    pub async fn serve(self) {
        let Self { provisioner, workspaces, shared } = self;
        let from_provisioner = async {
            loop {
                match provisioner.accept().await {
                    Ok((socket, _)) => shared.take(socket, Door::Provisioner),
                    Err(error) => shared.wait_after(&error).await,
                }
            }
        };
        let from_workspaces = async {
            loop {
                match workspaces.accept().await {
                    Ok((socket, _)) => {
                        let _ = socket.set_nodelay(true);
                        shared.take(socket, Door::Workspaces);
                    }
                    Err(error) => shared.wait_after(&error).await,
                }
            }
        };
        tokio::join!(from_provisioner, from_workspaces);
    }
}

impl Shared {
    fn take(self: &Arc<Self>, local: impl AsyncRead + AsyncWrite + Unpin + Send + 'static, door: Door) {
        let shared = self.clone();
        tokio::spawn(async move {
            // Without the hub the connection just ends, as it does while a hub restarts: the provisioner
            // and the runners then try again, each after a while.
            match shared.way.open(door).await {
                Ok(hub) => {
                    shared.reached(None);
                    // How a carried connection ends says nothing that its two ends do not see themselves.
                    let _ = carry(local, hub).await;
                }
                Err(error) => shared.reached(Some(&error)),
            }
        });
    }

    fn reached(&self, failed: Option<&anyhow::Error>) {
        let now = if failed.is_none() { YES } else { NO };
        if self.reached.swap(now, Ordering::Relaxed) == now {
            return;
        }
        match failed {
            None => self.log.info("hub.reached", &[("hub", &self.way.address)]),
            Some(error) => self.log.warn("hub.away", &[("hub", &self.way.address), ("reason", &explain(error))]),
        }
    }

    async fn wait_after(&self, error: &std::io::Error) {
        self.log.seldom("link.accept-failed", &[("reason", error)]);
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

/// Listens on a Unix socket for the provisioner, which is in the folder's group. A socket that an
/// earlier run left there is replaced; anything else of that name is left alone.
fn listen_on_socket(file: &Path) -> Result<UnixListener> {
    let at = || format!("the link cannot listen on {}", file.display());
    match fs::symlink_metadata(file) {
        Ok(found) if found.file_type().is_socket() => fs::remove_file(file).with_context(at)?,
        Ok(_) => bail!("{}: a file of that name is there and is no socket", at()),
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(error) => return Err(error).with_context(at),
    }
    let listener = UnixListener::bind(file).with_context(at)?;
    fs::set_permissions(file, Permissions::from_mode(0o660)).with_context(at)?;
    Ok(listener)
}
