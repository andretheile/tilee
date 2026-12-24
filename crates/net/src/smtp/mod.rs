//! Mail, handed to one relay: always over TLS, always with a login, one message to one person for each
//! connection. It speaks no more of SMTP than that needs.
//!
//! - Nothing but the wish for TLS is ever said in plain. A relay that does not offer STARTTLS, or that sent
//!   something before TLS began, is left before the login: somebody in between could have written it.
//! - Each step has a time, and a reply has bounds, so that a relay can neither hold up nor fill the hub.

mod address;
mod message;
mod talk;

use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use tokio::time::{Instant, sleep_until, timeout};

use crate::connect::{Net, Unconnected, code_of};
pub use address::{MailAddress, Sender};
pub use message::Mail;
use talk::{Step, Talk};

/// How long a relay that was told goodbye may take to say it too.
const GOODBYE: Duration = Duration::from_secs(2);

/// When a connection to the relay turns to TLS.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RelayTls {
    /// After a first greeting in plain, on port 587 as a rule.
    StartTls,
    /// From the first byte, on port 465 as a rule.
    FromTheStart,
}

/// What the operator says of the relay.
#[derive(Clone, Debug)]
pub struct RelaySettings {
    pub host: String,
    pub port: u16,
    pub tls: RelayTls,
    pub user: String,
    /// Read for every connection, so that a new password needs no restart.
    pub password_file: PathBuf,
    pub from: Sender,
    /// The name that the hub gives itself.
    pub client_name: String,
}

/// What the relay said, for which a log has the code alone: its words may hold the address, and are for an
/// operator who typed that.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RelayAnswer {
    /// `250 2.0.0`, or the system's name for what went wrong when the relay said nothing.
    pub code: String,
    pub words: Vec<String>,
}

/// Whom a failure is about, and so what to do.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Against {
    /// It is not there, or does not let the hub in: no mail goes out.
    Relay,
    /// It did not take this mail now.
    Mail,
    /// It will never take a mail to this address.
    Recipient,
}

/// A mail that was not handed over, written as the step and its code.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{step} {}", .answer.code)]
pub struct MailFailure {
    pub step: &'static str,
    pub answer: RelayAnswer,
    pub against: Against,
}

/// The one relay that takes the mails.
pub struct Relay {
    settings: RelaySettings,
    net: Net,
    /// How long a mail took lately, from the login to the end.
    lately: Mutex<Option<Duration>>,
}

/// As an operator knows it.
impl fmt::Display for Relay {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let RelaySettings { host, port, tls, user, from, .. } = &self.settings;
        let tls = match tls {
            RelayTls::StartTls => "starttls",
            RelayTls::FromTheStart => "tls",
        };
        write!(f, "{host}:{port} ({tls}) as {user}, from {}", from.address)
    }
}

/// The file has no password that the hub can read: the system's name for why.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct NoPassword(&'static str);

impl Relay {
    /// Fails when there is no password now. One that is lost later is a failure of each mail.
    pub fn new(settings: RelaySettings, net: Net) -> Result<Self, NoPassword> {
        read_password(&settings.password_file)?;
        Ok(Self { settings, net, lately: Mutex::default() })
    }

    /// Whether the relay is there and lets the hub in. Nothing is sent.
    pub async fn check(&self) -> Result<(), MailFailure> {
        quit(self.log_in().await?).await;
        Ok(())
    }

    /// Hands a mail over. `may_have_it` is awaited before its end goes: from then on the relay may have the
    /// mail whatever comes of this call, also when it is dropped.
    pub async fn send(&self, mail: &Mail<'_>, may_have_it: impl Future<Output = ()>) -> Result<RelayAnswer, MailFailure> {
        let mut talk = self.log_in().await?;
        let since = Instant::now();
        talk.command(Step::Mail, &format!("MAIL FROM:<{}>", self.settings.from.address), &[250]).await?;
        talk.command(Step::Rcpt, &format!("RCPT TO:<{}>", mail.to), &[250, 251]).await?;
        talk.command(Step::Data, "DATA", &[354]).await?;
        let data = message::data(&self.settings.from, mail);
        may_have_it.await;
        let reply = talk.command(Step::Message, &data, &[250]).await?;
        quit(talk).await;
        let mut lately = self.lately.lock().unwrap_or_else(PoisonError::into_inner);
        *lately = Some(lately.map_or(since.elapsed(), |lately| lately.mul_f32(0.7) + since.elapsed().mul_f32(0.3)));
        Ok(reply.into())
    }

