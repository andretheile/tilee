//! The commands that the hub answers itself, in place of an agent. Anything else that begins with a slash goes to the agent.

use serde_json::{Value, json};
use tilee_kit::{Answer, Own, Refusal};
use tilee_rules::agents::Agent;
use tilee_rules::internet::Level;
use tilee_rules::said::Sentence;
use tilee_rules::say;
use tilee_rules::text::{first_units, trim};

use crate::Chat;
use crate::agents::{Report, chosen_agent};
use crate::conversation::Conversation;
use crate::message::{Message, Notice, one_of};
use crate::run::Underway;
use crate::settings::{self, Choice, Internet, Kind, Setting};

/// A message that is a command, such as `/model sonnet`.
pub(crate) struct Command {
    what: What,
    argument: String,
}

#[derive(Clone, Copy)]
enum What {
    Model,
    Effort,
    Web,
    New,
    Stop,
    Help,
}

/// What stands after the command for a setting.
enum Wanted<'a> {
    /// Nothing: the person wants to see it.
    ToSee,
    Default,
    This(&'a str),
}

impl Command {
    /// The command that the text is, if it is one of the hub's.
    pub fn of(text: &str) -> Option<Self> {
        let text = trim(text).strip_prefix('/')?;
        let (name, argument) = text.split_once(tilee_rules::text::is_space).unwrap_or((text, ""));
        let what = match name.to_ascii_lowercase().as_str() {
            "model" => What::Model,
            "effort" => What::Effort,
            "web" => What::Web,
            "new" => What::New,
            "stop" => What::Stop,
            "help" => What::Help,
            _ => return None,
        };
        Some(Self { what, argument: trim(argument).to_owned() })
    }

    pub(crate) fn takes_no_files() -> Refusal {
        Refusal::invalid("command_with_attachments", "a command of the board takes no files; send the files in a message of their own")
    }

    fn wanted(&self) -> Wanted<'_> {
        match self.argument.as_str() {
            "" => Wanted::ToSee,
            argument if ["default", "reset"].iter().any(|word| argument.eq_ignore_ascii_case(word)) => Wanted::Default,
            argument => Wanted::This(argument),
        }
    }
}

impl Chat {
    /// Does what the command says. The answer is the notice about it, which stands in the conversation then.
    pub(crate) fn obeys(&self, own: &Own<'_>, conversation: &Conversation, command: &Command) -> Answer<Value> {
        let answer = match command.what {
            What::New => return Ok(json!(self.start_anew(own, conversation.clone())?)),
            What::Help => say!("chat.help"),
            What::Stop => match Underway::of(own)?.going_in(conversation) {
                Some(run) => {
                    self.stop(own, &run.id.clone())?;
                    say!("chat.stop.stopping")
                }
                None => say!("chat.stop.nothing"),
            },
            What::Web => self.web(own, conversation, command)?,
            What::Model | What::Effort => match chosen_agent(own)? {
                // A chat about a tile has the assistant's.
                Some(agent) if matches!(command.what, What::Model) => self.model(own, agent, conversation.mode().into(), command)?,
                Some(agent) => self.effort(own, agent, conversation.mode().into(), command)?,
                None => say!("chat.command.no_agent"),
            },
        };
        let notice = Message::notice(conversation.clone(), Notice::Command, answer, own.now());
        self.say(own, None, std::slice::from_ref(&notice))?;
        Ok(json!(notice))
    }

    fn model(&self, own: &Own<'_>, agent: Agent, kind: Kind, command: &Command) -> Answer<Sentence> {
        let models = settings::models(own, agent)?;
        // The server has these, and no other that somebody could name.
        let has_only_these = agent == Agent::Server;
        let choices = match models.join(", ") {
            listed if has_only_these => say!("chat.model.only", choices = listed),
            listed if listed.is_empty() => say!("chat.model.type_name"),
            listed => say!("chat.model.choices", choices = listed),
        };
        let chosen = settings::chosen(own, agent, kind)?;
        let default = if has_only_these { models.first().cloned() } else { kind.default_of(agent).model };
        let says = |code: &str, model: &str| one_of(code, kind.as_str(), [("model", model.into())]);
        let says_own = |code: &str| one_of(code, kind.as_str(), [("agent", agent.label().into())]);
        Ok(match command.wanted() {
            Wanted::ToSee => {
                let stands = match (&chosen.model, &default) {
                    (Some(model), _) => says("chat.model.uses", model),
                    (None, Some(model)) => says("chat.model.uses_default", model),
                    (None, None) => says_own("chat.model.uses_own"),
                };
                Sentence::joined([stands, choices])
            }
            Wanted::Default => {
                self.chooses(own, Choice::run(agent, kind, Setting { model: None, ..chosen }))?;
                default.map_or_else(|| says_own("chat.model.reset_own"), |model| says("chat.model.reset", &model))
            }
            Wanted::This(name) if has_only_these => match models.iter().find(|model| model.eq_ignore_ascii_case(name)) {
                Some(model) => {
                    self.chooses(own, Choice::run(agent, kind, Setting { model: Some(model.clone()), ..chosen }))?;
                    says("chat.model.set_only", model)
                }
                None => Sentence::joined([say!("chat.model.not_there", name = first_units(name, 80)), choices]),
            },
            Wanted::This(name) => match agent.model(name) {
                Ok(model) => {
                    self.chooses(own, Choice::run(agent, kind, Setting { model: Some(model.to_string()), ..chosen }))?;
                    says("chat.model.set", &model)
                }
                Err(_) => Sentence::joined([say!("chat.model.invalid", name = first_units(name, 80)), choices]),
            },
        })
    }

