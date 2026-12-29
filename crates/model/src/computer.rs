//! The computer that has the model, where no program of the operator's does: mostly one at home, with a graphics card, that
//! an administrator connected with a code from the page. Nothing there can be reached from here. It asks what it is to do
//! on a line that is answered once there is something ([`Computer::line`]), and brings its answers in pieces, each with a
//! request of its own: whatever stands in front of a hub passes that on, where it may keep an answer that is still being
//! sent until it is whole.
//!
//! Its program is `tilee-ai` (`crates/ai`), and what the two say to each other is `tilee_rules::computer`.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::Duration;

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, header};
use axum::response::Json;
use axum::routing::post;
use bytes::Bytes;
use schemars::JsonSchema;
use serde::Serialize;
use serde_json::value::RawValue;
use tilee_kit::secrets::{hash, is_same, random, random_secret};
use tilee_kit::settings::Wrong;
use tilee_kit::{Answer, Everyone, Kit, Refusal, Routes, Sent, Time, Who, bearer};
use tilee_net::StatusCode;
use tilee_rules::computer::{ANSWERS, CONNECTS, Code, ComputerToken, Connected, Connects, Does, LEAVES, LINE, Line, Piece, Question, SPEAKS, Wants};
use tilee_rules::text::line;
use tokio::sync::{Mutex as Place, Notify, mpsc};
use tokio::time::{Instant, timeout, timeout_at};

use crate::offer::{Offer, Stands, is_other_for_all};
use crate::store::{self, Has, Serves};
use crate::{WITHIN, away};

/// How long a code can be used: for as long as it takes to go to the computer, not for whoever finds it later.
const CODE: Duration = Duration::from_secs(60 * 60);
/// A line without anything to say is answered after so long, before a proxy gives it up.
const QUIET: Duration = Duration::from_secs(25);
/// A computer that has no line for so long is not there: it is switched off, asleep or without a network.
const AWAY: Duration = Duration::from_secs(15);
/// How often whoever waits for a piece looks whether the computer is still there.
const LOOKS: Duration = Duration::from_secs(1);
const SAYS: usize = 64 * 1024;
/// What a computer sends of an answer at once, at most, and how many such pieces wait for an agent that is slow to read.
const PIECE: usize = 1024 * 1024;
const PIECES: usize = 8;
const NAME: usize = 60;

/// News: something about the computer is not as it was. The administrators' pages show it.
#[derive(Clone, Debug)]
pub struct ComputerChanged;

/// The computer as administrators see it.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[schemars(rename = "ModelComputer")]
pub struct Shown {
    /// What it is called.
    pub name: String,
    /// When it was connected with a code.
    #[schemars(with = "String")]
    pub since: Time,
    /// It is switched on and connected.
    pub there: bool,
    /// What it said last. Nothing before it said anything since the hub was started.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub does: Option<Does>,
}

/// What a computer is connected with.
#[derive(Debug, Serialize, JsonSchema)]
#[schemars(rename = "ModelComputerCode")]
pub struct Expected {
    pub code: String,
    /// Until when it can be used.
    #[schemars(with = "String")]
    pub until: Time,
}

/// A copy of it is the same one.
#[derive(Clone)]
pub struct Computer(Arc<Inner>);

struct Inner {
    kit: Arc<Kit>,
    now: Mutex<Now>,
    /// Told when a line may have something to say.
    changed: Notify,
}

#[derive(Default)]
struct Now {
    /// As it is kept.
    has: Option<Has>,
    does: Option<Does>,
    /// The number of the newest line. One before it is of no use any more, even if it still seems to stand.
    line: u64,
    is_open: bool,
    /// When the last one ended.
    heard: Option<Instant>,
    /// What waits for an answer or is being answered, the oldest first.
    asked: Vec<Waits>,
    /// The server's AI as everybody who has it was last told that it is.
    told: Option<Offer>,
}

impl Now {
    /// The server's AI, where a computer that is there or not has it.
    fn offer(&self, is_there: bool) -> Option<Offer> {
        let Serves { model, context } = self.has.as_ref()?.serves.clone()?;
        let stands = match (context, is_there) {
            (None, _) => Stands::Comes,
            (Some(_), true) => Stands::There,
            (Some(_), false) => Stands::Away,
        };
        Some(Offer { model, stands })
    }
}

