//! The models that are paid: a provider answers for them with the key of whoever runs the server, who pays for everybody
//! here. So what each account spends is counted, and ends at a limit.
//!
//! The provider is OpenRouter, which has the models of most companies behind one address, says with each answer what it
//! cost, and allows that a server's people use its key within the server's own program.

use std::sync::Arc;
use std::time::Duration;

use axum::http::{HeaderValue, header};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Answer, Everyone, Kit, Refusal, Turn};
use tilee_net::{Ask, Net, StatusCode, Url};
use tilee_rules::agents::{CONTEXT_LEAST, ServedName};

use crate::BYTES_A_TOKEN;
use crate::offer::{Offer, OfferChanged};
use crate::store::{self, Id, Paid};

const PROVIDER: &str = "https://openrouter.ai";
const PURPOSE: &str = "key to the provider of paid models";
/// How long its answers about itself may take, and how long they are.
const SOON: Duration = Duration::from_secs(20);
const LISTED: usize = 32 * 1024 * 1024;
/// More than that no conversation has: the longer it is, the more each next answer costs, and some models cost more beyond.
const CONTEXT_MOST: u32 = 200_000;
/// A dollar, in what is counted.
const DOLLAR: i64 = 1_000_000_000;
/// The tokens of a short question and its answer. Where that is too much, everything is spent.
const LITTLE: i64 = 1000;
/// Fewer tokens than that are no answer.
const ANSWER_LEAST: i64 = 500;
/// How hard a model can be told to think, the least first.
const EFFORTS: [&str; 4] = ["none", "minimal", "low", "medium"];

/// A model that can be added.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(rename = "PaidModel")]
pub struct Priced {
    /// As the provider knows it, such as `mistralai/mistral-large`.
    pub model: ServedName,
    /// As people know it.
    pub title: String,
    /// Who made it.
    pub maker: String,
    /// What a million tokens cost that it reads, and that it writes, in dollars.
    pub reads: f64,
    pub writes: f64,
    #[serde(skip)]
    context: u32,
    #[serde(skip)]
    paid: Paid,
}

#[derive(Serialize, Deserialize)]
struct Sealed {
    key: String,
}

/// The key to the provider as it is kept: only this server can read it.
pub struct SealedKey(pub(crate) String);

/// The provider, for the models that were added.
pub(crate) struct Provider {
    kit: Arc<Kit>,
    pub net: Net,
    at: Url,
}

impl Provider {
    pub fn read(kit: &Arc<Kit>, env: &Env, net: &Net) -> Result<Self, Wrong> {
        let at = env.service("OPENROUTER_URL", PROVIDER)?.unwrap_or_else(|| PROVIDER.parse().expect("it is an address"));
        // No setting sends the key anywhere else.
        if at.as_str().trim_end_matches('/') != PROVIDER && !matches!(at.host_str(), Some("127.0.0.1" | "localhost" | "[::1]")) {
            return Err(Wrong(format!("OPENROUTER_URL must be {PROVIDER}, or a stand-in on this machine for tests, got \"{at}\"")));
        }
        Ok(Self { kit: Arc::clone(kit), net: net.clone(), at })
    }

    /// The models that an agent can work with, the newest first.
    pub async fn lists(&self) -> Answer<Vec<Priced>> {
        #[derive(Deserialize)]
        struct All {
            data: Vec<Value>,
        }
        let answer = self.gets("api/v1/models", None).await?;
        let All { data } = serde_json::from_slice(&answer.bytes(LISTED).await.map_err(|failure| self.not_there(&failure))?).map_err(|_| self.not_there(&"no list of models"))?;
        Ok(data.into_iter().filter_map(|listed| serde_json::from_value::<Listed>(listed).ok()?.priced()).collect())
    }

    /// Whether the provider takes this key, and how it is kept then.
    pub async fn takes(&self, key: &str) -> Answer<SealedKey> {
        let answer = self.gets("api/v1/key", Some(bearer(key)?)).await?;
        match answer.status {
            StatusCode::OK => Ok(SealedKey(self.kit.seal_to_keep(PURPOSE, &Sealed { key: key.to_owned() }))),
            StatusCode::TOO_MANY_REQUESTS => Err(self.not_there(&"too many requests")),
            status if status.is_server_error() => Err(self.not_there(&status)),
            _ => Err(Refusal::invalid("invalid_key", "OpenRouter does not take this key: copy it once more from openrouter.ai, under Keys")),
        }
    }

    async fn gets(&self, path: &str, key: Option<HeaderValue>) -> Answer<tilee_net::Answer> {
        let mut ask = Ask::get(self.address(path));
        ask.headers.extend(key.map(|key| (header::AUTHORIZATION, key)));
        self.net.ask_configured(ask, SOON).await.map_err(|failure| self.not_there(&failure))
    }

    fn not_there(&self, why: &dyn std::fmt::Display) -> Refusal {
        self.kit.log.seldom("model.provider", &[("why", &why)]);
        Refusal::new(StatusCode::BAD_GATEWAY, "provider_away", "OpenRouter does not answer at the moment; try again in a few minutes")
    }

