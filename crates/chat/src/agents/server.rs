//! The server's own AI: the open model that the server has, for every account or for chosen ones alone. Nobody signs in to
//! it. The runner says whether the program that works with it is in the workspace, and the hub whether the account may use it.

use tilee_kit::{Answer, Everyone};
use tilee_rules::agents::{Agent, ServedName};
use tilee_storage::Outcome;

use super::{Report, State};
use crate::Chat;

impl Chat {
    /// What the model of this server is called, if it has one.
    #[must_use]
    pub fn model_name(&self) -> Option<&ServedName> {
        self.model.as_ref().map(|model| model.name())
    }

    /// The same for an account, which may be one that is not to use it.
    pub fn model_for(&self, everyone: &Everyone<'_>, account: &str) -> Answer<Option<&ServedName>> {
        Ok(if everyone.may_use_model(account)? { self.model_name() } else { None })
    }

    /// Whether the server's AI is there for an account, as far as its workspace said.
    pub async fn has_server_ai(&self, account: &str) -> Answer<bool> {
        self.kit.look(account, |own| Ok(Report::of(own)?.get(Agent::Server).is_some_and(State::is_signed_in))).await
    }

    /// Lets every account use the server's model, or those alone that it is given to.
    pub fn lets_use_model(&self, everyone: &Everyone<'_>, for_chosen: bool) -> Answer<()> {
        if everyone.set_model_for_chosen(for_chosen)? {
            self.offers_anew(everyone, everyone.accounts()?.into_iter().map(|listed| listed.account.id).collect());
        }
        Ok(())
    }

    /// Gives an account the server's model for when only chosen ones have it, or takes it back.
    pub fn gives_model(&self, everyone: &Everyone<'_>, account: &str, on: bool) -> Answer<Outcome<()>> {
        let given = everyone.give_model(account, on)?;
        if given == Ok(true) {
            self.offers_anew(everyone, vec![account.to_owned()]);
        }
        Ok(given.map(drop))
    }

    /// Has the accounts hear whether the server's AI is there for them.
    fn offers_anew(&self, everyone: &Everyone<'_>, accounts: Vec<String>) {
        let chat = self.clone();
        everyone.after(move || {
            let kit = chat.kit.clone();
            kit.work.begin(async move {
                for account in accounts {
                    if let Err(refusal) = chat.hears_of_offer(&account, None).await {
                        chat.kit.log.warn("server-ai-not-offered", &[("account", &format_args!("@{account}")), ("error", &refusal)]);
                    }
                }
            });
        });
    }

    /// Keeps what the runner says of its agents, or once more what it said last, with whether the server's AI is there.
    pub(super) async fn hears_of_offer(&self, account: &str, report: Option<Report>) -> Answer<()> {
        let (chat, of) = (self.clone(), account.to_owned());
        let hears = self.clone();
        let change = self.kit.change_if(
            account,
            move |everyone| Ok(chat.model_for(everyone, &of)?.is_some()),
            move |own, is_offered| {
                let Some(report) = report.map_or_else(|| Report::last(own), |report| Ok(Some(report)))? else { return Ok(()) };
                hears.hears_of_agents(own, &report.offers(Agent::Server, is_offered))
            },
        );
        change.await
    }
}
