//! What an account's archive has of the chat: what was said, which chats about tiles there are, and how the person wishes
//! their assistants to be. Runs are in none.

use std::collections::HashSet;
use std::fmt::Display;
use std::hash::Hash;

use serde::{Deserialize, Serialize, Serializer};
use serde_json::{Map, Value, json};
use tilee_channels::TileChat;
use tilee_kit::archive::{About, Archive, Archived, How, With};
use tilee_kit::{Account, Answer, Own, Record, Time, read_part};
use tilee_rules::names::TileName;
use tilee_rules::text::{code_points, is_control_or_bidi, is_space, trim};
use tilee_storage::{ArchivedChat, ArchivedSession, Json};

use crate::conversation::Conversation;
use crate::message::Message;
use crate::{agents, tile_chats};

/// How many messages there are at most: the newest of all conversations.
const MESSAGES: u16 = 500;
/// How many wishes there are at most, and how long each may be, as a person counts.
const WISHES: usize = 200;
const WISH: usize = 1000;

/// What was said to the agents and by them, and what the person decided about them.
#[must_use]
pub fn archive() -> Archive {
    Archive::new().with::<Field>().with::<agents::Archived>()
}

#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Field {
    chat: Talk,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Talk {
    messages: Vec<Line>,
    /// Only where the agents are still signed in.
    sessions: Vec<ArchivedSession>,
    tile_chats: Vec<Open>,
    wishes: Vec<Wish>,
}

/// What of a message is not in an archive: its id, which is another one here, its run, and what that did to tiles.
const STAYS: [&str; 4] = ["id", "run", "contents", "proposed"];

/// A message, without [`STAYS`].
#[derive(Deserialize)]
#[serde(try_from = "Map<String, Value>")]
struct Line(Message);

/// A chat about a tile. Its topic on the phone stays where it was.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Open {
    widget: TileName,
    title: String,
    created_at: Time,
}

/// What a person says of how an assistant should be.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Wish {
    /// The tile or the folder whose assistant it is for; `None` for the board's.
    set: Option<TileName>,
    text: String,
    at: Time,
}

impl Record for Wish {
    const KIND: &'static str = "wish";

    fn id(&self) -> &str {
        self.set.as_deref().unwrap_or_default()
    }
}

impl Wish {
    /// Whether it is in the form in which it is kept: some lines, without what nobody sees.
    fn is_right(&self) -> bool {
        let text = &self.text;
        let is_plain = !text.contains(|c| c != '\n' && is_control_or_bidi(c)) && !text.contains("\n\n\n");
        let is_trimmed = trim(text) == text && text.split('\n').all(|line| !line.ends_with(is_space));
        !text.is_empty() && code_points(text) <= WISH && is_plain && is_trimmed
    }
}

impl TryFrom<Map<String, Value>> for Line {
    type Error = String;

    fn try_from(given: Map<String, Value>) -> Result<Self, String> {
        let line = Self(read_part(Value::Object(given.clone()))?);
        let known = json!(line);
        // An older hub wrote what stands for nothing, too.
        let is_there = |value: &Value| !value.is_null() && value.as_array().is_none_or(|all| !all.is_empty());
        let is_strange = |name: &str, value| STAYS.contains(&name) || known.get(name).is_none() && is_there(value);
        if let Some((name, _)) = given.iter().find(|(name, value)| is_strange(name, value)) {
            return Err(format!("it has \"{name}\", which no export writes"));
        }
        line.0.is_right()?;
        Ok(line)
    }
}

impl Serialize for Line {
    fn serialize<S: Serializer>(&self, to: S) -> Result<S::Ok, S::Error> {
        let mut line = json!(self.0);
        if let Some(fields) = line.as_object_mut() {
            fields.retain(|name, _| !STAYS.contains(&name.as_str()));
        }
        line.serialize(to)
    }
}

