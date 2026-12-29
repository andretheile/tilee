//! The open model that this server has itself, for the agents of its workspaces. Either a program that whoever runs the
//! server chose has the model (`MODEL_URL`: llama.cpp's server, vLLM, Ollama, or any other that answers as they do), on
//! this server or on another machine that it reaches; or a computer that an administrator connected ([`Computer`]). The hub
//! stands between: no workspace reaches either, each run comes with a key of its own, and the hub knows who may use the
//! model and whose turn it is.
//!
//! What it says to agents is what most programs for models speak, OpenAI's chat completions, so that no agent is tied to it.
//! A person may speak with it themselves too ([`Model::speaks`]). Nothing of what is asked or answered is kept or logged here.

mod asked;
mod commands;
mod computer;
mod said;
mod spoken;
mod store;

use std::fs;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::State;
use axum::http::{HeaderMap, HeaderValue, header};
use axum::response::Response;
use axum::routing::post;
use tilee_kit::limits::{Open, Opened};
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Answer, Caller, Everyone, Kit, Refusal, Routes, Sent, Turns, Who, bearer};
use tilee_net::{Ask, Net, StatusCode, Url};
use tilee_rules::agents::{ModelKey, ServedModel, ServedName};
use tilee_rules::text::one_line;
use tokio::sync::Semaphore;

use asked::Asked;
pub use commands::commands;
pub use computer::{Computer, ComputerChanged, Expected, Shown};
use said::{Said, Told};
pub use spoken::{Conversation, Piece, Speaker, Spoken};
use store::Serves;

/// A conversation with everything that was said and done in it. It is text, of which a token has some four bytes.
const ASKED: usize = 4 * 1024 * 1024;
/// How many requests of one account are here at once, those that wait too: it has a run of the assistant and one of the
/// builder, and an agent may ask for something small beside.
const AT_ONCE: usize = 4;
/// How long an answer may take from when its turn came. No run has more time.
const WITHIN: Duration = Duration::from_secs(20 * 60);
/// What the program says of a refusal: so much is read, and so much passed on.
const REFUSED: usize = 64 * 1024;
const WHY: usize = 300;
/// The tokens of a conversation when nobody says how many: what fits a graphics card of 16 GB beside a model.
const CONTEXT: u64 = 65_536;
/// An agent is told some 15,000 tokens before anything is asked of it, and needs as much again to work in.
const CONTEXT_LEAST: u64 = 32_768;
/// One answer has a quarter of them, and never more than this.
const ANSWER_MOST: u32 = 16_384;

/// The model of this server, if it has one. A copy of it is the same one.
#[derive(Clone)]
pub struct Model(Arc<Inner>);

struct Inner {
    kit: Arc<Kit>,
    has: Has,
    here: Opened<Arc<str>>,
    /// One account has one answer at a time, so that nobody who asks for much keeps the others waiting.
    turns: Turns,
    places: Arc<Semaphore>,
}

/// What has the model.
enum Has {
    Program(Box<Program>),
    /// It may have none, or none yet.
    Computer(Computer),
}

/// The one that `MODEL_URL` names.
struct Program {
    net: Net,
    at: Url,
    /// The header by which it knows the hub, where it asks for one.
    key: Option<HeaderValue>,
    serves: Serves,
}

impl Model {
    /// The model as the operator set it up, and otherwise that of the computer which is connected, or comes to be.
    pub fn read(kit: &Arc<Kit>, env: &Env, net: &Net) -> Result<Self, Wrong> {
        let has = |has, places| Self(Arc::new(Inner { kit: Arc::clone(kit), has, here: Opened::default(), turns: Turns::default(), places: Arc::new(Semaphore::new(places)) }));
        let Some(mut at) = env.service("MODEL_URL", "http://board-model:8080")? else { return Ok(has(Has::Computer(Computer::open(kit)?), 1)) };
        at.set_path("v1/chat/completions");
        let name = env.get("MODEL_NAME").ok_or_else(|| Wrong("MODEL_URL is set without MODEL_NAME, the name of the model that is there, such as qwen3.5:32b".into()))?;
        let name = ServedName::try_from(name).map_err(|_| {
            Wrong(format!("MODEL_NAME must be a name of letters, digits and . _ : - with at most two \"/\" in it, as the program at MODEL_URL knows the model; got \"{name}\""))
        })?;
        let context = env.count("MODEL_CONTEXT", CONTEXT_LEAST, 4_000_000, CONTEXT)?;
        let places = env.count("MODEL_AT_ONCE", 1, 1000, 1)?;
        let (Ok(context), Ok(places)) = (context.try_into(), places.try_into()) else { unreachable!("they are not that large") };
        let key = env.get("MODEL_KEY_FILE").map(read_key).transpose()?;
        kit.offers("serverAi");
        Ok(has(Has::Program(Box::new(Program { net: net.clone(), at, key, serves: Serves { model: name, context: Some(context) } })), places))
    }