struct Waits {
    id: String,
    body: Box<RawValue>,
    /// The computer brought its last piece.
    is_over: bool,
    /// It brought the first one.
    has_begun: bool,
    taking: Arc<Place<Taking>>,
}

struct Taking {
    /// How many pieces came.
    next: u32,
    to: mpsc::Sender<(Piece, Bytes)>,
}

impl Computer {
    /// As it was when the hub was last there. What it had is known before the first workspace asks.
    pub(crate) fn open(kit: &Arc<Kit>) -> Result<Self, Wrong> {
        let look = kit.look_at_all(|everyone| Ok(store::now(everyone)?));
        // Nothing goes on yet that this could hold up.
        let has = thread::scope(|scope| scope.spawn(|| look.wait()).join()).unwrap_or_else(|_| Err(Refusal::impossible("a thread panicked")));
        let has = has.map_err(|error| Wrong(format!("what is kept of the computer with the model cannot be read: {error}")))?;
        let mut now = Now { has, ..Now::default() };
        now.told = now.offer(false);
        kit.offers_if("serverAi", now.told.is_some());
        Ok(Self(Arc::new(Inner { kit: Arc::clone(kit), now: Mutex::new(now), changed: Notify::new() })))
    }

    /// The model that it has, also while it is switched off.
    pub(crate) fn serves(&self) -> Option<Serves> {
        self.now().has.as_ref()?.serves.clone()
    }

    pub(crate) fn offer(&self) -> Option<Offer> {
        let now = self.now();
        now.offer(self.is_there(&now))
    }

    /// As administrators see it, if there is one.
    #[must_use]
    pub fn shown(&self) -> Option<Shown> {
        let now = self.now();
        let has = now.has.as_ref()?;
        Some(Shown { name: has.name.clone(), since: has.since, there: self.is_there(&now), does: now.does.clone() })
    }

    /// Makes a code for a computer, which takes the place of the one that there is once it comes with that.
    pub fn expects(&self, everyone: &Everyone<'_>, by: &str) -> Answer<Expected> {
        expects(&self.0.kit, everyone, Some(by))
    }

    /// Has the computer be the server's no longer.
    pub fn leaves(&self, everyone: &Everyone<'_>) -> Answer<()> {
        store::leaves(everyone)?;
        let this = self.clone();
        everyone.after(move || this.is_now(None));
        Ok(())
    }

    pub(crate) fn routes(&self) -> Routes {
        Routes::new()
            .at(CONNECTS, Who::STRANGE_SERVICE, post(connects).with_state(self.clone()))
            .at(LINE, Who::SERVICE, post(holds_line).with_state(self.clone()))
            .at(&format!("{ANSWERS}/{{id}}"), Who::SERVICE, post(brings).with_state(self.clone()))
            .at(LEAVES, Who::SERVICE, post(leaves).with_state(self.clone()))
    }

    /// Has it answer this. The answer begins with its first piece.
    pub(crate) async fn asks(&self, body: Vec<u8>) -> Answer<Told> {
        let body = String::from_utf8(body).ok().and_then(|body| RawValue::from_string(body).ok()).ok_or_else(|| Refusal::impossible("what is asked is no JSON"))?;
        let (to, comes) = mpsc::channel(PIECES);
        let id = random::<9>();
        {
            let mut now = self.now();
            if !self.is_there(&now) {
                return Err(off());
            }
            if !matches!(now.does, Some(Does::Serving { .. })) {
                return Err(away());
            }
            now.asked.push(Waits { id: id.clone(), body, is_over: false, has_begun: false, taking: Arc::new(Place::new(Taking { next: 0, to })) });
        }
        self.0.changed.notify_waiters();
        let mut told =
            Told { status: StatusCode::OK, is_events: false, next: None, is_over: false, comes, until: Instant::now() + WITHIN, asked: Asked { computer: self.clone(), id } };
        let (piece, bytes) = told.comes().await.ok_or_else(off)?;
        // A program that answers with no status that there is does not answer.
        told.status = StatusCode::from_u16(piece.status).unwrap_or(StatusCode::BAD_GATEWAY);
        (told.is_events, told.is_over, told.next) = (piece.events, piece.last, Some(bytes));
        Ok(told)
    }

