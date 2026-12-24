//! What a script on the server learns of an account's agents.

use tilee_kit::{Commands, Failed, Order};

use super::NoAgent;
use super::access::Access;
use super::report::{Report, State};

/// What an operator, or a script of theirs, asks about the agents of an account.
#[must_use]
pub fn commands() -> Commands {
    Commands::new().at(
        "agents <handle>",
        "What the account's runner last reported of its agents, for scripts: \"reported <time>\" or \"reported never\", then \"<agent> signed-in\", \"signed-out\", \"unknown\" or \
         \"not-installed\", with \"time-up\" or \"paused\" after it when so. scripts/update-workspaces asks this and what is in use.",
        agents,
    )
}

async fn agents(order: Order) -> Result<(), Failed> {
    let account = order.account().await?;
    let look = order.kit.look(&account.id, |own| {
        let Some(report) = own.get::<Report>("")? else { return Ok(vec!["reported never".to_owned()]) };
        let mut lines = vec![format!("reported {}", report.at)];
        for (agent, state) in report.agents() {
            let stands = match state {
                State { installed: false, .. } => "not-installed",
                State { signed_in: Some(true), .. } => "signed-in",
                State { signed_in: Some(false), .. } => "signed-out",
                State { signed_in: None, .. } => "unknown",
            };
            let but = match Access::of(own, agent)?.holds_back(own.now()) {
                Some(NoAgent::TimeUp(_)) => " time-up",
                Some(NoAgent::Paused(_)) => " paused",
                _ => "",
            };
            lines.push(format!("{agent} {stands}{but}"));
        }
        Ok(lines)
    });
    for line in look.await? {
        order.out(line);
    }
    Ok(())
}
