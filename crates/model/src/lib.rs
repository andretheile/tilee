//! The AI models that this server has itself, for its people and the agents of their workspaces. A program that whoever runs
//! the server chose has one (`MODEL_URL`: llama.cpp's server, vLLM, Ollama, or any other that answers as they do), on this
//! server or on another machine that it reaches; computers that administrators connected have one each ([`Expected`]); and
//! some are paid, at a provider ([`Priced`]). The hub stands between: no workspace reaches any of them, each run comes with a
//! key of its own, and the hub knows who may use which model ([`Offers`]), whose turn it is, and what they spent.
//!
//! What it says to agents is what most programs for models speak, OpenAI's chat completions, so that no agent is tied to it.
//! A person may speak with a model themselves too ([`Models::speaks`]). Nothing of what is asked or answered is kept or
//! logged here.

mod administration;
mod asked;
mod commands;
mod computers;
mod offer;
mod paid;
mod said;
mod spoken;
mod store;

use std::sync::Arc;
use std::time::Duration;
use std::{fs, thread};

use axum::extract::State;
use axum::http::{HeaderMap, HeaderValue, header};
use axum::response::Response;
use axum::routing::post;
use serde_json::Value;
use tilee_kit::limits::{Open, Opened};
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Answer, Caller, Everyone, Kit, Refusal, Routes, Sent, Turns, Who, bearer};
use tilee_net::{Ask, Failure, Net, StatusCode, Url};
use tilee_rules::agents::{CONTEXT_LEAST, ModelKey, ServedModel, ServedName};
use tilee_rules::text::one_line;
use tokio::sync::Semaphore;

pub use administration::{NewPaid, Shown, ShownAll, ShownOn};
use asked::Asked;
pub use commands::commands;
use computers::Computers;
pub use computers::Expected;
pub use offer::{Offer, OfferChanged, Offers, On, Stands};
use paid::Provider;
pub use paid::{Priced, SealedKey};
use said::{Said, Told};
pub use spoken::{Conversation, Piece, Speaker, Spoken};

/// A conversation with everything that was said and done in it. It is text, of which a token has some four bytes.
const ASKED: usize = 4 * 1024 * 1024;
/// How many requests of one account are here at once, those that wait too: it has a run of the assistant and one of the
/// builder, an agent may ask for something small beside, and its person may speak with a model meanwhile.
const AT_ONCE: usize = 6;
/// How long an answer may take from when its turn came. No run has more time.
const WITHIN: Duration = Duration::from_secs(20 * 60);
/// What is said of a refusal where the model runs: so much is read, and so much passed on.
const REFUSED: usize = 64 * 1024;
const WHY: usize = 300;
/// The tokens of a conversation when nobody says how many: what fits a graphics card of 16 GB beside a model.
const CONTEXT: u64 = 65_536;
/// A cautious guess at how much text one token is: fewer bytes than of any European language.
const BYTES_A_TOKEN: usize = 3;
/// One answer has a quarter of them, and never more than this.
const ANSWER_MOST: u32 = 16_384;

/// The models of this server, if it has any. A copy of it is the same one.
#[derive(Clone)]
pub struct Models(Arc<Inner>);

struct Inner {
    kit: Arc<Kit>,
    program: Option<Program>,
    computers: Computers,
    provider: Provider,
    here: Opened<Arc<str>>,
    /// One account has one answer of a model at a time, so that nobody who asks for much keeps the others waiting.
    turns: Turns,
}

/// The one that `MODEL_URL` names.
struct Program {
    /// What its model is called there, and how many tokens that reads.
    serves: (ServedName, u32),
    net: Net,
    at: Url,
    /// The header by which it knows the hub, where it asks for one.
    key: Option<HeaderValue>,
    places: Arc<Semaphore>,
}

/// News: something about the models is not as it was. The administrators' pages show it.
#[derive(Clone, Debug)]
pub struct ModelsChanged;