    /// What it is called, if there is one. That of a computer is there also while that is switched off.
    #[must_use]
    pub fn name(&self) -> Option<ServedName> {
        self.serves().map(|serves| serves.model)
    }

    /// The computer still gets it for the first time, so it has never answered yet.
    #[must_use]
    pub fn is_coming(&self) -> bool {
        self.serves().is_some_and(|serves| serves.context.is_none())
    }

    /// The computer that may have it. Nothing where the operator said what does.
    #[must_use]
    pub fn computer(&self) -> Option<&Computer> {
        match &self.0.has {
            Has::Program(_) => None,
            Has::Computer(computer) => Some(computer),
        }
    }

    /// What a run needs to use it, with the key that was made for this run. Nothing while it is still coming.
    #[must_use]
    pub fn with(&self, key: ModelKey) -> Option<ServedModel> {
        let Serves { model: name, context } = self.serves()?;
        let context = context?;
        Some(ServedModel { name, context, answer: answer(context), key })
    }

    fn serves(&self) -> Option<Serves> {
        match &self.0.has {
            Has::Program(program) => Some(program.serves.clone()),
            Has::Computer(computer) => computer.serves(),
        }
    }

    /// Where agents ask it, and a computer comes to have it. `whose` says for whom a run acts by the key that it was given,
    /// or refuses it.
    #[must_use]
    pub fn routes<F>(&self, whose: impl Fn(String) -> F + Clone + Send + Sync + 'static) -> Routes
    where
        F: Future<Output = Answer<Caller>> + Send + 'static,
    {
        let asks = move |State(model): State<Self>, headers: HeaderMap, sent: Sent| async move {
            let sent_key = headers.get(header::AUTHORIZATION).and_then(|sent| bearer(sent.to_str().ok()?)).filter(|key| key.starts_with(ModelKey::PREFIX));
            let key = sent_key.ok_or_else(|| Refusal::unknown("invalid_key", "a run asks the server's model with the key that it was given"))?;
            let caller = whose(key.to_owned()).await?;
            model.says(caller, sent).await
        };
        let of_computer = self.computer().map(Computer::routes).unwrap_or_default();
        of_computer.at(&format!("{}/chat/completions", ServedModel::AT), Who::SERVICE, post(asks).with_state(self.clone()))
    }

    async fn says(self, caller: Caller, sent: Sent) -> Answer<Response> {
        let here = self.comes(&caller.account)?;
        let asked: Asked = sent.json(ASKED).await?;
        let (model, context) = self.serves().and_then(|serves| Some((serves.model, serves.context?))).ok_or_else(away)?;
        let body = asked.of(&model, answer(context))?;
        let asks = caller.clone();
        self.0
            .kit
            .look_at_all(move |everyone| {
                asks.still(everyone)?;
                is_for(everyone, &asks.account)
            })
            .await?;
        let beat = self.0.kit.tuning.wait("model", said::BEAT);
        let comes = async move { self.answers(&caller.account, here, body).await };
        said::told(Box::pin(comes), beat).await
    }

    /// Has it answer a person themselves, once it is the turn of their account, which it has as for what its agents ask.
    /// Whether they still may ask is for the area that they ask.
    pub async fn speaks(&self, account: &Arc<str>, conversation: &Conversation) -> Answer<Spoken> {
        let here = self.comes(account)?;
        let (model, context) = self.serves().and_then(|serves| Some((serves.model, serves.context?))).ok_or_else(away)?;
        let body = conversation.asked(&model, context, answer(context))?;
        let asks = Arc::clone(account);
        self.0.kit.look_at_all(move |everyone| is_for(everyone, &asks)).await?;
        Ok(Spoken::new(self.answers(account, here, body).await?))
    }

    /// One more of the account is here, until what this gives is dropped.
    fn comes(&self, account: &Arc<str>) -> Answer<Open<Arc<str>>> {
        let refused = || Refusal::new(StatusCode::TOO_MANY_REQUESTS, "too_many_at_once", format!("the server's AI answers {AT_ONCE} requests of one account at once at most"));
        self.0.here.open(Arc::clone(account), AT_ONCE).ok_or_else(refused)
    }

    /// Its answer, once it is the account's turn and there is a place. Both are free again with the answer.
    async fn answers(&self, account: &Arc<str>, here: Open<Arc<str>>, body: Vec<u8>) -> Answer<Said> {
        let turn = self.0.turns.at(account).await;
        // Nobody closes it.
        let place = Arc::clone(&self.0.places).acquire_owned().await.ok();
        let answer = self.asks(body).await?;
        Ok(Said { answer, held: Box::new((here, turn, place)) })
    }

    /// Asks what has the model, and gives its answer once that begins.
    async fn asks(&self, body: Vec<u8>) -> Answer<Told> {
        let failed = |why: &str| self.0.kit.log.seldom("model.failed", &[("why", &why)]);
        let (status, is_events, mut answer) = match &self.0.has {
            Has::Program(program) => {
                let Program { net, at, key, .. } = &**program;
                let mut ask = Ask::post(at.clone(), "application/json", body);
                ask.headers.extend(key.clone().map(|key| (header::AUTHORIZATION, key)));
                let answer = net.ask_configured(ask, WITHIN).await.map_err(|failure| {
                    failed(failure.code());
                    away()
                })?;
                let is_events = answer.header(header::CONTENT_TYPE).is_some_and(|kind| kind.starts_with("text/event-stream"));
                (answer.status, is_events, Told::Program(answer))
            }
            Has::Computer(computer) => {
                let answer = computer.asks(body).await?;
                (answer.status, answer.is_events, Told::Computer(answer))
            }
        };
        if status == StatusCode::OK && is_events {
            return Ok(answer);
        }
        failed(&if status == StatusCode::OK { "no_stream".to_owned() } else { format!("status_{}", status.as_u16()) });
        Err(match status {
            // It is about what was asked: mostly that it is longer than the model can read, which an agent can do something about.
            StatusCode::BAD_REQUEST => Refusal::invalid("model_refused", why(&answer.all(REFUSED).await)),
            // It still loads the model, or has too much to do.
            StatusCode::SERVICE_UNAVAILABLE | StatusCode::TOO_MANY_REQUESTS => away(),
            // Asking again would not help.
            _ => {
                Refusal::conflict("model_misconfigured", "the server's AI does not answer as it should; whoever runs this server finds the reason in the hub's log (model.failed)")
            }
        })
    }
}

/// How long one answer can be for a model that reads so much.
fn answer(context: u32) -> u32 {
    (context / 4).min(ANSWER_MOST)
}

fn is_for(everyone: &Everyone<'_>, account: &str) -> Answer<()> {
    if everyone.may_use_model(account)? { Ok(()) } else { Err(Refusal::forbidden("model_not_yours", "whoever runs this server does not let this account use its AI")) }
}

fn away() -> Refusal {
    Refusal::new(StatusCode::SERVICE_UNAVAILABLE, "model_away", "the server's AI is not there at the moment, or is just starting; try again in a few minutes")
}

fn broke_off() -> Refusal {
    Refusal::conflict("model_broke_off", "the server's AI broke off in the middle of its answer")
}

/// What the program says is wrong with what it was asked.
fn why(body: &[u8]) -> String {
    let said: serde_json::Value = serde_json::from_slice(body).unwrap_or_default();
    // vLLM says it without the `error` around it.
    let why = [&said["error"]["message"], &said["message"]].into_iter().find_map(|why| why.as_str()).unwrap_or("the server's AI does not take what it was asked");
    one_line(why, WHY)
}

fn read_key(file: &str) -> Result<HeaderValue, Wrong> {
    let key = fs::read_to_string(file).map_err(|error| Wrong(format!("MODEL_KEY_FILE {file} cannot be read: {error}")))?;
    let key = key.trim();
    let header = HeaderValue::try_from(format!("Bearer {key}")).ok().filter(|_| !key.is_empty() && !key.contains(char::is_whitespace));
    let mut header = header.ok_or_else(|| Wrong(format!("MODEL_KEY_FILE {file} must hold the key for the program at MODEL_URL, one word")))?;
    header.set_sensitive(true);
    Ok(header)
}