impl Archived for Field {
    const FIELDS: &'static [&'static str] = &["chat"];

    fn take_own(&mut self, own: &Account<'_>, with: With) -> Answer<()> {
        let chats = own.all::<TileChat>()?;
        let is_open = |conversation: &Conversation| conversation.tile().is_none_or(|tile| chats.iter().any(|chat| chat.tile == *tile));
        let messages = own.messages(None, MESSAGES.into())?.iter().map(|message| Ok(Line(message.read()?))).collect::<Answer<Vec<_>>>()?;
        let sessions = if with.logins { own.sessions()? } else { Vec::new() };
        self.chat = Talk {
            messages: messages.into_iter().filter(|line| is_open(&line.0.conversation)).collect(),
            sessions: sessions.into_iter().filter(|kept| Conversation::try_from(kept.conversation.clone()).is_ok_and(|conversation| is_open(&conversation))).collect(),
            wishes: own.all()?,
            tile_chats: chats.into_iter().map(|TileChat { tile, title, created_at, .. }| Open { widget: tile, title, created_at }).collect(),
        };
        Ok(())
    }

    fn is_right(&self) -> Result<(), String> {
        let Talk { messages, sessions, tile_chats, wishes } = &self.chat;
        for (name, count, most) in [("messages", messages.len(), MESSAGES.into()), ("tileChats", tile_chats.len(), tile_chats::MOST), ("wishes", wishes.len(), WISHES)] {
            if count > most {
                return Err(format!("chat.{name}: more than {most}"));
            }
        }
        let open = each_once(tile_chats.iter().map(|chat| &*chat.widget), "the tile chat of")?;
        each_once(sessions.iter().map(|kept| &*kept.conversation), "the chat session")?;
        each_once(wishes.iter().map(Record::id), "the words for the assistant of")?;
        if !wishes.iter().all(Wish::is_right) {
            return Err("chat.wishes: not words on how an assistant should be".into());
        }
        if !sessions.iter().all(|kept| is_session(&kept.session)) {
            return Err("chat.sessions: not a session id".into());
        }
        let of_sessions = sessions.iter().map(|kept| Conversation::try_from(kept.conversation.clone()));
        for conversation in messages.iter().map(|line| Ok(line.0.conversation.clone())).chain(of_sessions) {
            let conversation = conversation.map_err(|error| format!("chat.sessions: {error}"))?;
            if let Some(tile) = conversation.tile().filter(|tile| !open.contains(&***tile)) {
                return Err(format!("the chat names the tile chat of \"{tile}\", which is not in it"));
            }
        }
        Ok(())
    }

    fn about(&self, _: With, _: Time) -> About {
        let Talk { messages, tile_chats, wishes, .. } = &self.chat;
        let is_content = !(messages.is_empty() && tile_chats.is_empty() && wishes.is_empty());
        About { counts: vec![("chatMessages", messages.len().into())], is_content, ..About::default() }
    }

    fn put_own(&self, own: &Own<'_>, how: &How) -> Answer<()> {
        let Talk { messages, sessions, tile_chats, wishes } = &self.chat;
        for chat in own.all::<TileChat>()? {
            own.delete::<TileChat>(&chat.tile)?;
        }
        for Open { widget, title, created_at } in tile_chats {
            own.put(&TileChat::new(widget.clone(), title, *created_at))?;
        }
        for wish in own.all::<Wish>()? {
            own.delete::<Wish>(wish.id())?;
        }
        for wish in wishes {
            own.put(wish)?;
        }
        let messages = messages.iter().map(|Line(message)| {
            let mut kept = json!(message);
            kept["run"] = Value::Null;
            if let Some(routine) = &message.routine {
                kept["routine"]["id"] = how.new_id(&routine.id).into();
            }
            Ok(Json::of(&kept)?)
        });
        // They are with the agents' CLIs, which are signed in here only if their logins came along.
        let sessions = if how.with.logins { sessions.clone() } else { Vec::new() };
        Ok(own.import_chat(&ArchivedChat { messages: messages.collect::<Answer<_>>()?, sessions })?)
    }
}

/// Whether an agent's CLI can be given it as an argument: it never reads as an option.
fn is_session(id: &str) -> bool {
    id.len() <= 128 && id.starts_with(|c: char| c.is_ascii_alphanumeric()) && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"_.:-".contains(&byte))
}

pub(crate) fn each_once<T: Eq + Hash + Display>(names: impl Iterator<Item = T>, what: &str) -> Result<HashSet<T>, String> {
    let mut seen = HashSet::new();
    for name in names {
        if let Some(twice) = seen.replace(name) {
            return Err(format!("{what} \"{twice}\" twice"));
        }
    }
    Ok(seen)
}