    fn now(&self) -> MutexGuard<'_, Now> {
        self.0.now.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn wait(&self, name: &str, real: Duration) -> Duration {
        self.0.kit.tuning.wait(name, real)
    }

    fn is_there(&self, now: &Now) -> bool {
        now.is_open || now.heard.is_some_and(|heard| heard.elapsed() < self.wait("computerAway", AWAY))
    }

    /// Another computer is the server's now, or none.
    fn is_now(&self, has: Option<Has>) {
        {
            let mut now = self.now();
            // Whoever waits for the one before hears that it broke off, and its line ends.
            (now.does, now.heard, now.is_open) = (None, None, false);
            now.asked.clear();
            now.line += 1;
            now.has = has;
        }
        self.0.changed.notify_waiters();
        self.tells();
    }

    /// Something is not as it was. The accounts hear of it only where the server's AI is another one for them by that.
    fn tells(&self) {
        let (is_other, is_any) = {
            let mut now = self.now();
            let offer = now.offer(self.is_there(&now));
            let before = std::mem::replace(&mut now.told, offer.clone());
            (before != offer, offer.is_some())
        };
        self.0.kit.tell(&ComputerChanged);
        if is_other {
            // Whoever is not signed in may know that this server has an AI, as of one that its operator set up.
            self.0.kit.offers_if("serverAi", is_any);
            is_other_for_all(&self.0.kit);
        }
    }

    /// Who comes with this token is the computer, or is refused.
    fn knows(&self, headers: &HeaderMap) -> Answer<String> {
        let token = headers.get(header::AUTHORIZATION).and_then(|sent| bearer(sent.to_str().ok()?)).map(hash);
        token.filter(|token| self.now().has.as_ref().is_some_and(|has| is_same(&has.token, token))).ok_or_else(no_longer)
    }

    async fn connects(&self, Connects { secret, name, speaks }: Connects) -> Answer<Connected> {
        understands(speaks)?;
        let name = Some(line(&name, NAME)).filter(|name| !name.is_empty()).unwrap_or_else(|| "?".to_owned());
        let token = format!("{}{}", ComputerToken::PREFIX, random_secret());
        let (this, hashed) = (self.clone(), hash(&token));
        let change = self.0.kit.change_all(move |everyone| {
            let came = store::takes(everyone, &hash(&secret), &hashed, &name)?;
            let came = came.ok_or_else(|| Refusal::forbidden("invalid_code", "this code was used already, or is older than an hour: get a new one on the page"))?;
            // At first only whoever connected it uses it: a server may have people whom its owner hardly knows.
            // Whoever runs the server itself set it up for everyone there.
            if let Some(by) = came.made_by.filter(|_| came.is_first) {
                everyone.set_model_for_chosen(true)?;
                _ = everyone.give_model(&by, true)?;
            }
            // What the one before had is offered until this one says what it has.
            let has = store::now(everyone)?;
            everyone.after(move || this.is_now(has));
            Ok(())
        });
        change.await?;
        Ok(Connected { token: token.try_into().map_err(|_| Refusal::impossible("a token that no computer would take"))? })
    }

    /// The computer says what it does, and hears what it is to do once there is something.
    async fn line(&self, token: String, Line { does, answers, comes, speaks }: Line) -> Answer<Wants> {
        understands(speaks)?;
        self.has(&token, &does).await?;
        let until = Instant::now() + self.wait("computerLine", QUIET);
        let open = self.opens(&token, does, &answers)?;
        loop {
            let changed = self.0.changed.notified();
            tokio::pin!(changed);
            changed.as_mut().enable();
            {
                let now = self.now();
                if now.has.as_ref().is_none_or(|has| has.token != token) {
                    return Err(no_longer());
                }
                if now.line != open.line {
                    return Ok(Wants::default());
                }
                let is_asked = |id: &String| now.asked.iter().any(|waits| waits.id == *id && !waits.is_over);
                let wants = Wants {
                    asked: now
                        .asked
                        .iter()
                        .filter(|waits| !waits.is_over && !answers.contains(&waits.id))
                        .map(|waits| Question { id: waits.id.clone(), body: waits.body.clone() })
                        .collect(),
                    over: answers.iter().filter(|id| !is_asked(id)).cloned().collect(),
                };
                if comes || !wants.asked.is_empty() || !wants.over.is_empty() {
                    return Ok(wants);
                }
            }
            if timeout_at(until, changed).await.is_err() {
                return Ok(Wants::default());
            }
        }
    }

