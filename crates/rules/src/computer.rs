//! What the hub and a computer that has the server's model say to each other. That computer mostly stands at home, where
//! nothing can be reached from outside. So it is the one that asks: it says what it does and hears what it is to answer
//! ([`Line`], [`Wants`]), again and again, and brings each answer in pieces ([`Piece`]).
//!
//! What is asked and answered is the model's own: a request in the form of OpenAI's chat completions, and the events that
//! answer it. Another kind of model would be another [`Does`], and questions of another form.

use std::fmt;
use std::str::FromStr;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use url::Url;

use crate::agents::ServedName;
use crate::checked::{Not, checked_text, words};
use crate::hash::Sha256;

/// Where a computer shows its [`Code`] once, and gets its token.
pub const CONNECTS: &str = "/api/model/computer";
/// Where it asks what it is to do, with that token. The hub answers once there is something, or after a while.
pub const LINE: &str = "/api/model/computer/line";
/// Where the pieces of an answer go: `<this>/<id>`.
pub const ANSWERS: &str = "/api/model/computer/answers";
/// Where the computer says that it is the server's no longer.
pub const LEAVES: &str = "/api/model/computer/leaves";

/// The version of what is said here. A hub says it to a computer that it no longer understands.
pub const SPEAKS: u32 = 1;

checked_text! {
    /// By this the hub knows the computer: `bh_` and 32 random bytes in base64url.
    ComputerToken, check_token, Not
}

impl ComputerToken {
    pub const PREFIX: &str = "bh_";
}

fn check_token(text: &str) -> Result<(), Not> {
    if text.strip_prefix(ComputerToken::PREFIX).is_some_and(is_random) { Ok(()) } else { Err(Not("the token of a computer")) }
}

fn is_random(text: &str) -> bool {
    text.len() == 43 && text.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// What a person copies from the page to the computer, once: `https://tilee.example/computer/<secret>`. It is an address so
/// that they see which server it is for, and that nothing else has to be typed.
#[derive(Clone, PartialEq, Eq)]
pub struct Code {
    /// Of the hub, such as `https://tilee.example`.
    pub origin: String,
    /// 32 random bytes in base64url.
    pub secret: String,
    /// Of a server whose certificate comes from an authority of its own ([`AUTHORITY`]): that authority's file. A program from
    /// before 0.8 passes it over.
    pub authority: Option<Sha256>,
}

impl Code {
    const PATH: &str = "/computer/";
}

/// Where a server at home gives out the certificate of its own authority, at http (docker/own-authority/page.caddy).
pub const AUTHORITY: &str = "/tilee.crt";

impl fmt::Display for Code {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}{}{}", self.origin, Self::PATH, self.secret)?;
        self.authority.as_deref().map_or(Ok(()), |authority| write!(f, "#{authority}"))
    }
}

impl FromStr for Code {
    type Err = Not;

    /// Reads it as it was pasted: line breaks and spaces that a terminal or a message put in are left out.
    fn from_str(pasted: &str) -> Result<Self, Not> {
        const WHAT: Not = Not("a code for a computer, which looks like https://tilee.example/computer/… and is copied whole");
        let text: String = pasted.split_whitespace().collect();
        let url = Url::parse(&text).ok().filter(|url| matches!(url.scheme(), "https" | "http") && url.username().is_empty()).ok_or(WHAT)?;
        let secret = url.path().strip_prefix(Self::PATH).filter(|secret| is_random(secret)).ok_or(WHAT)?;
        let authority = url.fragment().map(Sha256::try_from).transpose().map_err(|_| WHAT)?;
        Ok(Self { origin: url.origin().ascii_serialization(), secret: secret.to_owned(), authority })
    }
}

/// A computer comes with a code.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Connects {
    pub secret: String,
    /// What the computer is called, for people.
    pub name: String,
    /// What it showed until now, where it was the server's already. It is the same one then, with the people that it has.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub was: Option<ComputerToken>,
    pub speaks: u32,
}

/// It is one of the server's from now on.
#[derive(Serialize, Deserialize)]
pub struct Connected {
    pub token: ComputerToken,
}

words! {
    /// Why a computer cannot have the model at the moment.
    Trouble, "a trouble of a computer" {
        /// The model could not be fetched. It is tried again.
        Fetch = "fetch",
        /// There is no room on the disk for it.
        Disk = "disk",
        /// The program that has it does not start, or ended by itself several times. It is tried again.
        Start = "start",
    }
}