    fn address(&self, path: &str) -> Url {
        let mut at = self.at.clone();
        at.set_path(path);
        at
    }

    /// What it is asked for an answer, of which the account can pay all. `turn` ends once it is known what that cost.
    pub async fn question(&self, offer: &Offer, paid: &Paid, account: &Arc<str>, mut body: Value, turn: Turn) -> Answer<(Ask, Bill)> {
        let id = offer.id;
        let of = Arc::clone(account);
        let look = self.kit.look_at_all(move |everyone| Ok((store::key(everyone)?, store::spent(everyone, id, &of)?)));
        let (key, spent) = look.await?;
        // A server that lost its own secret cannot read it any more, and an administrator types it again.
        let Sealed { key } = key.and_then(|key| self.kit.unseal(PURPOSE, &key.0)).ok_or_else(no_key)?;
        let reads = tokens(body["messages"].to_string().len() + body["tools"].to_string().len()) * paid.reads;
        let most = (limit(paid) - spent - reads) / paid.writes.max(1);
        if most < ANSWER_LEAST {
            return Err(is_too_much(offer, paid));
        }
        body["max_tokens"] = json!(body["max_tokens"].as_i64().unwrap_or(most).min(most));
        let mut ask = Ask::post(self.address("api/v1/chat/completions"), "application/json", serde_json::to_vec(&body)?);
        ask.headers.insert(header::AUTHORIZATION, bearer(&key)?);
        let (kit, account, paid) = (Arc::clone(&self.kit), Arc::clone(account), paid.clone());
        Ok((ask, Bill { kit, id, account, paid, reads, writes: 0, cost: None, came: Vec::new(), turn: Some(turn) }))
    }
}

/// Whether an account that spent so much this month has nothing left to ask it anything with.
pub(crate) fn is_spent(paid: &Paid, spent: i64) -> bool {
    limit(paid) - spent < LITTLE * (paid.reads + paid.writes)
}

pub(crate) fn dollars(spent: i64) -> f64 {
    spent as f64 / DOLLAR as f64
}

fn limit(paid: &Paid) -> i64 {
    i64::from(paid.dollars) * DOLLAR
}

fn tokens(bytes: usize) -> i64 {
    i64::try_from(bytes.div_ceil(BYTES_A_TOKEN)).unwrap_or(i64::MAX)
}

fn is_too_much(offer: &Offer, Paid { dollars, .. }: &Paid) -> Refusal {
    let why = format!("what is left of this account's ${dollars} for this month is not enough for this; {} answers again next month", offer.called());
    Refusal::new(StatusCode::PAYMENT_REQUIRED, "model_spent", why)
}

fn no_key() -> Refusal {
    Refusal::conflict("model_misconfigured", "the key for this AI model cannot be read any more; an administrator types it again, in Settings, Server AI")
}

fn bearer(key: &str) -> Answer<HeaderValue> {
    let is_word = (8..=400).contains(&key.len()) && key.bytes().all(|byte| byte.is_ascii_graphic());
    let header = HeaderValue::try_from(format!("Bearer {key}")).ok().filter(|_| is_word);
    let mut header = header.ok_or_else(|| Refusal::invalid("invalid_key", "a key from OpenRouter is one word that begins with sk-or-"))?;
    header.set_sensitive(true);
    Ok(header)
}

/// What an answer costs, which is known at its end. It is counted when this is dropped, and the next answer of the account
/// begins after that. Where the answer broke off, or its reader left, it is a cautious guess.
pub(crate) struct Bill {
    kit: Arc<Kit>,
    id: Id,
    account: Arc<str>,
    paid: Paid,
    /// What it cost to read the question, as a guess.
    reads: i64,
    /// How many bytes were written.
    writes: usize,
    cost: Option<i64>,
    /// What came of an event that is not whole yet.
    came: Vec<u8>,
    turn: Option<Turn>,
}

impl Bill {
    /// The provider never heard the question, or refused to answer it: neither costs anything.
    pub fn is_free(&mut self) {
        self.cost = Some(0);
    }

    pub fn hears(&mut self, piece: &[u8]) {
        self.came.extend_from_slice(piece);
        while let Some(end) = self.came.iter().position(|byte| *byte == b'\n') {
            let line: Vec<u8> = self.came.drain(..=end).collect();
            let Some(said) = line.strip_prefix(b"data:").and_then(|data| serde_json::from_slice::<Value>(data).ok()) else { continue };
            if let Some(cost) = said["usage"]["cost"].as_f64().filter(|cost| *cost >= 0.0) {
                self.cost = Some((cost * DOLLAR as f64).ceil() as i64);
            }
            let delta = &said["choices"][0]["delta"];
            let texts = [&delta["content"], &delta["reasoning"], &delta["reasoning_content"]].into_iter().filter_map(Value::as_str).map(str::len);
            let calls = delta["tool_calls"].as_array().into_iter().flatten().filter_map(|call| call["function"]["arguments"].as_str()).map(str::len);
            self.writes += texts.chain(calls).sum::<usize>();
        }
    }
}