    /// Keeps which model the computer has, if that is another one than before. The first one counts from when it begins to get
    /// it, so that people can choose the server's AI before it answers.
    async fn has(&self, token: &str, does: &Does) -> Answer<()> {
        let kept = self.serves();
        let serves = match does {
            Does::Serving { model, context } => Serves { model: model.clone(), context: Some(*context) },
            _ if kept.as_ref().is_some_and(|serves| serves.context.is_some()) => return Ok(()),
            Does::Fetching { model, .. } | Does::Starting { model } | Does::Failing { model, .. } => Serves { model: model.clone(), context: None },
        };
        if kept.as_ref() == Some(&serves) {
            return Ok(());
        }
        let (this, token) = (self.clone(), token.to_owned());
        let change = self.0.kit.change_all(move |everyone| {
            // Another one may have taken its place meanwhile.
            if store::now(everyone)?.is_none_or(|has| has.token != token) {
                return Err(no_longer());
            }
            store::serves(everyone, &serves)?;
            everyone.after(move || {
                if let Some(has) = &mut this.now().has {
                    has.serves = Some(serves);
                }
                this.tells();
            });
            Ok(())
        });
        change.await
    }

    /// The newest line is open from now on.
    fn opens(&self, token: &str, does: Does, answers: &[String]) -> Answer<Open> {
        let (line, is_other) = {
            let mut now = self.now();
            if now.has.as_ref().is_none_or(|has| has.token != token) {
                return Err(no_longer());
            }
            let is_other = !self.is_there(&now) || now.does.as_ref() != Some(&does);
            (now.does, now.is_open) = (Some(does), true);
            now.line += 1;
            // Its program was started again in the middle of an answer, and knows nothing of that any more.
            now.asked.retain(|waits| !waits.has_begun || waits.is_over || answers.contains(&waits.id));
            (now.line, is_other)
        };
        self.0.changed.notify_waiters();
        if is_other {
            self.tells();
        }
        Ok(Open { computer: self.clone(), line })
    }

    /// The computer brings a piece of an answer.
    async fn takes(&self, id: &str, piece: Piece, bytes: Bytes) -> Answer<()> {
        let taking = self.now().asked.iter().find(|waits| waits.id == id).map(|waits| Arc::clone(&waits.taking)).ok_or_else(over)?;
        let mut taking = taking.lock().await;
        if piece.at < taking.next {
            return Ok(());
        }
        if piece.at > taking.next {
            return Err(Refusal::conflict("piece_missing", format!("piece {} is still to come before this one", taking.next)));
        }
        taking.to.send((piece, bytes)).await.map_err(|_| over())?;
        taking.next += 1;
        if let Some(waits) = self.now().asked.iter_mut().find(|waits| waits.id == id) {
            (waits.has_begun, waits.is_over) = (true, piece.last);
        }
        Ok(())
    }
}

/// A line that the computer has open.
struct Open {
    computer: Computer,
    line: u64,
}

impl Drop for Open {
    fn drop(&mut self) {
        {
            let mut now = self.computer.now();
            if now.line != self.line {
                return;
            }
            (now.is_open, now.heard) = (false, Some(Instant::now()));
        }
        // The next one comes at once, or the computer is gone.
        let (computer, line, away) = (self.computer.clone(), self.line, self.computer.wait("computerAway", AWAY));
        self.computer.0.kit.work.stay(async move {
            tokio::time::sleep(away).await;
            if computer.now().line == line {
                computer.tells();
            }
        });
    }
}

