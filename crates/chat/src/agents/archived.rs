//! What an account's archive has of its agents: which one answers, how each is started, and for how long it may stay.

use serde::{Deserialize, Serialize};
use tilee_kit::archive::{self, About, How, Item, Says, With};
use tilee_kit::{Account, Answer, Everyone, Own, Time};
use tilee_rules::agents::Agent;
use tilee_rules::internet::Site;

use super::Chosen;
use super::access::Access;
use crate::archived::each_once;
use crate::settings::{Internet, Settings};

#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Archived {
    agents: Decided,
}

/// The records as they are kept.
#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Decided {
    chosen: Option<Chosen>,
    settings: Vec<Settings>,
    internet: Option<Internet>,
    access: Vec<Access>,
}

impl archive::Archived for Archived {
    const FIELDS: &'static [&'static str] = &["agents"];

    fn take_own(&mut self, own: &Account<'_>, with: With) -> Answer<()> {
        // One that is offered no more is not looked at.
        let access = Agent::ALL.into_iter().filter_map(|agent| own.get::<Access>(agent.as_str()).transpose());
        self.agents = Decided {
            chosen: Chosen::of(own)?.map(|(agent, by)| Chosen { agent: agent.to_string(), by }),
            settings: Agent::ALL.into_iter().filter_map(|agent| own.get(agent.as_str()).transpose()).collect::<Result<_, _>>()?,
            internet: own.get("")?,
            access: access.map(|access| Ok(believed(access?, with))).collect::<Answer<_>>()?,
        };
        Ok(())
    }

    fn is_right(&self) -> Result<(), String> {
        let Decided { chosen, settings, internet, access } = &self.agents;
        if chosen.as_ref().is_some_and(|chosen| chosen.agent.parse::<Agent>().is_err()) {
            return Err("agents.chosen.agent: not an agent".into());
        }
        each_once(settings.iter().map(|settings| settings.agent), "the settings of the agent")?;
        each_once(access.iter().map(|access| access.agent), "the access of the agent")?;
        if internet.as_ref().is_some_and(|internet| internet.sites.len() > Site::MAX) {
            return Err(format!("agents.internet.sites: more than {}", Site::MAX));
        }
        Ok(())
    }

    fn about(&self, _: With, now: Time) -> About {
        let ended = self.agents.access.iter().filter(|access| access.is_signed_in() && access.is_time_up(now));
        About { told: vec![("loginsEnded", ended.map(|access| home(access.agent)).collect::<Vec<_>>().into())], ..About::default() }
    }

    fn says(&self, _: &Everyone<'_>, how: &How) -> Answer<Says> {
        let is_left_out = self.agents.internet.is_some() && !how.is_restore;
        let left_out = is_left_out.then(|| Item { tile: None, text: "the internet levels of the agents come back to their defaults".into() });
        Ok(Says { left_out: left_out.into_iter().collect(), ..Says::default() })
    }

    /// What the workspace said of its agents stays: it may be that of the new one already.
    fn put_own(&self, own: &Own<'_>, how: &How) -> Answer<()> {
        let Decided { chosen, settings, internet, access } = &self.agents;
        if let Some(chosen) = chosen {
            own.put(chosen)?;
        }
        for agent in Agent::ALL {
            own.delete::<Settings>(agent.as_str())?;
        }
        for settings in settings {
            own.put(&settings.known())?;
        }
        match internet {
            Some(internet) if how.is_restore => own.put(internet)?,
            _ => drop(own.delete::<Internet>("")?),
        }
        for access in access {
            own.put(&believed(access.clone(), how.with))?;
        }
        Ok(())
    }
}

/// The end of a sign-in goes with its login and never without it.
fn believed(access: Access, with: With) -> Access {
    if with.logins { access } else { access.of_nobody() }
}

/// Where the agent's CLI has its login in a workspace.
fn home(agent: Agent) -> &'static str {
    match agent {
        Agent::Antigravity => "agy",
        _ => agent.as_str(),
    }
}
