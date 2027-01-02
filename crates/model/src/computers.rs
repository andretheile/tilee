//! The computers that have a model each: mostly one at home, with a graphics card, that an administrator connected with a
//! code from the page. Nothing there can be reached from here. It asks what it is to do on a line that is answered once there
//! is something ([`Computer::line`]), and brings its answers in pieces, each with a request of its own: whatever stands in
//! front of a hub passes that on, where it may keep an answer that is still being sent until it is whole.
//!
//! Its program is `tilee-ai` (`crates/ai`), and what the two say to each other is `tilee_rules::computer`.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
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
use tilee_kit::{Answer, Everyone, Kit, Refusal, Routes, Sent, Time, Who, bearer};
use tilee_net::StatusCode;
use tilee_rules::computer::{ANSWERS, CONNECTS, Code, ComputerToken, Connected, Connects, Does, LEAVES, LINE, Line, Piece, Question, SPEAKS, Wants};
use tilee_rules::text::line;
use tokio::sync::{Mutex as Place, Notify, mpsc};
use tokio::time::{Instant, timeout, timeout_at};

use crate::queue::Places;
use crate::store::{self, Id};
use crate::{ModelsChanged, OfferChanged, WITHIN, away, tells};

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

/// What a computer is connected with.
#[derive(Debug, Serialize, JsonSchema)]
#[schemars(rename = "ModelComputerCode")]
pub struct Expected {
    pub code: String,
    /// Until when it can be used.
    #[schemars(with = "String")]
    pub until: Time,
}

/// All computers that are the server's, whether they are there or not. A copy of it is the same one.
#[derive(Clone)]
pub(crate) struct Computers(Arc<All>);

struct All {
    kit: Arc<Kit>,
    each: Mutex<Vec<Arc<Computer>>>,
}

/// One of them, for as long as it shows the same token.
struct Computer {
    kit: Arc<Kit>,
    id: Id,
    /// The hash of its token.
    token: String,
    now: Mutex<Now>,
    /// Told when a line may have something to say.
    changed: Notify,
}

#[derive(Default)]
struct Now {
    does: Option<Does>,
    /// The number of the newest line. One before it is of no use any more, even if it still seems to stand.
    line: u64,
    is_open: bool,
    /// When the last one ended.
    heard: Option<Instant>,
    /// What waits for an answer or is being answered, the oldest first.
    asked: Vec<Waits>,
    /// It is the server's no longer.
    is_over: bool,
    /// Its model answered once, so it matters to people whether it is there.
    has_answered: bool,
    /// Whether it was there when they were last told.
    was_there: bool,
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

impl Computers {
    /// As they were when the hub was last there: each is away until it asks for something.
    pub fn open(kit: &Arc<Kit>, known: Vec<(Id, String)>) -> Self {
        let each = known.into_iter().map(|(id, token)| Computer::new(kit, id, token)).collect();
        Self(Arc::new(All { kit: Arc::clone(kit), each: Mutex::new(each) }))
    }

    pub fn is_there(&self, id: Id) -> bool {
        self.of(id).is_some_and(|computer| computer.is_there(&computer.now()))
    }

    /// What it said last. Nothing before it said anything since the hub was started.
    pub fn does(&self, id: Id) -> Option<Does> {
        self.of(id)?.now().does.clone()
    }

    /// How many answers it writes at once.
    pub fn places(&self, id: Id) -> Places {
        let (beside, context) = match self.does(id) {
            Some(Does::Serving { beside, context, .. }) => (beside, context),
            _ => (0, 0),
        };
        Places { all: 1, beside: beside.into(), room: usize::try_from(context).unwrap_or(usize::MAX) }
    }

    /// Has it answer this, for whoever has a place there.
    pub async fn asks(&self, id: Id, body: Vec<u8>) -> Answer<Told> {
        self.of(id).ok_or_else(off)?.asks(body).await
    }

    pub fn routes(&self) -> Routes {
        Routes::new()
            .at(CONNECTS, Who::STRANGE_SERVICE, post(connects).with_state(self.clone()))
            .at(LINE, Who::SERVICE, post(holds_line).with_state(self.clone()))
            .at(&format!("{ANSWERS}/{{id}}"), Who::SERVICE, post(brings).with_state(self.clone()))
            .at(LEAVES, Who::SERVICE, post(leaves).with_state(self.clone()))
    }

    /// The computer of this model, or none, is another one from now on. Whoever waits for the one before hears that it broke
    /// off, and its line ends.
    pub fn is_now(&self, id: Id, token: Option<String>) {
        let before = {
            let mut each = self.each();
            let before = each.iter().position(|computer| computer.id == id).map(|at| each.swap_remove(at));
            each.extend(token.map(|token| Computer::new(&self.0.kit, id, token)));
            before
        };
        if let Some(before) = before {
            {
                let mut now = before.now();
                now.is_over = true;
                now.asked.clear();
                now.line += 1;
            }
            before.changed.notify_waiters();
        }
    }

    fn each(&self) -> MutexGuard<'_, Vec<Arc<Computer>>> {
        self.0.each.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn of(&self, id: Id) -> Option<Arc<Computer>> {
        self.each().iter().find(|computer| computer.id == id).cloned()
    }

