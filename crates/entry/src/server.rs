use std::sync::Arc;

use serde_json::{Value, json};
use tilee_events::Events;
use tilee_kit::secrets::{ServerSecret, hash, random_secret};
use tilee_log::Log;
use tilee_storage::{Clock, Directory, Everyone, Result};

use crate::mail::Mail;

/// The server that people get into: what every way in needs of it, and where each of them ends.
#[derive(Clone)]
pub struct Server {
    /// What it is called, for people to read.
    pub name: String,
    pub secret: Arc<ServerSecret>,
    pub directory: Arc<Directory>,
    pub clock: Clock,
    pub mail: Arc<dyn Mail>,
    /// `None` while nobody watches.
    pub events: Option<Arc<Events>>,
    pub log: Log,
}

/// How somebody came in, as the events of the server name it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Way {
    Passkey,
}

impl Way {
    const fn name(self) -> &'static str {
        match self {
            Self::Passkey => "passkey",
        }
    }
}

/// A session that began. Its secret is for the browser alone: the server keeps the hash.
#[derive(Debug, PartialEq, Eq)]
pub struct Session {
    pub person: String,
    pub secret: String,
}

impl Server {
    /// Begins the session of a person who proved who they are. `None` for an account that nobody may sign in to now, such
    /// as a suspended one.
    pub(crate) fn begin_session(&self, everyone: &Everyone<'_>, person: &str, way: Way) -> Result<Option<Session>> {
        let secret = random_secret();
        if !everyone.start_session(person, &hash(&secret))? {
            return Ok(None);
        }
        let (events, account) = (self.events.clone(), person.to_owned());
        everyone.after(move || tell(events.as_deref(), "signin.done", account.into(), way));
        Ok(Some(Session { person: person.to_owned(), secret }))
    }

    /// Notes that somebody was not who they said. `person` is the account they meant, where that is known.
    pub(crate) fn refused(&self, person: Option<&str>, way: Way) {
        tell(self.events.as_deref(), "signin.refused", person.into(), way);
    }
}

fn tell(events: Option<&Events>, event: &str, account: Value, way: Way) {
    let (Some(events), Value::Object(fields)) = (events, json!({ "account": account, "how": way.name() })) else { return };
    let told = events.tell(event, fields);
    debug_assert!(told.is_ok(), "{told:?}");
}