impl Models {
    /// The model that the operator set up, if they did, and those that administrators added.
    pub fn read(kit: &Arc<Kit>, env: &Env, net: &Net) -> Result<Self, Wrong> {
        let program = Program::read(env, net)?;
        let serves = program.as_ref().map(|program| program.serves.clone());
        let provider = Provider::read(kit, env, net)?;
        let keeps = kit.change_all(move |everyone| {
            store::has_program(everyone, serves.as_ref().map(|(name, context)| (name, *context)))?;
            Ok((store::computers(everyone)?, store::is_any(everyone)?))
        });
        // Nothing goes on yet that this could hold up.
        let kept = thread::scope(|scope| scope.spawn(|| keeps.wait()).join()).unwrap_or_else(|_| Err(Refusal::impossible("a thread panicked")));
        let (known, is_any) = kept.map_err(|error| Wrong(format!("what is kept of the server's models cannot be read: {error}")))?;
        kit.offers_if("serverAi", is_any);
        let computers = Computers::open(kit, known);
        Ok(Self(Arc::new(Inner { kit: Arc::clone(kit), program, computers, provider, here: Opened::default(), turns: Turns::default() })))
    }

    /// Where agents ask, and a computer comes to be one of the server's. `whose` says for whom a run acts by the key that it
    /// was given, and with which model it works, or refuses it.
    #[must_use]
    pub fn routes<F>(&self, whose: impl Fn(String) -> F + Clone + Send + Sync + 'static) -> Routes
    where
        F: Future<Output = Answer<(Caller, Option<String>)>> + Send + 'static,
    {
        let asks = move |State(models): State<Self>, headers: HeaderMap, sent: Sent| async move {
            let sent_key = headers.get(header::AUTHORIZATION).and_then(|sent| bearer(sent.to_str().ok()?)).filter(|key| key.starts_with(ModelKey::PREFIX));
            let key = sent_key.ok_or_else(|| Refusal::unknown("invalid_key", "a run asks the server's model with the key that it was given"))?;
            let (caller, model) = whose(key.to_owned()).await?;
            models.says(caller, model, sent).await
        };
        self.0.computers.routes().at(&format!("{}/chat/completions", ServedModel::AT), Who::SERVICE, post(asks).with_state(self.clone()))
    }

    async fn says(self, caller: Caller, model: Option<String>, sent: Sent) -> Answer<Response> {
        let here = self.comes(&caller.account)?;
        let asked: Asked = sent.json(ASKED).await?;
        let (this, asks) = (self.clone(), caller.clone());
        let look = self.0.kit.look_at_all(move |everyone| {
            asks.still(everyone)?;
            this.offered(everyone, &asks.account, model.as_deref())
        });
        let offer = look.await?;
        let body = asked.of(&offer.needs.asks, offer.needs.answer())?;
        let beat = self.0.kit.tuning.wait("model", said::BEAT);
        let comes = async move { self.answers(&caller.account, &offer, here, body).await };
        said::told(Box::pin(comes), beat).await
    }

    /// Has a model answer a person themselves, once it is the turn of their account, which it has as for what its agents ask.
    /// `model` is its name, or none for the one that the account has until it chooses. Whether they still may ask is for the
    /// area that they ask.
    pub async fn speaks(&self, account: &Arc<str>, model: Option<&str>, conversation: &Conversation) -> Answer<Spoken> {
        let here = self.comes(account)?;
        let (this, asks, model) = (self.clone(), Arc::clone(account), model.map(str::to_owned));
        let offer = self.0.kit.look_at_all(move |everyone| this.offered(everyone, &asks, model.as_deref())).await?;
        let body = conversation.asked(&offer.needs).ok_or_else(away)?;
        Ok(Spoken::new(self.answers(account, &offer, here, body).await?))
    }

    /// One more of the account is here, until what this gives is dropped.
    fn comes(&self, account: &Arc<str>) -> Answer<Open<Arc<str>>> {
        let refused = || Refusal::new(StatusCode::TOO_MANY_REQUESTS, "too_many_at_once", format!("the server's AI answers {AT_ONCE} requests of one account at once at most"));
        self.0.here.open(Arc::clone(account), AT_ONCE).ok_or_else(refused)
    }

    /// Its answer, once it is the account's turn and there is a place. Both are free again with the answer.
    async fn answers(&self, account: &Arc<str>, offer: &Offer, here: Open<Arc<str>>, body: Value) -> Answer<Said> {
        if offer.needs.context.is_none() {
            return Err(away());
        }
        let turn = self.0.turns.at(&format!("{} {account}", offer.id).into()).await;
        let written = |body: &Value| Ok::<_, Refusal>(serde_json::to_vec(body)?);
        let (answer, held): (Told, Box<dyn std::any::Any + Send>) = match (&offer.on, &offer.needs.paid, &self.0.program) {
            (_, Some(paid), _) => {
                let (ask, mut bill) = self.0.provider.question(offer, paid, account, body, turn).await?;
                let asked = self.0.provider.net.ask_configured(ask, WITHIN).await;
                if asked.as_ref().is_err_and(|failure| !failure.may_have_arrived()) {
                    bill.is_free();
                }
                (Told::Service(asked.map_err(|failure| self.not_there(&failure))?, Some(Box::new(bill))), Box::new(here))
            }
            (On::Computer { .. }, ..) => {
                let (answer, place) = self.0.computers.asks(offer.id, written(&body)?).await?;
                (Told::Computer(answer), Box::new((here, turn, place)))
            }
            (_, _, Some(program)) => {
                // Nobody closes it.
                let place = Arc::clone(&program.places).acquire_owned().await.ok();
                let mut ask = Ask::post(program.at.clone(), "application/json", written(&body)?);
                ask.headers.extend(program.key.clone().map(|key| (header::AUTHORIZATION, key)));
                let asked = program.net.ask_configured(ask, WITHIN).await;
                (Told::Service(asked.map_err(|failure| self.not_there(&failure))?, None), Box::new((here, turn, place)))
            }
            _ => return Err(away()),
        };
        Ok(Said { answer: self.begins(answer).await?, held })
    }

    fn not_there(&self, failure: &Failure) -> Refusal {
        self.fails(failure.code());
        away()
    }

    /// The answer, if it is one.
    async fn begins(&self, mut answer: Told) -> Answer<Told> {
        let (status, is_events) = answer.head();
        if status == StatusCode::OK && is_events {
            return Ok(answer);
        }
        self.fails(&if status == StatusCode::OK { "no_stream".to_owned() } else { format!("status_{}", status.as_u16()) });
        let said = answer.refuses(REFUSED).await;
        Err(match status {
            // It is about what was asked: mostly that it is longer than the model can read, which an agent can do something about.
            StatusCode::BAD_REQUEST => Refusal::invalid("model_refused", why(&said)),
            // The provider or the maker of a paid one does not want to answer that.
            StatusCode::FORBIDDEN if matches!(answer, Told::Service(_, Some(_))) => Refusal::invalid("model_refused", why(&said)),
            // It still loads the model, or has too much to do.
            StatusCode::SERVICE_UNAVAILABLE | StatusCode::TOO_MANY_REQUESTS => away(),
            // Asking again would not help.
            _ => {
                Refusal::conflict("model_misconfigured", "the server's AI does not answer as it should; whoever runs this server finds the reason in the hub's log (model.failed)")
            }
        })
    }

    fn fails(&self, why: &str) {
        self.0.kit.log.seldom("model.failed", &[("why", &why)]);
    }
}

impl Program {
    fn read(env: &Env, net: &Net) -> Result<Option<Self>, Wrong> {
        let Some(mut at) = env.service("MODEL_URL", "http://board-model:8080")? else { return Ok(None) };
        at.set_path("v1/chat/completions");
        let name = env.get("MODEL_NAME").ok_or_else(|| Wrong("MODEL_URL is set without MODEL_NAME, the name of the model that is there, such as qwen3.5:32b".into()))?;
        let name = ServedName::try_from(name).map_err(|_| {
            Wrong(format!("MODEL_NAME must be a name of letters, digits and . _ : - with at most two \"/\" in it, as the program at MODEL_URL knows the model; got \"{name}\""))
        })?;
        let context = env.count("MODEL_CONTEXT", CONTEXT_LEAST.into(), 4_000_000, CONTEXT)?;
        let places = env.count("MODEL_AT_ONCE", 1, 1000, 1)?;
        let (Ok(context), Ok(places)) = (context.try_into(), places.try_into()) else { unreachable!("they are not that large") };
        let key = env.get("MODEL_KEY_FILE").map(read_key).transpose()?;
        Ok(Some(Self { serves: (name, context), net: net.clone(), at, key, places: Arc::new(Semaphore::new(places)) }))
    }
}

/// Tells it once this change of the models is kept: the administrators, and these accounts, which have others by that.
fn tells(kit: &Arc<Kit>, everyone: &Everyone<'_>, accounts: Vec<Arc<str>>) -> Answer<()> {
    let (kit, is_any) = (Arc::clone(kit), store::is_any(everyone)?);
    everyone.after(move || {
        // Whoever is not signed in may know that this server has an AI.
        kit.offers_if("serverAi", is_any);
        kit.tell(&ModelsChanged);
        if !accounts.is_empty() {
            kit.tell(&OfferChanged { accounts });
        }
    });
    Ok(())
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
