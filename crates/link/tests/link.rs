//! Both ends of the link on this machine, with a stand-in for the hub that says through which of its two
//! ways a connection came and then repeats what it is sent.

use std::fs;
use std::net::SocketAddr;
use std::os::unix::fs::PermissionsExt as _;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tempfile::TempDir;
use tilee_link::gate::{Gate, GateSettings};
use tilee_link::keys::SecretKey;
use tilee_link::machine::{Machine, MachineSettings, check};
use tilee_link::state::{HubState, Membership};
use tilee_link::tls::{self, Door};
use tilee_log::Log;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream, UnixListener, UnixStream};
use tokio::task::JoinHandle;
use tokio::time::timeout;
use tokio_rustls::TlsConnector;
use tokio_rustls::rustls::NamedGroup;

const SOON: Duration = Duration::from_secs(5);

#[derive(Clone, Default)]
struct Lines(Arc<Mutex<Vec<String>>>);

impl Lines {
    fn log(&self) -> Log {
        let lines = self.0.clone();
        Log::new(Box::new(move |line| lines.lock().unwrap().push(line)))
    }
    fn all(&self) -> String {
        self.0.lock().unwrap().join("\n")
    }
    async fn wait_for(&self, text: &str) {
        let look = async {
            while !self.all().contains(text) {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        };
        timeout(SOON, look).await.unwrap_or_else(|_| panic!("no line with {text:?} in:\n{}", self.all()));
    }
}

/// The hub's machine: the stand-in hub and the hub's end of the link.
struct Hub {
    folder: TempDir,
    state: HubState,
    address: SocketAddr,
    log: Lines,
    hub: Vec<JoinHandle<()>>,
}

async fn repeat(mut stream: impl AsyncRead + AsyncWrite + Unpin, hello: &[u8]) {
    let _ = stream.write_all(hello).await;
    let (mut from, mut to) = tokio::io::split(stream);
    let _ = tokio::io::copy(&mut from, &mut to).await;
    let _ = to.shutdown().await;
}

impl Hub {
    async fn start() -> Self {
        let folder = tempfile::tempdir().unwrap();
        let socket = folder.path().join("hub.sock");
        let (unix, tcp) = (UnixListener::bind(&socket).unwrap(), TcpListener::bind("127.0.0.1:0").await.unwrap());
        let hub_address = tcp.local_addr().unwrap().to_string();
        let hub = vec![
            tokio::spawn(async move {
                loop {
                    tokio::spawn(repeat(unix.accept().await.unwrap().0, b"socket:"));
                }
            }),
            tokio::spawn(async move {
                loop {
                    tokio::spawn(repeat(tcp.accept().await.unwrap().0, b"hub:"));
                }
            }),
        ];
        fs::create_dir(folder.path().join("gate")).unwrap();
        let state = HubState::new(folder.path().join("gate"));
        let log = Lines::default();
        let settings = GateSettings { listen: "127.0.0.1:0".parse().unwrap(), state: state.clone(), provisioner: socket, hub: hub_address };
        let gate = Gate::bind(settings, log.log()).await.unwrap();
        let address = gate.address().unwrap();
        tokio::spawn(gate.serve());
        Self { folder, state, address, log, hub }
    }

    /// A machine that has a code, whether or not the hub's end has read its list since.
    fn invite(&self, name: &str) -> Membership {
        let key = SecretKey::generate().unwrap();
        self.state.add(name.parse().unwrap(), key.public().unwrap()).unwrap();
        Membership { name: name.parse().unwrap(), address: self.address.to_string(), hub: self.state.key().unwrap().public().unwrap(), key }
    }

