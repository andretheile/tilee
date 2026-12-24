//! Which events there are, and what stands in each. docs/events.md is this list for people; a test keeps the two the same.

use serde_json::{Map, Value};
use tilee_servers::ServerName;

/// A kind of event.
#[derive(Debug, PartialEq, Eq)]
pub struct Kind {
    pub name: &'static str,
    pub fields: &'static [Field],
    /// Told together once a minute, with how often it happened: what somebody could make happen as often as they like.
    pub counted: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Field {
    pub name: &'static str,
    pub is: Is,
}

/// Everything that a field can be. There is no field for a text, so nothing that a person wrote can stand in an event.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Is {
    /// An account of this server, by its name in the events.
    Account,
    /// The same, or nothing where no account is known.
    AccountIfKnown,
    /// Another server's name.
    Server,
    /// The same, or nothing where none proved to be it.
    ServerIfProven,
    /// One of these words.
    OneOf(&'static [&'static str]),
    /// A whole number from 0.
    Number,
}

const fn each(name: &'static str, fields: &'static [Field]) -> Kind {
    Kind { name, fields, counted: false }
}

const fn counted(name: &'static str, fields: &'static [Field]) -> Kind {
    Kind { name, fields, counted: true }
}

const fn field(name: &'static str, is: Is) -> Field {
    Field { name, is }
}

const ACCOUNT: Field = field("account", Is::Account);
const SERVER: Field = field("server", Is::Server);
/// Who can see a tile from now on.
const SHARED: Field = field("with", Is::OneOf(&["person", "list", "everyone", "page", "link"]));
/// Who no longer can.
const UNSHARED: Field = field("with", Is::OneOf(&["person", "list", "everyone", "page", "link", "all"]));
/// How a share between two servers stands from now on.
const NOW: Field = field("now", Is::OneOf(&["offered", "accepted", "ended"]));

pub const KINDS: &[Kind] = &[
    each("account.made", &[ACCOUNT, field("how", Is::OneOf(&["open", "invitation", "page"]))]),
    each("account.deleted", &[ACCOUNT]),
    each("signin.done", &[ACCOUNT, field("how", Is::OneOf(&["password", "passkey", "provider", "code"]))]),
    counted("signin.refused", &[field("account", Is::AccountIfKnown), field("how", Is::OneOf(&["password", "passkey"]))]),
    counted("request.limited", &[field("account", Is::AccountIfKnown)]),
    each("tile.shared", &[ACCOUNT, SHARED]),
    each("tile.unshared", &[ACCOUNT, UNSHARED]),
    each("tile.given", &[ACCOUNT, SERVER, NOW]),
    each("tile.received", &[ACCOUNT, SERVER, NOW]),
    each("server.met", &[SERVER, field("standing", Is::OneOf(&["official", "unproven", "changed"]))]),
    each("server.doubted", &[SERVER]),
    counted("server.refused", &[field("server", Is::ServerIfProven), field("why", Is::OneOf(&["not_understood", "not_signed", "not_welcome", "gone", "not_now", "slow_down"]))]),
    each("run.ended", &[ACCOUNT, field("cause", Is::OneOf(&["chat", "routine"])), field("outcome", Is::OneOf(&["done", "failed", "cancelled"])), field("seconds", Is::Number)]),
    each("library.offered", &[ACCOUNT]),
    LOST,
];

/// Told by this crate itself.
pub(crate) const LOST: Kind = each("events.lost", &[field("count", Is::Number)]);

/// An event that is not on the list is a mistake of whoever tells it, and is not kept.
#[derive(Debug, thiserror::Error)]
#[error("{kind} does not fit the list of events{}", field.as_ref().map(|field| format!(", for its {field}")).unwrap_or_default())]
pub struct NotOnTheList {
    pub kind: String,
    pub field: Option<String>,
}

impl Kind {
    pub fn named(name: &str) -> Option<&'static Self> {
        KINDS.iter().find(|kind| kind.name == name)
    }

    /// The fields as they are kept: every one of the kind and no other, with each account under its name in the events.
    pub(crate) fn take(&self, mut said: Map<String, Value>, account: impl Fn(&str) -> String) -> Result<Map<String, Value>, NotOnTheList> {
        let wrong = |field: &str| NotOnTheList { kind: self.name.to_owned(), field: Some(field.to_owned()) };
        let mut kept = Map::new();
        for field in self.fields {
            let value = said.remove(field.name).unwrap_or(Value::Null);
            let value = match (field.is, value) {
                (Is::Account | Is::AccountIfKnown, Value::String(id)) if !id.is_empty() => Value::String(account(&id)),
                (Is::Server | Is::ServerIfProven, Value::String(name)) if ServerName::parse(&name).is_ok() => Value::String(name),
                (Is::AccountIfKnown | Is::ServerIfProven, Value::Null) => Value::Null,
                (Is::OneOf(words), Value::String(word)) if words.contains(&word.as_str()) => Value::String(word),
                (Is::Number, value) if value.is_u64() => value,
                _ => return Err(wrong(field.name)),
            };
            kept.insert(field.name.to_owned(), value);
        }
        said.keys().next().map_or(Ok(kept), |other| Err(wrong(other)))
    }
}
