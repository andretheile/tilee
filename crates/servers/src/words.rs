//! What servers say to each other, as it stands in the bodies of their messages (docs/between-servers.md).

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;

use crate::keys::Random;

/// The most a message or its answer may have: a tile's page and its data, a megabyte each, as JSON writes them.
pub const MESSAGE_MOST: usize = 5 * 1024 * 1024;
const NAME_MOST: usize = 80;
const TITLE_MOST: usize = 120;
const VERSION_MOST: usize = 200;

/// A person as their own server names them to another one.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Person {
    /// What their server calls their account, always the same. What is shared belongs to it, and it is no secret.
    pub id: String,
    pub handle: String,
    /// What they call themselves. Anybody can call themselves anything.
    pub name: String,
}

/// What a tile is called, in each language it has a name in, as its manifest writes it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "SharedTitle")]
pub struct Titles {
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub en: Option<Title>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub de: Option<Title>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[schemars(inline)]
pub struct Title {
    pub title: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TileNamed {
    pub name: String,
    #[serde(flatten)]
    pub titles: Titles,
}

/// What a share allows. Only to look, so far.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum May {
    Look,
}

/// Which versions of a tile's page and data the asking server holds.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Have {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
}

/// Why a share ended, as the other server is told: no more than it has to know.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Why {
    /// By the owner's side, whatever the reason was.
    Stopped,
    /// The person did not take the offer.
    Declined,
    /// The person no longer wants it.
    Left,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "say", rename_all = "lowercase")]
pub enum Say {
    Offer { share: Random, to: String, from: Person, tile: TileNamed, may: May },
    Accept { share: Random, person: Person },
    Read { share: Random, have: Have },
    Changed { share: Random },
    End { share: Random, why: Why },
}

/// The answer to `read`: the tile as it is now, its page and data only where the asking server has others.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Tile {
    pub from: Person,
    pub manifest: Box<RawValue>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<Page>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Data>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Page {
    pub version: String,
    pub html: String,
}

/// A tile's data, passed on as the text it was written in, so that no number changes on its way.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Data {
    pub version: String,
    /// When it was written; nothing when the tile holds nothing yet.
    pub at: Option<String>,
    pub value: Box<RawValue>,
}

/// Why a message is not answered with what it asks for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Refusal {
    NotUnderstood,
    NotSigned,
    NotWelcome,
    Gone,
    NotNow,
    SlowDown,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Refused {
    pub refused: Refusal,
}

impl Refusal {
    pub fn status(self) -> u16 {
        match self {
            Self::NotUnderstood => 400,
            Self::NotSigned => 401,
            Self::NotWelcome => 403,
            Self::Gone => 404,
            Self::NotNow => 409,
            Self::SlowDown => 429,
        }
    }
}

/// Text that somebody else wrote and a page shows on one line: cut, and without what is not seen or turns the line around.
fn line(text: &str, most: usize) -> String {
    let hidden = |c: char| c.is_control() || matches!(c, '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}' | '\u{61c}');
    text.chars().filter(|c| !hidden(*c)).take(most).collect::<String>().trim().to_owned()
}

fn handle(text: &str) -> bool {
    let first = |b: &u8| b.is_ascii_lowercase() || b.is_ascii_digit();
    (1..=40).contains(&text.len()) && text.as_bytes().first().is_some_and(first) && text.bytes().all(|b| first(&b) || b == b'_' || b == b'-')
}

impl Person {
    /// The person as this server may keep and show them, or nothing where that is no person.
    pub fn checked(self) -> Option<Self> {
        let id = (1..=40).contains(&self.id.len()) && self.id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
        let name = line(&self.name, NAME_MOST);
        (id && handle(&self.handle)).then(|| Self { name: if name.is_empty() { self.handle.clone() } else { name }, ..self })
    }
}

impl TileNamed {
    pub fn checked(self) -> Option<Self> {
        let title = line(&self.titles.title, TITLE_MOST);
        let other = |words: Option<Title>| words.map(|words| Title { title: line(&words.title, TITLE_MOST) }).filter(|words| !words.title.is_empty());
        let titles = Titles { title: if title.is_empty() { self.name.clone() } else { title }, en: other(self.titles.en), de: other(self.titles.de) };
        (handle(&self.name) && !self.name.contains('_')).then_some(Self { name: self.name, titles })
    }
}

/// Reads a message's body, whose sender is proven by now.
pub(crate) fn read_say(body: &[u8]) -> Option<Say> {
    let versions = |have: &Have| [&have.page, &have.data].into_iter().flatten().all(|version| version.len() <= VERSION_MOST);
    match serde_json::from_slice(body).ok()? {
        Say::Offer { share, to, from, tile, may } if handle(&to) => Some(Say::Offer { share, to, from: from.checked()?, tile: tile.checked()?, may }),
        Say::Offer { .. } => None,
        Say::Accept { share, person } => Some(Say::Accept { share, person: person.checked()? }),
        Say::Read { ref have, .. } if !versions(have) => None,
        say => Some(say),
    }
}