    fn effort(&self, own: &Own<'_>, agent: Agent, kind: Kind, command: &Command) -> Answer<Sentence> {
        let efforts = settings::efforts(agent);
        if efforts.is_empty() {
            return Ok(say!("chat.effort.none", agent = agent.label()));
        }
        let levels = say!("chat.effort.levels", levels = efforts.join(", "));
        let (chosen, default) = (settings::chosen(own, agent, kind)?, kind.default_of(agent).effort);
        let says = |code: &str, effort: &str| one_of(code, kind.as_str(), [("effort", effort.into())]);
        let says_own = |code: &str| one_of(code, kind.as_str(), [("agent", agent.label().into())]);
        Ok(match command.wanted() {
            Wanted::ToSee => {
                let stands = match (&chosen.effort, &default) {
                    (Some(effort), _) => says("chat.effort.at", effort),
                    (None, Some(effort)) => says("chat.effort.at_default", effort),
                    (None, None) => says_own("chat.effort.at_own"),
                };
                Sentence::joined([stands, levels])
            }
            Wanted::Default => {
                self.chooses(own, Choice::run(agent, kind, Setting { effort: None, ..chosen }))?;
                says_own("chat.effort.reset")
            }
            Wanted::This(name) => match efforts.iter().find(|effort| effort.eq_ignore_ascii_case(name)) {
                Some(effort) => {
                    self.chooses(own, Choice::run(agent, kind, Setting { effort: Some((*effort).to_owned()), ..chosen }))?;
                    says("chat.effort.set", effort)
                }
                None => Sentence::joined([say!("chat.effort.invalid", name = first_units(name, 40), agent = agent.label()), levels]),
            },
        })
    }

    /// How much of the internet the assistant has. The builder always has all of it, and the routines' is among the
    /// settings.
    fn web(&self, own: &Own<'_>, conversation: &Conversation, command: &Command) -> Answer<Sentence> {
        if *conversation == Conversation::Builder {
            return Ok(say!("chat.web.builder"));
        }
        let levels = say!("chat.web.levels");
        let Internet { assistant, sites, .. } = Internet::of(own)?;
        let default = Internet::default().assistant;
        let level = match command.wanted() {
            Wanted::ToSee => assistant,
            Wanted::Default => default,
            Wanted::This(name) => match name.to_ascii_lowercase().parse() {
                Ok(level) => level,
                Err(_) => return Ok(Sentence::joined([say!("chat.web.invalid", name = first_units(name, 40)), levels])),
            },
        };
        // What the workspace really does at this level: the setting promises nothing more.
        let cannot = match chosen_agent(own)? {
            Some(agent) => Report::of(own)?.get(agent).and_then(|state| level.cannot(agent.label(), &state.internet_levels)),
            None => None,
        };
        let no_sites = (level == Level::Sites && sites.is_empty()).then(|| say!("chat.web.no_sites"));
        let means = [Some(level.means()), no_sites, cannot].into_iter().flatten();
        if matches!(command.wanted(), Wanted::ToSee) {
            let has = if level == default { say!("chat.web.has_default", level = level.as_str()) } else { say!("chat.web.has", level = level.as_str()) };
            return Ok(Sentence::joined([has].into_iter().chain(means).chain([levels])));
        }
        self.chooses(own, Choice::assistants_internet(level))?;
        Ok(Sentence::joined([say!("chat.web.set", level = level.as_str())].into_iter().chain(means)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_hubs_own_words_are_commands() {
        let read = |text: &str| Command::of(text).map(|command| command.argument);
        assert_eq!(read(" /MODEL \n sonnet [1m] ").as_deref(), Some("sonnet [1m]"));
        assert_eq!(read("/help").as_deref(), Some(""));
        for other in ["model", "/", "/review it", "/models", "/new-thing", "// new", "/ new", "say /new"] {
            assert_eq!(read(other), None, "{other}");
        }
    }

    #[test]
    fn every_answer_has_its_sentence() {
        let of_model = ["model.uses", "model.uses_default", "model.uses_own", "model.reset", "model.reset_own", "model.set", "model.set_only"];
        let of_effort = ["effort.at", "effort.at_default", "effort.at_own", "effort.reset", "effort.set"];
        for code in of_model.into_iter().chain(of_effort) {
            for kind in ["assistant", "builder"] {
                one_of(&format!("chat.{code}"), kind, []);
            }
        }
    }
}
