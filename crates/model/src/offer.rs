//! For whom the server's AI is there, and how it stands. That is answered here alone: every area asks for the [`Offer`] of an
//! account, and hears by [`OfferChanged`] when it is another one.

use std::sync::Arc;

use schemars::JsonSchema;
use serde::Serialize;
use tilee_kit::{Answer, Everyone, Kit, Refusal};
use tilee_rules::agents::ServedName;
use tilee_storage::Outcome;

use crate::Model;

/// The server's own AI, as whoever may use it has it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[schemars(rename = "ServerAi")]
pub struct Offer {
    /// What its model is called.
    pub model: ServedName,
    pub stands: Stands,
}

/// Whether it answers.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "ServerAiStands")]
pub enum Stands {
    There,
    /// The computer that has the model is switched off, asleep or without a network.
    Away,
    /// That computer still gets the model for the first time, so nobody ever had an answer.
    Comes,
}

/// News: the server's AI is another one for these accounts, stands otherwise, or is theirs only now or no longer. For some of
/// them it may be as it was.
#[derive(Clone, Debug)]
pub struct OfferChanged {
    pub accounts: Vec<Arc<str>>,
}

impl Model {
    /// The server's AI as this account has it. Nothing where there is none, or where the account is not to use it.
    pub fn offer(&self, everyone: &Everyone<'_>, account: &str) -> Answer<Option<Offer>> {
        Ok(if everyone.may_use_model(account)? { self.stands() } else { None })
    }

    /// The same for an account that wants to use it, or why it cannot.
    pub fn offered(&self, everyone: &Everyone<'_>, account: &str) -> Answer<Offer> {
        let offer = self.stands().ok_or_else(none)?;
        if everyone.may_use_model(account)? { Ok(offer) } else { Err(Refusal::forbidden("model_not_yours", "whoever runs this server does not let this account use its AI")) }
    }

    /// Lets every account use it, or those alone that it is given to.
    pub fn keeps_to_chosen(&self, everyone: &Everyone<'_>, on: bool) -> Answer<()> {
        self.stands().ok_or_else(none)?;
        if everyone.set_model_for_chosen(on)? {
            self.tells_after(everyone, all(everyone)?);
        }
        Ok(())
    }

    /// Gives it to an account for when only chosen ones may use it, or takes it back.
    pub fn gives(&self, everyone: &Everyone<'_>, account: &str, on: bool) -> Answer<Outcome<()>> {
        self.stands().ok_or_else(none)?;
        let given = everyone.give_model(account, on)?;
        if given == Ok(true) {
            self.tells_after(everyone, vec![account.into()]);
        }
        Ok(given.map(drop))
    }

    /// Tells it once this change is kept.
    fn tells_after(&self, everyone: &Everyone<'_>, accounts: Vec<Arc<str>>) {
        let kit = Arc::clone(&self.0.kit);
        everyone.after(move || kit.tell(&OfferChanged { accounts }));
    }
}

/// Tells that it is another one for the whole server, or stands otherwise.
pub(crate) fn is_other_for_all(kit: &Arc<Kit>) {
    let tells = Arc::clone(kit);
    kit.work.begin(async move {
        match tells.look_at_all(|everyone| Ok(all(everyone)?)).await {
            Ok(accounts) => tells.tell(&OfferChanged { accounts }),
            Err(refusal) => tells.log.warn("server-ai-not-offered", &[("error", &refusal)]),
        }
    });
}

fn all(everyone: &Everyone<'_>) -> tilee_storage::Result<Vec<Arc<str>>> {
    Ok(everyone.accounts()?.into_iter().map(|listed| listed.account.id.into()).collect())
}

fn none() -> Refusal {
    Refusal::missing("no_model", "this server has no AI of its own")
}
