//! The connection to the server that this computer gives its AI. This computer is the one that asks, always: it holds a line
//! on which the server says what is to be answered, and brings each answer in pieces (`tilee_rules::computer`).

use std::collections::HashMap;
use std::time::Duration;

use bytes::{Bytes, BytesMut};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use tilee_net::{Ask, Failure, Net, NotAnAuthority, Parts, StatusCode, Url, header};
use tilee_rules::computer::{ANSWERS, AUTHORITY, CONNECTS, Code, ComputerToken, Connected, Connects, Does, LEAVES, LINE, Line, Piece, Question, SPEAKS, Wants};
use tilee_rules::hash::Sha256;
use tokio::sync::{mpsc, watch};
use tokio::task::{AbortHandle, Id, JoinSet};
use tokio::time::{sleep, timeout};

use crate::engine::Asker;

/// The server answers a line within half a minute, and everything else at once.
const LINE_WITHIN: Duration = Duration::from_secs(60);
const WITHIN: Duration = Duration::from_secs(30);
/// All questions that may be there at once.
const WANTS: usize = 32 * 1024 * 1024;
const SAID: usize = 64 * 1024;
/// The words of a model that come within this time go together.
const TOGETHER: Duration = Duration::from_millis(80);
const PIECE: usize = 512 * 1024;
/// How often a piece is brought again that did not arrive, before the answer is given up.
const TRIES: u32 = 6;
/// The longest that is waited until the server is asked again.
const PAUSE: Duration = Duration::from_secs(30);

/// Why the server did not do what it was asked.
#[derive(Clone, Debug, thiserror::Error)]
pub enum NotDone {
    #[error("{0}")]
    Net(#[from] Failure),
    #[error("{said}")]
    Refused { status: StatusCode, code: String, said: String },
}

/// Why the connection is over for good.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Over {
    /// Somebody disconnected this computer on the page.
    Disconnected,
    /// The server needs another version of this program.
    OtherVersion,
}

/// What is worth a word to whoever looks at this computer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Tells {
    Connected,
    /// The server cannot be reached, and is asked again and again.
    Lost(String),
}

/// The server, for the computer that has this token.
#[derive(Clone)]
pub struct Hub {
    net: Net,
    origin: Url,
    token: ComputerToken,
}

/// The way to a server whose certificate comes from this authority, or from a public one.
pub fn net_of(authority: Option<&str>) -> Result<Net, NotAnAuthority> {
    Net::new(Parts { authorities: authority.iter().map(|file| file.as_bytes().to_vec()).collect(), ..Parts::default() })
}

/// The authority that signs the certificate of the server of this code, if that is its own. It comes unencrypted, and is known
/// by what the code says of it.
pub async fn authority_of(net: &Net, Code { origin, authority, .. }: &Code) -> Result<Option<String>, NoAuthority> {
    let Some(expected) = authority else { return Ok(None) };
    let mut url = address(origin)?;
    _ = url.set_scheme("http");
    _ = url.set_port(None);
    url.set_path(AUTHORITY);
    let file = net.ask_configured(Ask::get(url), WITHIN).await?.bytes(SAID).await?;
    if Sha256::of(&file) != *expected {
        return Err(NoAuthority::Another);
    }
    String::from_utf8(file.to_vec()).map(Some).map_err(|_| NoAuthority::Another)
}

#[derive(Debug, thiserror::Error)]
pub enum NoAuthority {
    #[error("{0}")]
    Net(#[from] Failure),
    #[error("its certificate is not the one that the code names. Get a new code")]
    Another,
}

impl Hub {
    pub fn new(net: &Net, origin: &str, token: ComputerToken) -> Result<Self, Failure> {
        Ok(Self { net: net.clone(), origin: address(origin)?, token })
    }

    /// Comes with a code, and gets the token by which the server knows this computer from now on. With the token `was` that it
    /// had there until now it is the same one still, for the same people.
    pub async fn connect(net: &Net, Code { origin, secret, .. }: &Code, name: &str, was: Option<ComputerToken>) -> Result<ComputerToken, NotDone> {
        let connects = Connects { secret: secret.clone(), name: name.to_owned(), was, speaks: SPEAKS };
        let mut url = address(origin)?;
        url.set_path(CONNECTS);
        let Connected { token } = asks(net, Ask::post(url, "application/json", written(&connects)), WITHIN, SAID).await?;
        Ok(token)
    }

