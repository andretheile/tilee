//! The hub's end of the link. It listens where other machines can call it, lets in those whose key it
//! was given (`scripts/machines add`), and carries each connection to what its door stands for: the hub's
//! socket for provisioners, or the hub as its workspaces see it. It reads nothing of what it carries.
//! Who may do what is the hub's to say, by the tokens it finds inside, as on one machine.

use std::collections::HashMap;
use std::future::{Future, ready};
use std::io;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use anyhow::Context as _;
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt as _, empty};
use tokio::net::{TcpListener, TcpStream, UnixStream};
use tokio::sync::{Semaphore, watch};
use tokio::time::timeout;
use tokio_rustls::TlsAcceptor;
use tokio_rustls::server::TlsStream;

use crate::keys::PublicKey;
use crate::pipe::{carry, notice_loss};
use crate::state::{HubState, MachineName};
use crate::tls::{self, Door};
use tilee_log::Log;

/// How long somebody may take to say who they are, and how many may do so at once.
const HANDSHAKE: Duration = Duration::from_secs(10);
const HANDSHAKES: usize = 256;
/// How many connections one machine may hold: a workspace holds a few.
const CONNECTIONS: usize = 8192;
/// How soon a machine that was added or forgotten is let in or cut off.
const LOOK_AGAIN: Duration = Duration::from_secs(2);
const TARGET: Duration = Duration::from_secs(5);

pub struct GateSettings {
    pub listen: SocketAddr,
    pub state: HubState,
    /// The hub's socket for provisioners.
    pub provisioner: PathBuf,
    /// The hub as its workspaces see it, `host:port`.
    pub hub: String,
}

type Known = HashMap<PublicKey, MachineName>;

pub struct Gate {
    listener: TcpListener,
    acceptor: TlsAcceptor,
    shared: Arc<Shared>,
    known: watch::Sender<Arc<Known>>,
}

struct Shared {
    settings: GateSettings,
    log: Log,
    known: watch::Receiver<Arc<Known>>,
    /// How many connections each machine holds.
    held: Mutex<HashMap<PublicKey, usize>>,
}

fn known(state: &HubState) -> anyhow::Result<Arc<Known>> {
    Ok(Arc::new(state.machines()?.into_iter().map(|machine| (machine.key, machine.name)).collect()))
}

impl Gate {
    pub async fn bind(settings: GateSettings, log: Log) -> anyhow::Result<Self> {
        let key = settings.state.key()?;
        let (known, receiver) = watch::channel(known(&settings.state)?);
        let asked = receiver.clone();
        let acceptor = TlsAcceptor::from(tls::server(&key, move |shown| asked.borrow().contains_key(shown))?);
        let listener = TcpListener::bind(settings.listen).await.with_context(|| format!("the link cannot listen on {}", settings.listen))?;
        let shared = Arc::new(Shared { settings, log, known: receiver, held: Mutex::default() });
        Ok(Self { listener, acceptor, shared, known })
    }

    pub fn address(&self) -> anyhow::Result<SocketAddr> {
        Ok(self.listener.local_addr()?)
    }

    /// Serves until it is dropped.
    pub async fn serve(self) {
        let Self { listener, acceptor, shared, known } = self;
        shared.log.info("link.listening", &[("address", &shared.settings.listen), ("machines", &shared.known.borrow().len())]);
        tokio::join!(accept(listener, acceptor, shared.clone()), look_again(&shared, known));
    }
}

/// Reads again and again which machines are let in: the commands that change it are other processes.
async fn look_again(shared: &Shared, sender: watch::Sender<Arc<Known>>) {
    loop {
        tokio::time::sleep(LOOK_AGAIN).await;
        match known(&shared.settings.state) {
            Ok(now) => {
                sender.send_if_modified(|before| {
                    let changed = **before != *now;
                    if changed {
                        shared.log.info("link.machines", &[("machines", &now.len())]);
                        *before = now;
                    }
                    changed
                });
            }
            Err(error) => shared.log.seldom("link.machines-unread", &[("reason", &format!("{error:#}"))]),
        }
    }
}

