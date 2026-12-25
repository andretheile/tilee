//! In which session of an agent each conversation is, so that the next message goes on with it, after a new start of the
//! workspace too. The runner keeps the names in `~/.board-runner/sessions.json`, and nothing that was said.

use std::io;
use std::path::PathBuf;

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tilee_clock::Clock;
use tilee_log::Log;
use tilee_rules::agents::Agent;

use super::heard::is_session;
use crate::own_file::{OwnFile, VersionOne};

/// The conversations that were gone on with last. An older one begins anew.
const MOST: usize = 100;

pub struct Sessions {
    file: OwnFile<Kept>,
    kept: Kept,
    log: Log,
}

#[derive(Default, Serialize, Deserialize)]
struct Kept {
    version: VersionOne,
    /// The latest one last. A workspace that was brought from elsewhere may have anything here, so each is read by itself.
    conversations: IndexMap<String, Value>,
}

impl Sessions {
    pub fn open(file: PathBuf, log: Log) -> io::Result<Self> {
        let (file, kept) = OwnFile::open(file, &log)?;
        Ok(Self { file, kept: kept.ok().flatten().unwrap_or_default(), log })
    }

    /// The session that a conversation is in with an agent.
    pub fn of(&self, conversation: &str, agent: Agent) -> Option<&str> {
        self.kept.conversations.get(conversation)?["agents"][agent.as_str()].as_str().filter(|session| is_session(session))
    }

    pub fn keep(&mut self, conversation: &str, agent: Agent, session: &str) {
        let before = self.kept.conversations.shift_remove(conversation);
        let mut agents: Map<String, Value> = before.and_then(|before| before.get("agents")?.as_object().cloned()).unwrap_or_default();
        agents.insert(agent.to_string(), session.into());
        self.kept.conversations.insert(conversation.to_owned(), json!({ "updatedAt": Clock::new().now(), "agents": agents }));
        while self.kept.conversations.len() > MOST {
            self.kept.conversations.shift_remove_index(0);
        }
        self.write();
    }

    /// The conversations that it has any of.
    pub fn conversations(&self) -> Vec<String> {
        self.kept.conversations.keys().cloned().collect()
    }

    /// Every session with an agent that a conversation goes on in.
    pub fn with(&self, agent: Agent) -> Vec<String> {
        self.kept.conversations.keys().filter_map(|conversation| self.of(conversation, agent)).map(str::to_owned).collect()
    }

    /// These conversations are over, and nothing of them is known any more.
    pub fn drop_all(&mut self, over: &[String]) {
        let before = self.kept.conversations.len();
        self.kept.conversations.retain(|conversation, _| !over.contains(conversation));
        if self.kept.conversations.len() < before {
            self.write();
        }
    }

    /// The conversation begins anew with an agent.
    pub fn forget(&mut self, conversation: &str, agent: Agent) {
        self.forget_where(agent, |other| other == conversation);
    }

    /// Every conversation does.
    pub fn forget_all(&mut self, agent: Agent) {
        self.forget_where(agent, |_| true);
    }

    fn forget_where(&mut self, agent: Agent, is_it: impl Fn(&str) -> bool) {
        let conversations = self.kept.conversations.iter_mut().filter(|(name, _)| is_it(name));
        let agents = conversations.filter_map(|(_, conversation)| conversation.get_mut("agents")?.as_object_mut());
        let forgotten = agents.filter_map(|agents| agents.remove(agent.as_str())).count();
        if forgotten > 0 {
            self.write();
        }
    }

    /// Where that fails, they are known for as long as the runner runs.
    fn write(&self) {
        if let Err(error) = self.file.write(&self.kept) {
            self.log.warn("run.session-not-kept", &[("error", &error)]);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_conversation_goes_on_in_its_session_after_a_new_start() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("sessions.json");
        let open = || Sessions::open(file.clone(), Log::new(Box::new(drop))).unwrap();
        let mut sessions = open();
        sessions.keep("builder", Agent::Claude, "s-1");
        sessions.keep("builder", Agent::Codex, "s-2");
        sessions.keep("assistant:tile", Agent::Claude, "s-3");
        let mut sessions = open();
        assert_eq!((sessions.of("builder", Agent::Claude), sessions.of("builder", Agent::Codex), sessions.of("builder", Agent::Grok)), (Some("s-1"), Some("s-2"), None));
        sessions.forget("builder", Agent::Codex);
        assert_eq!((sessions.of("builder", Agent::Claude), sessions.of("builder", Agent::Codex)), (Some("s-1"), None));
        sessions.forget_all(Agent::Claude);
        let mut sessions = open();
        assert_eq!((sessions.of("builder", Agent::Claude), sessions.of("assistant:tile", Agent::Claude)), (None, None));

        for number in 0..=MOST {
            sessions.keep(&format!("c{number}"), Agent::Claude, "s");
        }
        sessions.keep("c1", Agent::Claude, "s");
        sessions.keep("new", Agent::Claude, "s");
        assert_eq!((sessions.of("c1", Agent::Claude), sessions.of("c2", Agent::Claude), sessions.kept.conversations.len()), (Some("s"), None, MOST));
    }

    #[test]
    fn a_conversation_that_is_over_leaves_no_session() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("sessions.json");
        let open = || Sessions::open(file.clone(), Log::new(Box::new(drop))).unwrap();
        let mut sessions = open();
        for (conversation, agent, session) in [("a", Agent::Claude, "s-1"), ("a", Agent::Codex, "s-2"), ("b", Agent::Claude, "s-3")] {
            sessions.keep(conversation, agent, session);
        }
        assert_eq!((sessions.conversations(), sessions.with(Agent::Claude)), (vec!["a".into(), "b".into()], vec!["s-1".into(), "s-3".into()]));
        sessions.drop_all(&["a".into(), "never there".into()]);
        let sessions = open();
        assert_eq!((sessions.conversations(), sessions.with(Agent::Claude), sessions.with(Agent::Codex)), (vec!["b".into()], vec!["s-3".into()], vec![]));
    }

    #[test]
    fn what_can_be_no_session_is_none() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("sessions.json");
        let kept = json!({ "version": 1, "conversations": { "a": { "agents": { "claude": "--dangerous", "codex": 7 } }, "b": 3, "c": { "agents": { "claude": "s-1" } } } });
        std::fs::write(&file, kept.to_string()).unwrap();
        let mut sessions = Sessions::open(file, Log::new(Box::new(drop))).unwrap();
        assert_eq!(["a", "b", "c", "d"].map(|name| sessions.of(name, Agent::Claude)), [None, None, Some("s-1"), None]);
        sessions.keep("b", Agent::Claude, "s-2");
        sessions.forget_all(Agent::Claude);
        assert_eq!(sessions.of("b", Agent::Claude), None);
    }
}