    /// Says that this computer is the server's no longer.
    pub async fn leaves(&self) -> Result<(), NotDone> {
        send(&self.net, self.post(LEAVES, Bytes::new()), WITHIN, SAID).await.map(drop)
    }

    /// Holds the line until the connection is over. `does` says what this computer does, and `asker` who answers, while
    /// somebody can.
    pub async fn hold(&self, mut does: watch::Receiver<Does>, asker: watch::Receiver<Option<Asker>>, mut tells: impl FnMut(Tells)) -> Over {
        let mut answering = JoinSet::new();
        let mut answers: HashMap<String, AbortHandle> = HashMap::new();
        let (mut failed, mut is_connected) = (0_u32, false);
        loop {
            let says = Line { does: does.borrow_and_update().clone(), answers: answers.keys().cloned().collect(), comes: !is_connected, speaks: SPEAKS };
            let line = self.line(says);
            tokio::pin!(line);
            let wants = loop {
                tokio::select! {
                    wants = &mut line => break Some(wants),
                    // It says so at once, with a line of its own.
                    changed = does.changed() => {
                        if changed.is_ok() {
                            break None;
                        }
                        // Nobody says anything any more, but what was said still holds.
                        break Some((&mut line).await);
                    }
                    Some(done) = answering.join_next_with_id() => {
                        let id: Id = done.map_or_else(|error| error.id(), |(id, ())| id);
                        answers.retain(|_, handle| handle.id() != id);
                    }
                }
            };
            match wants {
                None => {}
                Some(Ok(Wants { asked, over })) => {
                    failed = 0;
                    if !is_connected {
                        is_connected = true;
                        tells(Tells::Connected);
                    }
                    for id in over {
                        // The model stops, too, as nobody reads what it says.
                        answers.remove(&id).into_iter().for_each(|handle| handle.abort());
                    }
                    for Question { id, body } in asked {
                        let (hub, asker, of) = (self.clone(), asker.borrow().clone(), id.clone());
                        answers.entry(id).or_insert_with(|| answering.spawn(async move { hub.answers(&of, asker, body.get().to_owned()).await }));
                    }
                }
                Some(Err(NotDone::Refused { code, .. })) if code == "invalid_token" => return Over::Disconnected,
                Some(Err(NotDone::Refused { code, .. })) if code == "other_version" => return Over::OtherVersion,
                Some(Err(why)) => {
                    failed += 1;
                    // One that is started anew is away for some seconds, which is nothing to worry about.
                    if is_connected && failed == 4 || !is_connected && failed == 1 {
                        is_connected = false;
                        tells(Tells::Lost(why.to_string()));
                    }
                    sleep(Duration::from_secs(1 << (failed - 1).min(5)).min(PAUSE)).await;
                }
            }
        }
    }

    async fn line(&self, says: Line) -> Result<Wants, NotDone> {
        asks(&self.net, self.post(LINE, written(&says)), LINE_WITHIN, WANTS).await
    }