/// What a computer does.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "is", rename_all = "lowercase")]
#[schemars(rename = "ComputerDoes")]
pub enum Does {
    /// It fetches the model, and has so much of it.
    Fetching {
        model: ServedName,
        percent: u8,
    },
    /// It has the model on its disk, which the program for it loads now.
    Starting {
        model: ServedName,
    },
    /// It answers. `context` is how many tokens a conversation and its next answer have together. `beside` is how many short
    /// questions it answers at the same time as a long one: none in what an older program says.
    Serving {
        model: ServedName,
        context: u32,
        #[serde(default, skip_serializing_if = "is_none")]
        beside: u8,
    },
    Failing {
        model: ServedName,
        why: Trouble,
    },
}

fn is_none(beside: &u8) -> bool {
    *beside == 0
}

/// A computer says what it does, and asks what it is to do.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Line {
    pub does: Does,
    /// The questions that it is answering.
    pub answers: Vec<String>,
    /// It was away, and wants to hear at once that the server is there.
    #[serde(default)]
    pub comes: bool,
    pub speaks: u32,
}

/// What it is to do beside that.
#[derive(Default, Serialize, Deserialize)]
pub struct Wants {
    /// To be answered from now on.
    pub asked: Vec<Question>,
    /// Nobody waits any more for the answers to these.
    pub over: Vec<String>,
}

#[derive(Serialize, Deserialize)]
pub struct Question {
    pub id: String,
    /// For the program that has the model, as it is.
    pub body: Box<RawValue>,
}

/// What goes with a piece of an answer, in the query of its address. The piece itself is the body.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Piece {
    /// The pieces before it. One that comes twice, as nobody heard that it arrived, is taken once.
    pub at: u32,
    /// The status with which the program that has the model answered, and whether that is a stream of events.
    pub status: u16,
    pub events: bool,
    /// It is the last one.
    pub last: bool,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_code_is_read_as_it_was_written_also_with_the_breaks_of_a_message() {
        for (origin, authority) in [("https://tilee.example", None), ("http://192.168.1.20:4400", None), ("https://pc.fritz.box", Some(Sha256::of("its file")))] {
            let code = Code { origin: origin.to_owned(), secret: "a_-9".repeat(10) + "abc", authority };
            let text = code.to_string();
            for pasted in [text.clone(), format!(" {}\r\n{} ", &text[..30], &text[30..])] {
                assert!(pasted.parse::<Code>() == Ok(code.clone()), "{pasted}");
            }
        }
    }

    #[test]
    fn a_code_that_is_none_is_refused() {
        let secret = "a".repeat(43);
        for wrong in ["", "tilee.example", "https://tilee.example/computer/", "https://tilee.example/computer/short"] {
            assert!(wrong.parse::<Code>().is_err(), "{wrong}");
        }
        for wrong in [
            format!("https://tilee.example/computer/{secret}#top"),
            format!("https://tilee.example/invite/{secret}"),
            format!("ftp://tilee.example/computer/{secret}"),
            format!("https://me@tilee.example/computer/{secret}"),
        ] {
            assert!(wrong.parse::<Code>().is_err(), "{wrong}");
        }
    }

    #[test]
    fn what_a_computer_does_reads_as_it_is_written() {
        let model = ServedName::try_from("qwen3.5-9b").unwrap();
        let does = [
            (Does::Fetching { model: model.clone(), percent: 43 }, json!({ "is": "fetching", "model": "qwen3.5-9b", "percent": 43 })),
            (Does::Serving { model: model.clone(), context: 65_536, beside: 0 }, json!({ "is": "serving", "model": "qwen3.5-9b", "context": 65_536 })),
            (Does::Serving { model: model.clone(), context: 65_536, beside: 1 }, json!({ "is": "serving", "model": "qwen3.5-9b", "context": 65_536, "beside": 1 })),
            (Does::Failing { model, why: Trouble::Disk }, json!({ "is": "failing", "model": "qwen3.5-9b", "why": "disk" })),
        ];
        for (does, written) in does {
            assert_eq!(json!(does), written);
            assert_eq!(serde_json::from_value::<Does>(written).unwrap(), does);
        }
    }
}