impl Drop for Bill {
    fn drop(&mut self) {
        if self.cost == Some(0) {
            return;
        }
        let cost = self.cost.unwrap_or_else(|| self.reads + tokens(self.writes) * self.paid.writes);
        let (kit, id, account, paid, turn) = (Arc::clone(&self.kit), self.id, Arc::clone(&self.account), self.paid.clone(), self.turn.take());
        self.kit.work.begin(async move {
            let (tells, of) = (Arc::clone(&kit), Arc::clone(&account));
            let counts = kit.change_all(move |everyone| counts(&tells, everyone, id, &of, &paid, cost));
            if let Err(why) = counts.await {
                kit.log.warn("model-not-counted", &[("account", &format_args!("@{account}")), ("error", &why)]);
            }
            drop(turn);
        });
    }
}

fn counts(kit: &Arc<Kit>, everyone: &Everyone<'_>, id: Id, account: &Arc<str>, paid: &Paid, cost: i64) -> Answer<()> {
    let before = store::spent(everyone, id, account)?;
    store::spends(everyone, id, account, cost)?;
    if is_spent(paid, before) != is_spent(paid, before + cost) {
        let (kit, accounts) = (Arc::clone(kit), vec![Arc::clone(account)]);
        everyone.after(move || kit.tell(&OfferChanged { accounts }));
    }
    Ok(())
}

/// A model as the provider lists it.
#[derive(Deserialize)]
struct Listed {
    id: String,
    name: String,
    context_length: Option<u32>,
    architecture: Architecture,
    pricing: Pricing,
    top_provider: Limits,
    #[serde(default)]
    supported_parameters: Vec<String>,
    reasoning: Option<Reasoning>,
    expiration_date: Option<String>,
}

#[derive(Deserialize)]
struct Architecture {
    #[serde(default)]
    output_modalities: Vec<String>,
}

/// In dollars for each token.
#[derive(Deserialize)]
struct Pricing {
    prompt: String,
    completion: String,
}

#[derive(Deserialize)]
struct Limits {
    max_completion_tokens: Option<u32>,
}

#[derive(Deserialize)]
struct Reasoning {
    #[serde(default)]
    mandatory: bool,
    supported_efforts: Option<Vec<String>>,
}

impl Listed {
    /// Nothing for one that is of no use here: one that calls no tools, reads little, answers with something else than text
    /// or ends soon, and what is another way to one of the others or has no price of its own.
    fn priced(self) -> Option<Priced> {
        let has = |list: &[String], word: &str| list.iter().any(|one| one == word);
        let is_of_use = has(&self.supported_parameters, "tools") && self.architecture.output_modalities == ["text"] && self.expiration_date.is_none();
        let is_itself = !self.id.contains([':', '~']);
        let context = self.context_length.filter(|context| *context >= CONTEXT_LEAST && is_of_use && is_itself)?.min(CONTEXT_MOST);
        let [reads, writes] = [&self.pricing.prompt, &self.pricing.completion].map(|price| price.parse::<f64>().ok().filter(|price| (0.0..1.0).contains(price)));
        let (reads, writes) = (reads?, writes.filter(|price| *price > 0.0)?);
        let (maker, title) = self.name.split_once(": ").unwrap_or((&self.name, &self.name));
        let at_once = self.reasoning.and_then(|reasoning| {
            let efforts = reasoning.supported_efforts.unwrap_or_default();
            let least = EFFORTS.into_iter().find(|effort| if *effort == "none" { !reasoning.mandatory } else { has(&efforts, effort) });
            least.map(str::to_owned)
        });
        let counted = |price: f64| (price * DOLLAR as f64).round() as i64;
        let a_million = |price: f64| (price * 1e9).round() / 1e3;
        Some(Priced {
            model: ServedName::try_from(self.id).ok()?,
            title: title.to_owned(),
            maker: maker.to_owned(),
            reads: a_million(reads),
            writes: a_million(writes),
            context,
            paid: Paid {
                maker: maker.to_owned(),
                answer: self.top_provider.max_completion_tokens.unwrap_or(u32::MAX),
                at_once,
                reads: counted(reads),
                writes: counted(writes),
                dollars: 0,
            },
        })
    }
}

impl Priced {
    /// Keeps it as one of the server's, for `dollars` an account and month.
    pub(crate) fn joins(self, everyone: &Everyone<'_>, dollars: u32) -> Answer<Id> {
        // Without its maker, whom nobody needs to type.
        let name = self.model.rsplit('/').next().unwrap_or_default().to_owned();
        let name = ServedName::try_from(name).unwrap_or_else(|_| self.model.clone());
        Ok(store::adds_paid(everyone, &self.model, &name, self.context, &Paid { dollars, ..self.paid })?)
    }
}