    /// Who comes with this token is that computer, or is refused.
    fn knows(&self, headers: &HeaderMap) -> Answer<Arc<Computer>> {
        let token = headers.get(header::AUTHORIZATION).and_then(|sent| bearer(sent.to_str().ok()?)).map(hash);
        token.and_then(|token| self.each().iter().find(|computer| is_same(&computer.token, &token)).cloned()).ok_or_else(no_longer)
    }

    async fn connects(&self, Connects { secret, name, was, speaks }: Connects) -> Answer<Connected> {
        understands(speaks)?;
        let name = Some(line(&name, NAME)).filter(|name| !name.is_empty()).unwrap_or_else(|| "?".to_owned());
        let token = format!("{}{}", ComputerToken::PREFIX, random_secret());
        let (this, hashed) = (self.clone(), hash(&token));
        let change = self.0.kit.change_all(move |everyone| {
            let came = store::takes(everyone, &hash(&secret))?;
            let came = came.ok_or_else(|| Refusal::forbidden("invalid_code", "this code was used already, or is older than an hour: get a new one on the page"))?;
            let again = was.map(|was| store::comes_again(everyone, &hash(&was), &hashed, &name)).transpose()?.flatten();
            let (id, is_new) = match again {
                Some(id) => (id, false),
                None => {
                    // At first only whoever connected it uses it: a server may have people whom its owner hardly knows.
                    // Whoever runs the server itself set it up for everyone there.
                    let id = store::comes(everyone, &hashed, &name, came.made_by.is_some())?;
                    if let Some(by) = came.made_by {
                        store::gives(everyone, id, &by, true)?;
                    }
                    (id, true)
                }
            };
            let kit = Arc::clone(&this.0.kit);
            everyone.after(move || this.is_now(id, Some(hashed)));
            // One that is new has no model yet that anybody could use.
            tells(&kit, everyone, if is_new { Vec::new() } else { store::whose(everyone, id)? })
        });
        change.await?;
        Ok(Connected { token: token.try_into().map_err(|_| Refusal::impossible("a token that no computer would take"))? })
    }
}

impl Computer {
    fn new(kit: &Arc<Kit>, id: Id, token: String) -> Arc<Self> {
        Arc::new(Self { kit: Arc::clone(kit), id, token, now: Mutex::default(), changed: Notify::new() })
    }

    /// Has it answer this. The answer begins with its first piece.
    async fn asks(self: Arc<Self>, body: Vec<u8>) -> Answer<Told> {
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
        self.changed.notify_waiters();
        let mut told = Told { status: StatusCode::OK, is_events: false, next: None, is_over: false, comes, until: Instant::now() + WITHIN, asked: Asked { computer: self, id } };
        let (piece, bytes) = told.comes().await.ok_or_else(off)?;
        // A program that answers with no status that there is does not answer.
        told.status = StatusCode::from_u16(piece.status).unwrap_or(StatusCode::BAD_GATEWAY);
        (told.is_events, told.is_over, told.next) = (piece.events, piece.last, Some(bytes));
        Ok(told)
    }

    fn now(&self) -> MutexGuard<'_, Now> {
        self.now.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn wait(&self, name: &str, real: Duration) -> Duration {
        self.kit.tuning.wait(name, real)
    }

    fn is_there(&self, now: &Now) -> bool {
        now.is_open || now.heard.is_some_and(|heard| heard.elapsed() < self.wait("computerAway", AWAY))
    }

    /// It does something else, or is there or away. The accounts hear only of the latter, if they were not told just now.
    fn tells(&self, were_told: bool) {
        let is_news = {
            let mut now = self.now();
            let is_there = self.is_there(&now);
            std::mem::replace(&mut now.was_there, is_there) != is_there && now.has_answered && !were_told
        };
        self.kit.tell(&ModelsChanged);
        if !is_news {
            return;
        }
        let (kit, id) = (Arc::clone(&self.kit), self.id);
        self.kit.work.begin(async move {
            match kit.look_at_all(move |everyone| Ok(store::whose(everyone, id)?)).await {
                Ok(accounts) => kit.tell(&OfferChanged { accounts }),
                Err(refusal) => kit.log.warn("server-ai-not-offered", &[("error", &refusal)]),
            }
        });
    }

