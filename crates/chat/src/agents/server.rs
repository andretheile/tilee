//! The server's own AI: the open model that the server has, for every account or for chosen ones alone. Nobody signs in to
//! it. The runner says whether the program that works with it is in the workspace, and the hub whether the account may use it.

use tilee_kit::live::{Event, Topic};
use tilee_kit::{Answer, Everyone};
use tilee_model::{Computer, ComputerChanged};
use tilee_rules::agents::{Agent, ServedName};
use tilee_storage::Outcome;

use super::{Report, State};
use crate::Chat;

impl Chat {
    /// What the model of this server is called, if it has one.
    #[must_use]
    pub fn model_name(&self) -> Option<ServedName> {
        self.model.as_ref()?.name()
    }

    /// The computer that has that model still gets it for the first time.
    #[must_use]
    pub fn model_comes(&self) -> bool {
        self.model.as_ref().is_some_and(tilee_model::Model::is_coming)
    }

    /// The computer that may have that model. Nothing where the operator said what has it.
    #[must_use]
    pub fn computer(&self) -> Option<&Computer> {
        self.model.as_ref()?.computer()
    }

    /// Another computer has the server's model, or this one another model.
    pub(crate) fn hears_of_computer(&self, changed: &ComputerChanged) {
        if changed.other_model {
            let chat = self.clone();
            self.kit.work.begin(async move {
                match chat.kit.look_at_all(|everyone| Ok(all(everyone)?)).await {
                    Ok(accounts) => chat.offers_anew(accounts).await,
                    Err(refusal) => chat.kit.log.warn("server-ai-not-offered", &[("error", &refusal)]),
                }
            });
        }
    }

    /// The same for an account, which may be one that is not to use it.
    pub fn model_for(&self, everyone: &Everyone<'_>, account: &str) -> Answer<Option<ServedName>> {
        Ok(if everyone.may_use_model(account)? { self.model_name() } else { None })
    }

    /// Whether the server's AI is there for an account, as far as its workspace said.
    pub async fn has_server_ai(&self, account: &str) -> Answer<bool> {
        self.kit.look(account, |own| Ok(Report::of(own)?.get(Agent::Server).is_some_and(State::is_signed_in))).await
    }

    /// Lets every account use the server's model, or those alone that it is given to.
    pub fn lets_use_model(&self, everyone: &Everyone<'_>, for_chosen: bool) -> Answer<()> {
        if everyone.set_model_for_chosen(for_chosen)? {
            self.offers_anew_after(everyone, all(everyone)?);
        }
        Ok(())
    }

    /// Gives an account the server's model for when only chosen ones have it, or takes it back.
    pub fn gives_model(&self, everyone: &Everyone<'_>, account: &str, on: bool) -> Answer<Outcome<()>> {
        let given = everyone.give_model(account, on)?;
        if given == Ok(true) {
            self.offers_anew_after(everyone, vec![account.to_owned()]);
        }
        Ok(given.map(drop))
    }

    /// Has the accounts hear whether the server's AI is there for them, once this change is kept.
    fn offers_anew_after(&self, everyone: &Everyone<'_>, accounts: Vec<String>) {
        let chat = self.clone();
        everyone.after(move || {
            let kit = chat.kit.clone();
            kit.work.begin(async move { chat.offers_anew(accounts).await });
        });
    }

    async fn offers_anew(&self, accounts: Vec<String>) {
        for account in accounts {
            // For its pages, which have a way to the plain chat with it, and for that chat's.
            self.kit.live.tell(&Topic::Account(account.as_str().into()), &Event::changed("server-ai"));
            self.kit.live.tell(&Topic::Talks(account.as_str().into()), &Event::changed("talks"));
            if let Err(refusal) = self.hears_of_offer(&account, None).await {
                self.kit.log.warn("server-ai-not-offered", &[("account", &format_args!("@{account}")), ("error", &refusal)]);
            }
            // Also where the same agents are there as before, but the model is another one, or answers only now.
            self.kit.live.tell(&Topic::Account(account.into()), &Event::changed("agents"));
        }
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
                hears.hears_of_agents(own, report.offers(Agent::Server, is_offered))
            },
        );
        change.await
    }
}

fn all(everyone: &Everyone<'_>) -> tilee_storage::Result<Vec<String>> {
    Ok(everyone.accounts()?.into_iter().map(|listed| listed.account.id).collect())
}
