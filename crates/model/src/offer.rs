//! Who may use which of the server's models, and how each stands. That is answered here alone: every area asks for the
//! [`Offers`] of an account, and hears by [`OfferChanged`] when they are others.

use std::sync::Arc;

use schemars::JsonSchema;
use serde::Serialize;
use tilee_kit::{Answer, Everyone, Refusal};
use tilee_rules::agents::{ModelKey, ServedModel, ServedName};

use crate::store::{self, Has, Id, Kept, Serves};
use crate::{ANSWER_MOST, Models, paid};

/// One of the server's models, as whoever may use it has it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[schemars(rename = "ServerAi")]
pub struct Offer {
    /// Its own name, by which it is chosen. No two of a server have the same.
    pub model: ServedName,
    /// What people here call it, where an administrator gave it another name.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// Where it runs, and so who could read along.
    pub on: On,
    pub stands: Stands,
    #[serde(skip)]
    pub(crate) id: Id,
    #[serde(skip)]
    pub(crate) needs: Needs,
}

/// Where a model runs.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(tag = "is", rename_all = "lowercase")]
#[schemars(rename = "ServerAiOn")]
pub enum On {
    /// Where whoever runs the server set it up.
    Server,
    /// On a computer that an administrator connected.
    Computer { name: String },
    /// At the company that made it, or another one, through the provider that whoever runs the server pays.
    Provider {
        maker: String,
        /// What each account can spend on it a month.
        dollars: u32,
    },
}

/// Whether it answers.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "ServerAiStands")]
pub enum Stands {
    There,
    /// The computer that has it is switched off, asleep or without a network.
    Away,
    /// That computer still gets the model for the first time, so nobody ever had an answer.
    Comes,
    /// The account has used up what it can spend on it this month.
    Spent,
}

/// What a request to it has to keep to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Needs {
    /// By which it is known where it runs.
    pub asks: ServedName,
    /// How many tokens a conversation and its next answer have together. None while nobody can know.
    pub context: Option<u32>,
    pub paid: Option<store::Paid>,
}

impl Needs {
    /// How many tokens an answer has at most.
    pub fn answer(&self) -> u32 {
        let most = self.paid.as_ref().map_or(ANSWER_MOST, |paid| paid.answer.min(ANSWER_MOST));
        self.context.map_or(most, |context| (context / 4).min(most))
    }
}

impl Offer {
    /// What it is called to people.
    #[must_use]
    pub fn called(&self) -> &str {
        self.title.as_deref().unwrap_or(&self.model)
    }

    /// What a run needs to use it, with the key that was made for this run. Nothing while it is still coming.
    #[must_use]
    pub fn with(&self, key: ModelKey) -> Option<ServedModel> {
        Some(ServedModel { name: self.model.clone(), context: self.needs.context?, answer: self.needs.answer(), key })
    }
}

/// Those that an account may use. The first is the one that it has until it chooses.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(transparent)]
#[schemars(inline)]
pub struct Offers(Vec<Offer>);

impl Offers {
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn iter(&self) -> impl Iterator<Item = &Offer> {
        self.0.iter()
    }

    /// The one of this name, or the first where none is named. None where that one is not theirs, or no longer: another
    /// takes its place only once they say so, as it may run elsewhere.
    #[must_use]
    pub fn named(&self, name: Option<&str>) -> Option<&Offer> {
        match name {
            Some(name) => self.0.iter().find(|offer| *offer.model == *name),
            None => self.0.first(),
        }
    }

    /// The same, for whoever wants to use it.
    pub fn wanted(&self, name: Option<&str>) -> Answer<&Offer> {
        let not_theirs = || Refusal::forbidden("model_not_yours", "whoever runs this server does not let this account use that AI model, or the server has it no longer");
        self.named(name).ok_or_else(not_theirs)
    }
}

/// News: the server's models are others for these accounts, stand otherwise, or are theirs only now or no longer. For some of
/// them they may be as they were.
#[derive(Clone, Debug)]
pub struct OfferChanged {
    pub accounts: Vec<Arc<str>>,
}

impl Models {
    /// Those that this account may use.
    pub fn offers(&self, everyone: &Everyone<'_>, account: &str) -> Answer<Offers> {
        let of = store::of(everyone, account)?.into_iter();
        Ok(Offers(of.filter_map(|kept| self.offer(everyone, account, kept).transpose()).collect::<Answer<_>>()?))
    }

    /// The one that an account wants to use, by its name, or the one that it has until it chooses; or that it cannot.
    pub fn offered(&self, everyone: &Everyone<'_>, account: &str, name: Option<&str>) -> Answer<Offer> {
        self.offers(everyone, account)?.wanted(name).cloned()
    }

    fn offer(&self, everyone: &Everyone<'_>, account: &str, kept: Kept) -> Answer<Option<Offer>> {
        let Kept { id, has, serves: Some(Serves { name, asks, context }), title, .. } = kept else { return Ok(None) };
        let mut needs = Needs { asks, context, paid: None };
        let (on, stands) = match has {
            Has::Program => (On::Server, Stands::There),
            Has::Computer { name, .. } => {
                let stands = match context {
                    None => Stands::Comes,
                    Some(_) if self.0.computers.is_there(id) => Stands::There,
                    Some(_) => Stands::Away,
                };
                (On::Computer { name }, stands)
            }
            Has::Provider(of) => {
                let stands = if paid::is_spent(&of, store::spent(everyone, id, account)?) { Stands::Spent } else { Stands::There };
                let on = On::Provider { maker: of.maker.clone(), dollars: of.dollars };
                needs.paid = Some(of);
                (on, stands)
            }
        };
        Ok(Some(Offer { model: name, title, on, stands, id, needs }))
    }
}
