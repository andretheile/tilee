use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use tokio::io::{AsyncBufRead, AsyncBufReadExt as _, AsyncWrite, AsyncWriteExt as _, BufReader};
use tokio::net::TcpListener;
use tokio::sync::watch;
use tokio::task::JoinSet;
use tokio::time::sleep;
use tokio_rustls::TlsAcceptor;

use crate::Certificate;

pub const RELAY_USER: &str = "relay-user@example.org";
pub const RELAY_PASSWORD: &str = "stand-in relay password";

/// One way in which a relay fails.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fault {
    /// Greets with 554.
    Greeting,
    /// Closes right after its greeting.
    Close,
    /// Never says anything.
    Silence,
    /// Greets with a line that never ends.
    Endless,
    /// Does not offer STARTTLS.
    NoStartTls,
    /// Refuses STARTTLS.
    StartTls,
    /// Somebody in between adds a reply in plain to the one that begins TLS.
    Injected,
    /// Refuses the login.
    Auth,
    /// Offers no way to log in that the hub knows.
    NoAuth,
    Mail,
    /// Refuses the recipient for good.
    Rcpt,
    RcptLater,
    Message,
    MessageLater,
    /// Takes the message and never says so.
    MessageSilence,
}

/// A mail as the relay took it.
#[derive(Clone, Debug)]
pub struct Received {
    pub from: String,
    pub to: String,
    /// How the hub logged in, and the name it gave itself.
    pub method: &'static str,
    pub client_name: String,
    /// The headers by their names in lower case, as they were written.
    pub headers: HashMap<String, String>,
    pub subject: String,
    pub text: String,
    /// The message as it arrived, without the dots that were doubled.
    pub raw: String,
}

#[derive(Default)]
struct State {
    fault: Option<Fault>,
    /// For the next one alone.
    next_fault: Option<Fault>,
    /// How long it thinks about a mail.
    pause: Duration,
    mails: Vec<Received>,
    connections: usize,
    /// Those there are now, and the most there were.
    open: (usize, usize),
    logins: usize,
    logins_in_plain: usize,
}

/// A mail relay that takes the hub's mails, decodes and keeps them, and fails as it is told.
pub struct RelayStandIn {
    pub address: SocketAddr,
    state: Arc<Mutex<State>>,
    taken: watch::Receiver<usize>,
    _serving: JoinSet<()>,
}

/// What a connection needs of its relay.
#[derive(Clone)]
struct Shared {
    state: Arc<Mutex<State>>,
    taken: watch::Sender<usize>,
    acceptor: TlsAcceptor,
    methods: &'static str,
}

fn locked(state: &Mutex<State>) -> MutexGuard<'_, State> {
    state.lock().unwrap_or_else(PoisonError::into_inner)
}

impl RelayStandIn {
    /// As on port 587: in plain until STARTTLS.
    pub async fn start(certificate: &Certificate) -> Self {
        Self::serving(certificate, false, "PLAIN LOGIN").await
    }

    /// As on port 465: TLS from the first byte.
    pub async fn start_with_tls(certificate: &Certificate) -> Self {
        Self::serving(certificate, true, "PLAIN LOGIN").await
    }

    /// One that knows AUTH LOGIN alone.
    pub async fn start_with_login(certificate: &Certificate) -> Self {
        Self::serving(certificate, false, "LOGIN").await
    }

    async fn serving(certificate: &Certificate, tls: bool, methods: &'static str) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let state = Arc::<Mutex<State>>::default();
        let (sender, taken) = watch::channel(0);
        let shared = Shared { state: state.clone(), taken: sender, acceptor: certificate.acceptor(), methods };
        let mut serving = JoinSet::new();
        serving.spawn(async move {
            let mut connections = JoinSet::new();
            while let Ok((stream, _)) = listener.accept().await {
                let shared = shared.clone();
                connections.spawn(async move {
                    let fault = {
                        let mut state = locked(&shared.state);
                        state.connections += 1;
                        state.open.0 += 1;
                        state.open.1 = state.open.1.max(state.open.0);
                        state.next_fault.take().or(state.fault)
                    };
                    let talk = async {
                        let mut plain = BufReader::new(stream);
                        if !tls {
                            greet(&mut plain, fault).await?;
                            converse(&mut plain, &shared, fault, false).await?;
                        }
                        let mut secure = BufReader::new(shared.acceptor.accept(plain).await.ok()?);
                        if tls {
                            greet(&mut secure, fault).await?;
                        }
                        converse(&mut secure, &shared, fault, true).await
                    };
                    talk.await;
                    locked(&shared.state).open.0 -= 1;
                });
            }
        });
        Self { address, state, taken, _serving: serving }
    }