    /// The computer says what it does, and hears what it is to do once there is something.
    async fn line(self: Arc<Self>, Line { does, answers, comes, speaks }: Line) -> Answer<Wants> {
        understands(speaks)?;
        let were_told = self.has(&does).await?;
        let until = Instant::now() + self.wait("computerLine", QUIET);
        let open = Arc::clone(&self).opens(does, &answers, were_told)?;
        loop {
            let changed = self.changed.notified();
            tokio::pin!(changed);
            changed.as_mut().enable();
            {
                let now = self.now();
                if now.is_over {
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
    /// it, so that people can choose it before it answers. The answer says whether the accounts were told of another one.
    async fn has(&self, does: &Does) -> Answer<bool> {
        if self.now().does.as_ref() == Some(does) {
            return Ok(false);
        }
        let (asks, context) = match does {
            Does::Serving { model, context, .. } => (model.clone(), Some(*context)),
            Does::Fetching { model, .. } | Does::Starting { model } | Does::Failing { model, .. } => (model.clone(), None),
        };
        let (kit, id, token) = (Arc::clone(&self.kit), self.id, self.token.clone());
        let change = self.kit.change_all(move |everyone| {
            let Some(kept) = store::one(everyone, id)? else { return Err(no_longer()) };
            // Another one may have taken its place meanwhile.
            if !store::is_computer(everyone, id, &token)? {
                return Err(no_longer());
            }
            let is_known = match (&kept.serves, context) {
                // What it had is offered until it has the next one.
                (Some(serves), None) => serves.context.is_some() || serves.asks == asks,
                (Some(serves), context) => serves.asks == asks && serves.context == context,
                (None, _) => false,
            };
            if !is_known {
                store::serves(everyone, id, &asks, context)?;
                tells(&kit, everyone, store::whose(everyone, id)?)?;
            }
            Ok((!is_known, context.is_some() || kept.serves.is_some_and(|serves| serves.context.is_some())))
        });
        let (is_new, has_answered) = change.await?;
        self.now().has_answered = has_answered;
        Ok(is_new)
    }

    /// The newest line is open from now on.
    fn opens(self: Arc<Self>, does: Does, answers: &[String], were_told: bool) -> Answer<Open> {
        let (line, is_other) = {
            let mut now = self.now();
            if now.is_over {
                return Err(no_longer());
            }
            let is_other = !self.is_there(&now) || now.does.as_ref() != Some(&does);
            (now.does, now.is_open) = (Some(does), true);
            now.line += 1;
            // Its program was started again in the middle of an answer, and knows nothing of that any more.
            now.asked.retain(|waits| !waits.has_begun || waits.is_over || answers.contains(&waits.id));
            (now.line, is_other)
        };
        self.changed.notify_waiters();
        if is_other {
            self.tells(were_told);
        }
        Ok(Open { computer: self, line })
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
    computer: Arc<Computer>,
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
        let (computer, line, away) = (Arc::clone(&self.computer), self.line, self.computer.wait("computerAway", AWAY));
        self.computer.kit.work.stay(async move {
            tokio::time::sleep(away).await;
            if computer.now().line == line {
                computer.tells(false);
            }
        });
    }
}

/// Somebody waits for an answer. The computer hears when they no longer do.
struct Asked {
    computer: Arc<Computer>,
    id: String,
}

impl Drop for Asked {
    fn drop(&mut self) {
        self.computer.now().asked.retain(|waits| waits.id != self.id);
        self.computer.changed.notify_waiters();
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

/// Makes a code with which a computer becomes one of the server's; `by`: the account that asked for it, or none for whoever
/// runs the server.
pub(crate) fn expects(kit: &Kit, everyone: &Everyone<'_>, by: Option<&str>) -> Answer<Expected> {
    let (secret, until) = (random_secret(), Time(everyone.now().0 + CODE.as_millis() as i64));
    store::expects(everyone, &hash(&secret), by, until)?;
    let origin = kit.settings.origin.as_str().to_owned();
    let authority = kit.settings.own_authority.clone();
    Ok(Expected { code: Code { origin, secret, authority }.to_string(), until })
}

async fn connects(State(computers): State<Computers>, sent: Sent) -> Answer<Json<Connected>> {
    computers.connects(sent.json(SAYS).await?).await.map(Json)
}

async fn holds_line(State(computers): State<Computers>, headers: HeaderMap, sent: Sent) -> Answer<Json<Wants>> {
    let computer = computers.knows(&headers)?;
    computer.line(sent.json(SAYS).await?).await.map(Json)
}

async fn leaves(State(computers): State<Computers>, headers: HeaderMap) -> Answer<()> {
    let computer = computers.knows(&headers)?;
    let kit = Arc::clone(&computers.0.kit);
    let change = kit.change_all(move |everyone| {
        // Another one may have taken its place in this moment.
        if !store::is_computer(everyone, computer.id, &computer.token)? {
            return Err(no_longer());
        }
        removes(&computers, everyone, computer.id)
    });
    change.await
}

/// The server has this model no longer, whatever had it.
pub(crate) fn removes(computers: &Computers, everyone: &Everyone<'_>, id: Id) -> Answer<()> {
    let accounts = store::whose(everyone, id)?;
    store::removes(everyone, id)?;
    let (kit, computers) = (Arc::clone(&computers.0.kit), computers.clone());
    everyone.after(move || computers.is_now(id, None));
    tells(&kit, everyone, accounts)
}

async fn brings(State(computers): State<Computers>, headers: HeaderMap, Path(id): Path<String>, Query(piece): Query<Piece>, sent: Sent) -> Answer<()> {
    computers.knows(&headers)?.takes(&id, piece, sent.bytes(PIECE).await?).await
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
    Refusal::new(StatusCode::FAILED_DEPENDENCY, "model_computer_off", "the computer that has this AI is switched off, asleep or not connected; try again once it is back")
}