/// Somebody waits for an answer. The computer hears when they no longer do.
struct Asked {
    computer: Computer,
    id: String,
}

impl Drop for Asked {
    fn drop(&mut self) {
        self.computer.now().asked.retain(|waits| waits.id != self.id);
        self.computer.0.changed.notify_waiters();
    }
}

/// An answer that the computer began.
pub(crate) struct Told {
    pub status: StatusCode,
    pub is_events: bool,
    /// The first piece, until it is given.
    next: Option<Bytes>,
    is_over: bool,
    comes: mpsc::Receiver<(Piece, Bytes)>,
    until: Instant,
    asked: Asked,
}

/// The computer is gone, or was not done in time.
pub(crate) struct BrokeOff;

impl Told {
    pub async fn piece(&mut self) -> Result<Option<Bytes>, BrokeOff> {
        if let Some(first) = self.next.take() {
            return Ok(Some(first));
        }
        if self.is_over {
            return Ok(None);
        }
        let (piece, bytes) = self.comes().await.ok_or(BrokeOff)?;
        self.is_over = piece.last;
        Ok(Some(bytes))
    }

    /// Nothing of it is lost when somebody stops waiting for this.
    async fn comes(&mut self) -> Option<(Piece, Bytes)> {
        let looks = self.asked.computer.wait("computerLooks", LOOKS);
        loop {
            let computer = &self.asked.computer;
            match timeout(looks, self.comes.recv()).await {
                Ok(piece) => return piece,
                Err(_) if Instant::now() < self.until && computer.is_there(&computer.now()) => {}
                Err(_) => return None,
            }
        }
    }
}

/// Makes a code for a computer; `by`: the account that asked for it, or none for whoever runs the server.
pub(crate) fn expects(kit: &Kit, everyone: &Everyone<'_>, by: Option<&str>) -> Answer<Expected> {
    let (secret, until) = (random_secret(), Time(everyone.now().0 + CODE.as_millis() as i64));
    store::expects(everyone, &hash(&secret), by, until)?;
    let origin = kit.settings.origin.as_str().to_owned();
    Ok(Expected { code: Code { origin, secret }.to_string(), until })
}

async fn connects(State(computer): State<Computer>, sent: Sent) -> Answer<Json<Connected>> {
    computer.connects(sent.json(SAYS).await?).await.map(Json)
}

async fn holds_line(State(computer): State<Computer>, headers: HeaderMap, sent: Sent) -> Answer<Json<Wants>> {
    let token = computer.knows(&headers)?;
    computer.line(token, sent.json(SAYS).await?).await.map(Json)
}

async fn leaves(State(computer): State<Computer>, headers: HeaderMap) -> Answer<()> {
    let token = computer.knows(&headers)?;
    let kit = Arc::clone(&computer.0.kit);
    let change = kit.change_all(move |everyone| match store::now(everyone)? {
        Some(has) if has.token == token => computer.leaves(everyone),
        // Another one took its place in this moment.
        _ => Err(no_longer()),
    });
    change.await
}

async fn brings(State(computer): State<Computer>, headers: HeaderMap, Path(id): Path<String>, Query(piece): Query<Piece>, sent: Sent) -> Answer<()> {
    computer.knows(&headers)?;
    computer.takes(&id, piece, sent.bytes(PIECE).await?).await
}

fn understands(speaks: u32) -> Answer<()> {
    match speaks {
        SPEAKS => Ok(()),
        _ => Err(Refusal::conflict("other_version", "this server needs another version of the program: get it anew from the page")),
    }
}

fn no_longer() -> Refusal {
    Refusal::unknown("invalid_token", "this computer is not connected to the server any longer: get a new code on the page")
}

fn over() -> Refusal {
    Refusal::missing("answer_over", "nobody waits for this answer any more")
}

fn off() -> Refusal {
    // With a status of 500 or more an agent would ask again and again for a minute, before it says so to its person.
    Refusal::new(StatusCode::FAILED_DEPENDENCY, "model_computer_off", "the computer that has the server's AI is switched off, asleep or not connected; try again once it is back")
}