    /// Logs in and lets as much time go by as a mail takes. This is for a mail that is not to go, when nobody
    /// may tell by the mails behind it that it did not.
    pub async fn send_nothing(&self) -> Result<(), MailFailure> {
        let began = Instant::now();
        let talk = self.log_in().await?;
        let since = Instant::now();
        let lately = *self.lately.lock().unwrap_or_else(PoisonError::into_inner);
        quit(talk).await;
        sleep_until(since + lately.unwrap_or(since - began)).await;
        Ok(())
    }

    /// Connects, has the relay prove who it is, and logs in.
    async fn log_in(&self) -> Result<Talk, MailFailure> {
        let Self { settings: RelaySettings { host, port, tls, user, password_file, .. }, net, .. } = self;
        let password = read_password(password_file).map_err(|NoPassword(why)| Step::Auth.failed(format!("password_file_{why}")))?;
        let stream = self.in_time(Step::Connect, net.connect(host, *port, false)).await?;
        let mut talk = match tls {
            RelayTls::FromTheStart => {
                let mut talk = Talk::new(Box::new(self.in_time(Step::Tls, net.secure(host, stream)).await?), net.patience);
                talk.reply(Step::Greeting, &[220]).await?;
                talk
            }
            RelayTls::StartTls => {
                let mut plain = Talk::new(Box::new(stream), net.patience);
                plain.reply(Step::Greeting, &[220]).await?;
                if !self.hello(&mut plain).await?.iter().any(|offer| offer == "STARTTLS") {
                    return Err(Step::StartTls.failed("no_starttls"));
                }
                plain.command(Step::StartTls, "STARTTLS", &[220]).await?;
                let stream = plain.into_stream().ok_or_else(|| Step::StartTls.failed("data_before_tls"))?;
                Talk::new(Box::new(self.in_time(Step::Tls, net.secure(host, stream)).await?), net.patience)
            }
        };
        // What was offered in plain counts for nothing.
        let offers = self.hello(&mut talk).await?;
        // `AUTH PLAIN LOGIN`, which some old relays write with `=`.
        let methods: Vec<_> = offers.iter().filter_map(|offer| offer.strip_prefix("AUTH")?.strip_prefix([' ', '='])).flat_map(str::split_ascii_whitespace).collect();
        if methods.contains(&"PLAIN") {
            talk.command(Step::Auth, &format!("AUTH PLAIN {}", STANDARD.encode(format!("\0{user}\0{password}"))), &[235]).await?;
        } else if methods.contains(&"LOGIN") {
            talk.command(Step::Auth, "AUTH LOGIN", &[334]).await?;
            talk.command(Step::Auth, &STANDARD.encode(user), &[334]).await?;
            talk.command(Step::Auth, &STANDARD.encode(password), &[235]).await?;
        } else {
            return Err(Step::Auth.failed("no_auth_method"));
        }
        Ok(talk)
    }

    /// Says who the hub is, and hears what the relay offers, in upper case.
    async fn hello(&self, talk: &mut Talk) -> Result<Vec<String>, MailFailure> {
        let reply = talk.command(Step::Ehlo, &format!("EHLO {}", self.settings.client_name), &[250]).await?;
        Ok(reply.lines.iter().skip(1).map(|line| line[4..].trim().to_ascii_uppercase()).collect())
    }

    async fn in_time<T>(&self, step: Step, connecting: impl Future<Output = Result<T, Unconnected>>) -> Result<T, MailFailure> {
        let code = match timeout(self.net.patience, connecting).await {
            Ok(Ok(done)) => return Ok(done),
            Ok(Err(Unconnected::Refused(code) | Unconnected::Tls(code))) => code,
            // Only what a stranger names is judged, and the relay is the operator's.
            Ok(Err(Unconnected::NotPublic | Unconnected::Lookup)) => "ENOTFOUND",
            Err(_) => "ETIMEDOUT",
        };
        Err(step.failed(code))
    }
}

/// Ends a connection politely. A relay that does not answer that changes nothing.
async fn quit(mut talk: Talk) {
    let goodbye = async {
        talk.command(Step::Message, "QUIT", &[221]).await.ok();
        talk.close().await;
    };
    timeout(GOODBYE, goodbye).await.ok();
}

/// The text of a password's file, without one end of a line.
fn read_password(file: &Path) -> Result<String, NoPassword> {
    let text = std::fs::read_to_string(file).map_err(|error| NoPassword(code_of(&error)))?;
    let password = text.strip_suffix('\n').map_or(&text[..], |line| line.strip_suffix('\r').unwrap_or(line));
    if password.is_empty() { Err(NoPassword("empty")) } else { Ok(password.to_owned()) }
}