    async fn member(&self, name: &str) -> Membership {
        let to = self.invite(name);
        let known = async {
            while check(&to).await.is_err() {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        };
        timeout(SOON, known).await.expect("let in soon");
        to
    }
}

/// Another machine, with its end of the link.
struct Elsewhere {
    _folder: TempDir,
    socket: PathBuf,
    hub: SocketAddr,
    log: Lines,
}

impl Elsewhere {
    async fn start(to: Membership) -> Self {
        let folder = tempfile::tempdir().unwrap();
        let socket = folder.path().join("hub.sock");
        let log = Lines::default();
        let machine = Machine::bind(MachineSettings { to, provisioner: socket.clone(), listen: "127.0.0.1:0".parse().unwrap() }, log.log()).await.unwrap();
        let hub = machine.address().unwrap();
        tokio::spawn(machine.serve());
        Self { _folder: folder, socket, hub, log }
    }
}

async fn read(stream: &mut (impl AsyncRead + Unpin), bytes: usize) -> String {
    let mut buffer = vec![0; bytes];
    timeout(SOON, stream.read_exact(&mut buffer)).await.expect("in time").expect("whole");
    String::from_utf8(buffer).unwrap()
}

/// What is left to read until the other side ends the connection, however it does.
async fn rest(stream: &mut (impl AsyncRead + Unpin)) -> Vec<u8> {
    let mut left = Vec::new();
    let _ = timeout(SOON, stream.read_to_end(&mut left)).await.expect("ended in time");
    left
}

#[tokio::test]
async fn each_connection_reaches_what_its_door_stands_for_and_carries_both_ways() {
    let hub = Hub::start().await;
    let east = Elsewhere::start(hub.member("east").await).await;
    let mut provisioner = UnixStream::connect(&east.socket).await.unwrap();
    provisioner.write_all(b"ping").await.unwrap();
    assert_eq!(read(&mut provisioner, 11).await, "socket:ping");
    let mut workspace = TcpStream::connect(east.hub).await.unwrap();
    assert_eq!(read(&mut workspace, 4).await, "hub:");
    // More than any buffer on the way holds, while the answer is read at the same time.
    let sent: Vec<u8> = (0..4_000_000u32).map(|n| n.to_le_bytes()[0]).collect();
    let (mut from, mut to) = workspace.into_split();
    let expected = sent.clone();
    let writing = tokio::spawn(async move {
        to.write_all(&sent).await.unwrap();
        // This side is done; what is still on its way back arrives all the same.
        to.shutdown().await.unwrap();
    });
    assert!(rest(&mut from).await == expected, "every byte came back in order");
    writing.await.unwrap();
    // The other one is still open and still answers.
    provisioner.write_all(b"pong").await.unwrap();
    assert_eq!(read(&mut provisioner, 4).await, "pong");
    hub.log.wait_for("machine.connected machine=east").await;
    drop(provisioner);
    hub.log.wait_for("machine.disconnected machine=east").await;
    assert!(east.log.all().contains("hub.reached"));
}

#[tokio::test]
async fn a_machine_that_is_forgotten_is_cut_off_and_stays_out() {
    let hub = Hub::start().await;
    let to = hub.member("east").await;
    let (east, west) = (Elsewhere::start(to.clone()).await, Elsewhere::start(hub.member("west").await).await);
    let mut held = UnixStream::connect(&east.socket).await.unwrap();
    let mut other = UnixStream::connect(&west.socket).await.unwrap();
    assert_eq!((read(&mut held, 7).await, read(&mut other, 7).await), ("socket:".into(), "socket:".into()));
    assert!(hub.state.forget(&"east".parse().unwrap()).unwrap());
    assert_eq!(rest(&mut held).await, b"");
    let refused = check(&to).await.unwrap_err().to_string();
    assert!(refused.contains("the hub does not know this machine"), "{refused}");
    let mut again = UnixStream::connect(&east.socket).await.unwrap();
    assert_eq!(rest(&mut again).await, b"");
    east.log.wait_for("the hub does not know this machine").await;
    assert_eq!(east.log.all().matches("hub.reached").count(), 1, "not once more for a handshake that was refused later");
    // Nobody else notices.
    other.write_all(b"ping").await.unwrap();
    assert_eq!(read(&mut other, 4).await, "ping");
}

#[tokio::test]
async fn a_new_code_for_a_machine_ends_the_one_before() {
    let hub = Hub::start().await;
    let first = hub.member("east").await;
    let second = hub.member("east").await;
    assert!(check(&first).await.is_err());
    assert!(check(&second).await.is_ok());
}

#[tokio::test]
async fn a_stranger_hears_nothing_of_the_hub() {
    let hub = Hub::start().await;
    let mut stranger = hub.member("east").await;
    hub.log.wait_for("machine.disconnected machine=east").await;
    let before = hub.log.all().matches("machine.connected").count();
    stranger.key = SecretKey::generate().unwrap();
    assert!(check(&stranger).await.unwrap_err().to_string().contains("does not know this machine"));
    let mut plain = TcpStream::connect(hub.address).await.unwrap();
    plain.write_all(b"GET /api/health HTTP/1.1\r\nHost: hub:4400\r\n\r\n").await.unwrap();
    let answer = rest(&mut plain).await;
    // A TLS alert, and no word more.
    assert!(answer.len() < 32 && answer.first().is_none_or(|kind| *kind == 21), "{answer:?}");
    hub.log.wait_for("link.refused").await;
    assert_eq!(hub.log.all().matches("machine.connected").count(), before);
}

#[tokio::test]
async fn a_machine_speaks_to_its_own_hub_only() {
    let (hub, other) = (Hub::start().await, Hub::start().await);
    let mut to = hub.member("east").await;
    // The address leads to somebody else's hub, which even knows this machine's key.
    other.state.add("east".parse().unwrap(), to.key.public().unwrap()).unwrap();
    to.address = other.address.to_string();
    let refused = check(&to).await.unwrap_err().to_string();
    assert!(refused.contains("another server answers at this address"), "{refused}");
    let east = Elsewhere::start(to).await;
    let mut provisioner = UnixStream::connect(&east.socket).await.unwrap();
    provisioner.write_all(b"Authorization: Bearer").await.unwrap();
    assert_eq!(rest(&mut provisioner).await, b"");
}

#[tokio::test]
async fn while_the_hub_is_away_a_connection_just_ends_and_the_next_one_works_again() {
    let hub = Hub::start().await;
    let to = hub.member("east").await;
    let east = Elsewhere::start(to.clone()).await;
    for hub in &hub.hub {
        hub.abort();
    }
    let socket = hub.folder.path().join("hub.sock");
    tokio::time::sleep(Duration::from_millis(50)).await;
    let mut provisioner = UnixStream::connect(&east.socket).await.unwrap();
    assert_eq!(rest(&mut provisioner).await, b"");
    hub.log.wait_for("link.hub-away").await;
    east.log.wait_for("the hub behind it is not").await;
    fs::remove_file(&socket).unwrap();
    let back = UnixListener::bind(&socket).unwrap();
    let mut provisioner = UnixStream::connect(&east.socket).await.unwrap();
    let (stream, _) = timeout(SOON, back.accept()).await.unwrap().unwrap();
    tokio::spawn(repeat(stream, b"back:"));
    assert_eq!(read(&mut provisioner, 5).await, "back:");
}

#[tokio::test]
async fn the_keys_of_a_session_are_safe_from_a_later_quantum_computer() {
    let hub = Hub::start().await;
    let to = hub.member("east").await;
    let connector = TlsConnector::from(tls::client(&to.key, to.hub, Door::Check).unwrap());
    let stream = connector.connect(tls::unnamed().unwrap(), TcpStream::connect(hub.address).await.unwrap()).await.unwrap();
    assert_eq!(stream.get_ref().1.negotiated_key_exchange_group().unwrap().name(), NamedGroup::X25519MLKEM768);
}

#[tokio::test]
async fn the_socket_for_the_provisioner_is_its_groups_and_replaces_only_a_socket() {
    let hub = Hub::start().await;
    let to = hub.member("east").await;
    let folder = tempfile::tempdir().unwrap();
    let socket = folder.path().join("hub.sock");
    let settings = || MachineSettings { to: to.clone(), provisioner: socket.clone(), listen: "127.0.0.1:0".parse().unwrap() };
    drop(Machine::bind(settings(), Lines::default().log()).await.unwrap());
    assert!(socket.exists(), "a run that was killed leaves it");
    let again = Machine::bind(settings(), Lines::default().log()).await.unwrap();
    assert_eq!(fs::metadata(&socket).unwrap().permissions().mode() & 0o777, 0o660);
    drop(again);
    fs::remove_file(&socket).unwrap();
    fs::write(&socket, "somebody's file").unwrap();
    assert!(Machine::bind(settings(), Lines::default().log()).await.err().unwrap().to_string().contains("is no socket"));
    assert_eq!(fs::read_to_string(&socket).unwrap(), "somebody's file");
}