async fn accept(listener: TcpListener, acceptor: TlsAcceptor, shared: Arc<Shared>) {
    let handshakes = Arc::new(Semaphore::new(HANDSHAKES));
    loop {
        let (socket, from) = match listener.accept().await {
            Ok(accepted) => accepted,
            Err(error) => {
                // Out of file descriptors, most likely: the connections that end give some back.
                shared.log.seldom("link.accept-failed", &[("reason", &error)]);
                tokio::time::sleep(Duration::from_millis(100)).await;
                continue;
            }
        };
        let Ok(place) = handshakes.clone().try_acquire_owned() else {
            shared.log.seldom("link.crowded", &[("handshakes", &HANDSHAKES)]);
            continue;
        };
        let (acceptor, shared) = (acceptor.clone(), shared.clone());
        tokio::spawn(async move {
            let introduced = timeout(HANDSHAKE, introduce(socket, &acceptor)).await;
            drop(place);
            match introduced {
                Ok(Ok((stream, key, door))) => shared.admit(stream, key, door).await,
                Ok(Err(error)) => shared.log.seldom("link.refused", &[("from", &from.ip()), ("reason", &format!("{error:#}"))]),
                Err(_) => shared.log.seldom("link.refused", &[("from", &from.ip()), ("reason", &"it said nothing in time")]),
            }
        });
    }
}

async fn introduce(socket: TcpStream, acceptor: &TlsAcceptor) -> anyhow::Result<(TlsStream<TcpStream>, PublicKey, Door)> {
    notice_loss(&socket)?;
    let stream = acceptor.accept(socket).await?;
    let session = stream.get_ref().1;
    let key = session.peer_certificates().and_then(|shown| shown.first()).and_then(PublicKey::from_tls).context("it showed no key")?;
    let door = Door::agreed(session.alpn_protocol()).context("it named no door")?;
    Ok((stream, key, door))
}

impl Shared {
    /// Carries a connection of a machine that is known, until it ends or the machine is forgotten.
    async fn admit(self: Arc<Self>, stream: TlsStream<TcpStream>, key: PublicKey, door: Door) {
        let mut known = self.known.clone();
        let Some(name) = known.borrow_and_update().get(&key).cloned() else { return };
        let Some(_held) = Held::one_more(&self, key, &name) else {
            return self.log.seldom("link.too-many", &[("machine", &name), ("connections", &CONNECTIONS)]);
        };
        tokio::select! {
            () = self.through(stream, door, &name) => {}
            _ = known.wait_for(|now| !now.contains_key(&key)) => {}
        }
    }

    async fn through(&self, stream: TlsStream<TcpStream>, door: Door, name: &MachineName) {
        let GateSettings { provisioner, hub, .. } = &self.settings;
        let led = match door {
            Door::Provisioner => lead(stream, UnixStream::connect(provisioner)).await,
            Door::Workspaces => lead(stream, connect(hub)).await,
            Door::Check => lead(stream, ready(Ok(empty()))).await,
        };
        if let Err(reason) = led {
            self.log.seldom("link.hub-away", &[("machine", name), ("door", &format!("{door:?}")), ("reason", &reason)]);
        }
    }
}

/// The first byte a machine reads, once it was let in and what its door stands for was reached. Without
/// it the machine could not tell: the handshake is over on its side before this end has looked at its key.
pub const OPEN: u8 = b'+';

async fn connect(address: &str) -> io::Result<TcpStream> {
    let socket = TcpStream::connect(address).await?;
    socket.set_nodelay(true)?;
    Ok(socket)
}

/// Carries a connection to what `target` reaches, or ends it and says why nothing was reached.
async fn lead<T: AsyncRead + AsyncWrite + Unpin>(mut stream: TlsStream<TcpStream>, target: impl Future<Output = io::Result<T>>) -> Result<(), String> {
    let reached = match timeout(TARGET, target).await {
        Ok(reached) => reached.map_err(|error| error.to_string()),
        Err(_) => Err("no answer".into()),
    };
    match reached {
        Ok(target) => {
            // How a carried connection ends says nothing that its two ends do not see themselves.
            if stream.write_all(&[OPEN]).await.is_ok() && stream.flush().await.is_ok() {
                let _ = carry(stream, target).await;
            }
            Ok(())
        }
        Err(reason) => {
            let _ = stream.shutdown().await;
            Err(reason)
        }
    }
}

/// One connection of a machine, counted while it lasts; the first and the last are logged.
struct Held {
    shared: Arc<Shared>,
    key: PublicKey,
    name: MachineName,
}

impl Held {
    fn one_more(shared: &Arc<Shared>, key: PublicKey, name: &MachineName) -> Option<Self> {
        let count = {
            let mut held = shared.held.lock().unwrap_or_else(PoisonError::into_inner);
            let count = held.entry(key).or_default();
            if *count >= CONNECTIONS {
                return None;
            }
            *count += 1;
            *count
        };
        if count == 1 {
            shared.log.info("machine.connected", &[("machine", name)]);
        }
        Some(Self { shared: shared.clone(), key, name: name.clone() })
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        let mut held = self.shared.held.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(count) = held.get_mut(&self.key) {
            *count -= 1;
            if *count == 0 {
                held.remove(&self.key);
                self.shared.log.info("machine.disconnected", &[("machine", &self.name)]);
            }
        }
    }
}