    /// From now on every connection fails like this, or none.
    pub fn fail(&self, fault: impl Into<Option<Fault>>) {
        locked(&self.state).fault = fault.into();
    }

    /// Only the next connection fails like this.
    pub fn fail_once(&self, fault: Fault) {
        locked(&self.state).next_fault = Some(fault);
    }

    /// From now on it takes this long for every mail.
    pub fn slow(&self, pause: Duration) {
        locked(&self.state).pause = pause;
    }

    pub fn mails(&self) -> Vec<Received> {
        locked(&self.state).mails.clone()
    }

    /// The mails once there are this many. A test that waits in vain ends by its own time limit.
    pub async fn mails_once(&self, count: usize) -> Vec<Received> {
        let mut taken = self.taken.clone();
        taken.wait_for(|taken| *taken >= count).await.expect("the relay serves as long as it is there");
        self.mails()
    }

    pub fn connections(&self) -> usize {
        locked(&self.state).connections
    }

    /// How many there were at the same time, at most.
    pub fn most_at_once(&self) -> usize {
        locked(&self.state).open.1
    }

    pub fn logins(&self) -> usize {
        locked(&self.state).logins
    }

    /// Logins that were tried where anybody could read them.
    pub fn logins_in_plain(&self) -> usize {
        locked(&self.state).logins_in_plain
    }
}

/// Speaks with the hub until the connection ends, for which it gives `None`, or until TLS is to begin.
async fn converse(stream: &mut (impl AsyncBufRead + AsyncWrite + Unpin), shared: &Shared, fault: Option<Fault>, secure: bool) -> Option<()> {
    let is = |other| fault == Some(other);
    let mut client_name = String::new();
    let mut method = None;
    let (mut from, mut to) = (String::new(), String::new());
    loop {
        let line = line(stream).await?;
        let (verb, rest) = line.split_once(' ').unwrap_or((&line, ""));
        let answer = match verb {
            "EHLO" => {
                client_name = rest.to_owned();
                let tls = if secure || is(Fault::NoStartTls) { "" } else { "250-STARTTLS\r\n" };
                let methods = if is(Fault::NoAuth) { "CRAM-MD5" } else { shared.methods };
                format!("250-stand-in.example.org\r\n{tls}250-AUTH {methods}\r\n250 8BITMIME")
            }
            "STARTTLS" if is(Fault::StartTls) => "454 4.7.0 TLS not available".into(),
            "STARTTLS" if !secure => {
                let more = if is(Fault::Injected) { "250 injected before TLS\r\n" } else { "" };
                say(stream, &format!("220 2.0.0 Ready to start TLS\r\n{more}")).await?;
                return Some(());
            }
            "AUTH" => {
                let (how, user, password) = match rest.split_once(' ') {
                    Some(("PLAIN", login)) => {
                        let login = decoded(login)?;
                        let mut parts = login.split('\0').skip(1);
                        ("PLAIN", parts.next()?.to_owned(), parts.next()?.to_owned())
                    }
                    _ => {
                        say(stream, "334 VXNlcm5hbWU6\r\n").await?;
                        let user = decoded(&self::line(stream).await?)?;
                        say(stream, "334 UGFzc3dvcmQ6\r\n").await?;
                        ("LOGIN", user, decoded(&self::line(stream).await?)?)
                    }
                };
                let mut state = locked(&shared.state);
                state.logins_in_plain += usize::from(!secure);
                if is(Fault::Auth) || (&user[..], &password[..]) != (RELAY_USER, RELAY_PASSWORD) {
                    "535 5.7.8 Authentication credentials invalid".into()
                } else {
                    state.logins += 1;
                    method = Some(how);
                    "235 2.7.0 Authentication successful".into()
                }
            }
            "MAIL" if method.is_none() => "530 5.7.0 Authentication required".into(),
            "MAIL" if is(Fault::Mail) => "550 5.7.1 Sender not allowed".into(),
            "MAIL" => {
                from = address(rest)?;
                "250 2.1.0 Ok".into()
            }
            "RCPT" if is(Fault::Rcpt) => format!("550 5.1.1 <{}>: Recipient address rejected", address(rest)?),
            "RCPT" if is(Fault::RcptLater) => "450 4.2.1 Mailbox busy, try later".into(),
            "RCPT" => {
                to = address(rest)?;
                "250 2.1.5 Ok".into()
            }
            "DATA" => {
                say(stream, "354 End data with <CR><LF>.<CR><LF>\r\n").await?;
                let raw = message(stream).await?;
                let pause = locked(&shared.state).pause;
                sleep(pause).await;
                match fault {
                    Some(Fault::Message) => "554 5.7.1 Message refused".into(),
                    Some(Fault::MessageLater) => "451 4.3.0 Try again later".into(),
                    _ => {
                        let mail = received(raw, &from, &to, method?, &client_name)?;
                        let mut state = locked(&shared.state);
                        state.mails.push(mail);
                        shared.taken.send_replace(state.mails.len());
                        "250 2.0.0 Ok: queued as 4F1A".into()
                    }
                }
            }
            "QUIT" => {
                say(stream, "221 2.0.0 Bye\r\n").await?;
                stream.shutdown().await.ok();
                return None;
            }
            _ => "502 5.5.2 Command not recognised".to_owned(),
        };
        if verb == "DATA" && is(Fault::MessageSilence) {
            std::future::pending::<()>().await;
        }
        say(stream, &format!("{answer}\r\n")).await?;
    }
}