/// Reads the answer to a `read`.
pub fn read_tile(body: &[u8]) -> Option<Tile> {
    let tile: Tile = serde_json::from_slice(body).ok()?;
    let versions = [tile.page.as_ref().map(|page| &page.version), tile.data.as_ref().map(|data| &data.version)];
    if versions.into_iter().flatten().any(|version| version.len() > VERSION_MOST) {
        return None;
    }
    Some(Tile { from: tile.from.checked()?, ..tile })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn offer(to: &str, tile: &str, from: &str) -> Option<Say> {
        read_say(format!(r#"{{"say":"offer","share":"AAAAAAAAAAAAAAAAAAAAAA","to":"{to}","from":{from},"tile":{tile},"may":"look"}}"#).as_bytes())
    }
    const ANDI: &str = r#"{"id":"482913750264819","handle":"andi","name":"Andi"}"#;
    const BUDGET: &str = r#"{"name":"budget","title":"Budget","de":{"title":"Haushalt"}}"#;

    #[test]
    fn what_others_wrote_is_shown_on_one_line() {
        let Some(Say::Offer { from, tile, .. }) =
            offer("mira", "{\"name\":\"budget\",\"title\":\" Bud\\u202eget\\n\\u200b\",\"de\":{\"title\":\"\\u200b\"}}", r#"{"id":"1","handle":"andi","name":"\u200b "}"#)
        else {
            panic!("an offer")
        };
        assert_eq!((tile.titles.title.as_str(), tile.titles.de, from.name.as_str()), ("Budget", None, "andi"));
        let long = format!(r#"{{"name":"budget","title":"{}"}}"#, "ä".repeat(500));
        assert!(matches!(offer("mira", &long, ANDI), Some(Say::Offer { tile, .. }) if tile.titles.title.chars().count() == TITLE_MOST));
    }

    #[test]
    fn a_message_of_another_form_is_none() {
        assert!(offer("mira", BUDGET, ANDI).is_some());
        for to in ["Mira", "", "mira@other.example", "../mira", &"m".repeat(41)] {
            assert!(offer(to, BUDGET, ANDI).is_none(), "{to}");
        }
        assert!(offer("mira", r#"{"name":"../x","title":"x"}"#, ANDI).is_none());
        assert!(offer("mira", BUDGET, r#"{"id":"1; DROP","handle":"andi","name":"Andi"}"#).is_none());
        assert!(offer("mira", BUDGET, r#"{"id":7,"handle":"andi","name":"Andi"}"#).is_none());
        for body in [
            r#"{"say":"offer"}"#,
            r#"{"say":"sing","share":"AAAAAAAAAAAAAAAAAAAAAA"}"#,
            r#"{"say":"end","share":"AAAAAAAAAAAAAAAAAAAAAA"}"#,
            r#"{"say":"end","share":"short","why":"left"}"#,
            r#"[]"#,
            "",
        ] {
            assert!(read_say(body.as_bytes()).is_none(), "{body}");
        }
        // What a later version adds beside what this one knows is no reason to refuse.
        assert!(read_say(br#"{"say":"changed","share":"AAAAAAAAAAAAAAAAAAAAAA","since":"now"}"#).is_some());
    }

    #[test]
    fn the_examples_in_the_documentation_are_read_as_they_say() {
        let page = include_str!("../../../docs/between-servers.md");
        let said = page.split("### What is said").nth(1).unwrap();
        let mut examples = said.split("```json\n").skip(1).map(|rest| rest.split("```").next().unwrap());
        assert!(matches!(read_say(examples.next().unwrap().as_bytes()), Some(Say::Offer { to, from, .. }) if to == "mira" && from.name == "Andi"));
        assert!(matches!(read_tile(examples.next().unwrap().as_bytes()), Some(Tile { page: Some(_), data: Some(_), .. })));
        assert!(examples.next().is_none());
    }

    #[test]
    fn data_goes_through_as_it_was_written() {
        let body = br#"{"from":{"id":"1","handle":"andi","name":"Andi"},"manifest":{"title":"Budget"},"data":{"version":"3","at":null,"value":{"n":12345678901234567890.10}}}"#;
        let tile = read_tile(body).unwrap();
        assert_eq!(tile.data.as_ref().unwrap().value.get(), r#"{"n":12345678901234567890.10}"#);
        assert!(String::from_utf8(serde_json::to_vec(&tile).unwrap()).unwrap().contains("12345678901234567890.10"));
    }
}
