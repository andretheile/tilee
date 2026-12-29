//! What an operator, or a script on the server, asks of an account's agents.

use tilee_kit::{Commands, Failed, Order};

use super::report::Stands;
use super::{Access, NoAgent, Report};

pub fn commands() -> Commands {
    Commands::new().at(
        "agents <handle>",
        "What the account's runner last reported of its agents, for scripts: \"reported <time>\" or \"reported never\", then \"<agent> signed-in\", \"signed-out\", \
         \"unknown\" or \"not-installed\", with \"time-up\" or \"paused\" after it when so, and \"being-installed\" while its program is fetched. \
         scripts/update-workspaces asks both.",
        agents,
    )
}

async fn agents(order: Order) -> Result<(), Failed> {
    let account = order.account().await?;
    let lines = order.kit.look(&account.id, |own| {
        let Some(report) = Report::last(own)? else { return Ok(vec!["reported never".to_owned()]) };
        let mut lines = vec![format!("reported {}", report.at())];
        // The server's AI has no sign-in: it is there, or not.
        for (agent, state) in report.agents().filter(|(agent, state)| agent.has_sign_in() || state.is_signed_in()) {
            let stands = match (state.installed, state.signed_in) {
                (false, _) => "not-installed",
                (true, Some(true)) => "signed-in",
                (true, Some(false)) => "signed-out",
                (true, None) => "unknown",
            };
            let held_back = match Access::of(own, agent)?.holds_back(own.now()) {
                Some(NoAgent::TimeUp(_)) => " time-up",
                Some(NoAgent::Paused(_)) => " paused",
                _ => "",
            };
            let comes = if state.program.is_some_and(|program| program.stands == Stands::Comes) { " being-installed" } else { "" };
            lines.push(format!("{agent} {stands}{held_back}{comes}"));
        }
        Ok(lines)
    });
    for line in lines.await? {
        order.out(line);
    }
    Ok(())
}