    /// Answers one question, as far as somebody waits for it.
    async fn answers(&self, id: &str, asker: Option<Asker>, body: String) {
        let answer = match asker {
            Some(asker) => asker.ask(body).await.ok(),
            None => None,
        };
        let Some(mut answer) = answer else {
            // As the engine says it itself while it loads the model.
            _ = self.brings(id, Piece { at: 0, status: 503, events: false, last: true }, Bytes::new()).await;
            return;
        };
        let events = answer.header(header::CONTENT_TYPE).is_some_and(|kind| kind.starts_with("text/event-stream"));
        let mut piece = Piece { at: 0, status: answer.status.as_u16(), events, last: false };
        // The model goes on while a piece is on its way.
        let (to, mut comes) = mpsc::channel(256);
        let reads = async move {
            loop {
                let next = answer.piece().await;
                let is_last = !matches!(next, Ok(Some(_)));
                if to.send(next).await.is_err() || is_last {
                    return;
                }
            }
        };
        // Once this is over nobody reads the answer any more, and the engine stops.
        let brings = async move {
            while !piece.last {
                let mut all = BytesMut::new();
                let mut next = comes.recv().await;
                loop {
                    match next {
                        Some(Ok(Some(bytes))) => all.extend_from_slice(&bytes),
                        Some(Ok(None)) => {
                            piece.last = true;
                            break;
                        }
                        // The engine broke off. The server hears it as this question is answered by nobody any more.
                        Some(Err(_)) | None => return,
                    }
                    if all.len() >= PIECE {
                        break;
                    }
                    match comes.try_recv() {
                        Ok(more) => next = Some(more),
                        Err(_) => break,
                    }
                }
                if self.brings(id, piece, all.freeze()).await.is_err() {
                    return;
                }
                piece.at += 1;
                sleep(TOGETHER).await;
            }
        };
        tokio::join!(reads, brings);
    }

    /// Brings a piece, again when it may not have arrived: the server takes each once.
    async fn brings(&self, id: &str, piece: Piece, body: Bytes) -> Result<(), NotDone> {
        let Piece { at, status, events, last } = piece;
        let mut failed = 0;
        loop {
            let mut ask = self.post(&format!("{ANSWERS}/{id}"), body.clone());
            ask.url.set_query(Some(&format!("at={at}&status={status}&events={events}&last={last}")));
            match send(&self.net, ask, WITHIN, SAID).await {
                Ok(_) => return Ok(()),
                Err(NotDone::Refused { status, .. }) if status.is_client_error() && status != StatusCode::TOO_MANY_REQUESTS => {
                    return Err(NotDone::Refused { status, code: String::new(), said: String::new() });
                }
                Err(why) if failed == TRIES => return Err(why),
                Err(_) => failed += 1,
            }
            sleep(Duration::from_millis(250 << failed)).await;
        }
    }

    fn post(&self, path: &str, body: impl Into<Bytes>) -> Ask {
        let mut url = self.origin.clone();
        url.set_path(path);
        let mut ask = Ask::post(url, "application/json", body);
        if let Ok(token) = format!("Bearer {}", &*self.token).try_into() {
            ask.headers.insert(header::AUTHORIZATION, token);
        }
        ask
    }
}

fn address(origin: &str) -> Result<Url, Failure> {
    origin.parse().map_err(|_| Failure::Address { at: origin.to_owned(), problem: "it is no address" })
}

fn written(what: &impl Serialize) -> Vec<u8> {
    serde_json::to_vec(what).expect("it has only what JSON has")
}

async fn asks<T: DeserializeOwned>(net: &Net, ask: Ask, within: Duration, most: usize) -> Result<T, NotDone> {
    let host = ask.url.host_str().unwrap_or_default().to_owned();
    let said = send(net, ask, within, most).await?;
    // Something in front of the server answered in its place, such as the page of a network that wants a sign-in.
    serde_json::from_slice(&said).map_err(|_| Failure::NotHttp(host).into())
}

async fn send(net: &Net, ask: Ask, within: Duration, most: usize) -> Result<Bytes, NotDone> {
    let limit = Failure::Timeout { host: ask.url.host_str().unwrap_or_default().to_owned(), within };
    let exchange = async {
        // The person chose this server, wherever it is, by its code.
        let answer = net.ask_configured(ask, within).await?;
        let (status, host) = (answer.status, answer.host().to_owned());
        let said = answer.bytes(most).await?;
        if status.is_success() {
            return Ok(said);
        }
        let error = &serde_json::from_slice::<Value>(&said).unwrap_or_default()["error"];
        match (error["code"].as_str(), error["message"].as_str()) {
            (Some(code), Some(said)) => Err(NotDone::Refused { status, code: code.to_owned(), said: said.to_owned() }),
            _ => Err(Failure::Status { host, status }.into()),
        }
    };
    timeout(within, exchange).await.unwrap_or(Err(limit.into()))
}