/// How a connection begins. `None` when it goes no further.
async fn greet(stream: &mut (impl AsyncWrite + Unpin), fault: Option<Fault>) -> Option<()> {
    match fault {
        Some(Fault::Silence) => std::future::pending().await,
        Some(Fault::Greeting) => {
            say(stream, "554 5.3.2 Service not available\r\n").await?;
            None
        }
        Some(Fault::Endless) => loop {
            say(stream, &"220 ".repeat(200)).await?;
        },
        Some(Fault::Close) => {
            say(stream, "220 stand-in.example.org ESMTP\r\n").await?;
            None
        }
        _ => say(stream, "220 stand-in.example.org ESMTP\r\n").await,
    }
}

async fn say(stream: &mut (impl AsyncWrite + Unpin), text: &str) -> Option<()> {
    stream.write_all(text.as_bytes()).await.ok()?;
    stream.flush().await.ok()
}

async fn line(stream: &mut (impl AsyncBufRead + Unpin)) -> Option<String> {
    let mut line = String::new();
    stream.read_line(&mut line).await.ok()?;
    line.strip_suffix("\r\n").map(str::to_owned)
}

/// The lines up to the one that is only a dot.
async fn message(stream: &mut (impl AsyncBufRead + Unpin)) -> Option<String> {
    let mut raw = String::new();
    loop {
        let line = line(stream).await?;
        if line == "." {
            return Some(raw);
        }
        raw += line.strip_prefix('.').unwrap_or(&line);
        raw += "\r\n";
    }
}

fn address(rest: &str) -> Option<String> {
    Some(rest.split_once('<')?.1.split_once('>')?.0.to_owned())
}

fn decoded(base64: &str) -> Option<String> {
    String::from_utf8(STANDARD.decode(base64).ok()?).ok()
}

fn received(raw: String, from: &str, to: &str, method: &'static str, client_name: &str) -> Option<Received> {
    let (head, body) = raw.split_once("\r\n\r\n")?;
    // A line that begins with a space goes on with the header before it.
    let head = head.replace("\r\n ", "");
    let headers: HashMap<_, _> = head.split("\r\n").filter_map(|line| line.split_once(": ")).map(|(name, value)| (name.to_ascii_lowercase(), value.to_owned())).collect();
    let subject = decoded_words(headers.get("subject")?)?;
    // The break before the dot that ends the mail is not the text's.
    let text = decoded_text(body.strip_suffix("\r\n")?)?;
    Some(Received { from: from.to_owned(), to: to.to_owned(), method, client_name: client_name.to_owned(), subject, text, headers, raw: raw.clone() })
}

/// A header made of encoded words (RFC 2047) alone, or of none.
fn decoded_words(text: &str) -> Option<String> {
    if !text.starts_with("=?UTF-8?B?") {
        return Some(text.to_owned());
    }
    text.split("=?UTF-8?B?").skip(1).map(|word| decoded(word.strip_suffix("?=")?)).collect()
}

/// Quoted-printable (RFC 2045), read back.
fn decoded_text(body: &str) -> Option<String> {
    let body = body.replace("=\r\n", "").replace("\r\n", "\n");
    let mut parts = body.split('=');
    let mut bytes = parts.next()?.as_bytes().to_vec();
    for part in parts {
        bytes.push(u8::from_str_radix(part.get(..2)?, 16).ok()?);
        bytes.extend_from_slice(&part.as_bytes()[2..]);
    }
    String::from_utf8(bytes).ok()
}
