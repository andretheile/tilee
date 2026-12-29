//! The server's own AI as one of the agents. Nobody signs in to it: the runner says whether the program that works with it is in
//! the workspace, and the server's model for whom it is there.

use std::sync::Arc;

use tilee_kit::live::{Event, Topic};
use tilee_kit::{Answer, Everyone};
use tilee_model::Offer;
use tilee_rules::agents::Agent;

use super::{Report, State};
use crate::Chat;

impl Chat {
    /// As this account has it. Nothing where there is none for it.
    pub(crate) fn server_ai(&self, everyone: &Everyone<'_>, account: &str) -> Answer<Option<Offer>> {
        self.model.as_ref().map_or(Ok(None), |model| model.offer(everyone, account))
    }

    /// Whether the server's AI is there for an account, as far as its workspace said.
    pub async fn has_server_ai(&self, account: &str) -> Answer<bool> {
        self.kit.look(account, |own| Ok(Report::of(own)?.get(Agent::Server).is_some_and(State::is_signed_in))).await
    }

    /// The server's AI is another one for these accounts, and with that the agents that they have.
    pub(crate) fn hears_of_offers(&self, accounts: Vec<Arc<str>>) {
        let chat = self.clone();
        self.kit.work.begin(async move {
            for account in accounts {
                if let Err(refusal) = chat.hears_of_offer(&account, None).await {
                    chat.kit.log.warn("server-ai-not-offered", &[("account", &format_args!("@{account}")), ("error", &refusal)]);
                }
                // Also where the same agents are there as before, but the model is another one, or answers only now.
                chat.kit.live.tell(&Topic::Account(account), &Event::changed("agents"));
            }
        });
    }

    /// Keeps what the runner says of its agents, or once more what it said last, with whether the server's AI is there.
    pub(super) async fn hears_of_offer(&self, account: &str, report: Option<Report>) -> Answer<()> {
        let (chat, of) = (self.clone(), account.to_owned());
        let hears = self.clone();
        let change = self.kit.change_if(
            account,
            move |everyone| Ok(chat.server_ai(everyone, &of)?.is_some()),
            move |own, is_offered| {
                let Some(report) = report.map_or_else(|| Report::last(own), |report| Ok(Some(report)))? else { return Ok(()) };
                hears.hears_of_agents(own, report.offers(Agent::Server, is_offered))
            },
        );
        change.await
    }
}
