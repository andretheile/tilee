//! What the programs that set up a server of one's own say to each other. Three have a part in it: the ready server's
//! (`scripts/server`), which asks and does everything about the server; the installer with a window (`crates/installer`), which
//! runs that one and shows what it says; and `tilee-ai` (`crates/ai`), which knows what this computer can do as the server's AI.
//!
//! They are not of one version: somebody opens the installer that they downloaded a year ago, and it runs the newest of the
//! others. So a form that was released stays as it is, what is new in one may be missing, and whoever reads passes over what
//! it does not know. A question of a new kind is only asked of an installer that said that it can answer it, with a setting
//! that it starts the program with, as `TILEE_BRINGS_AI` says it of [`Question::Ai`].
//!
//! `scripts/server` is no Rust. It is held to this by `docs/test-vectors/setup.json`, which has each form once.

use serde::{Deserialize, Serialize};

/// What the ready server's program says when it is started with `TILEE_TALK=1`, each as one line of JSON.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Event {
    /// A sentence or a paragraph.
    Say {
        text: String,
    },
    /// What is wrong, and the end.
    Stop {
        text: String,
    },
    /// Something that takes a while begins. It ends as [`Event::Done`] or [`Event::Failed`].
    Step {
        text: String,
    },
    Done,
    /// With the last words of the program that failed.
    Failed {
        text: String,
    },
    /// The same link as a picture (SVG) for a phone's camera.
    Link {
        url: String,
        picture: String,
    },
    /// What comes now: the words below its pictures, which the installer has, and what the person does then.
    Explain {
        /// Which pictures: `tailscale` has three.
        of: String,
        text: String,
        pictures: Vec<String>,
        steps: Vec<String>,
    },
    /// Something takes so long that it looks broken. Each one takes the place of the one before, until [`Event::Waited`].
    Wait {
        /// How long it takes.
        text: String,
        /// Why.
        more: String,
        /// What is ready of it, with `✓ ` before it, or not yet.
        parts: Vec<String>,
    },
    Waited,
    /// A line of another program's.
    Output {
        text: String,
    },
    /// This Tilee is deleted but for this program's own image, which the installer deletes once the program has ended.
    Gone,
    /// The program waits for one line. When there will be none, as the person went back to the start, it ends and puts back
    /// what it had changed until then.
    Question(Question),
    /// One of a newer program.
    #[serde(other)]
    Unknown,
}

/// What is asked. An empty answer means the `default`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Question {
    Text {
        text: String,
        #[serde(default)]
        default: String,
    },
    /// The answer is not shown, and nobody keeps it.
    Secret {
        text: String,
        #[serde(default)]
        default: String,
    },
    /// Is answered with `y` or `n`.
    Yes {
        text: String,
        #[serde(default)]
        default: String,
    },
    /// It goes on as soon as the person says so, with any answer.
    Next {
        text: String,
        #[serde(default)]
        default: String,
    },
    /// Is answered with the number of one of the answers, from 1.
    Choose {
        text: String,
        #[serde(default)]
        default: String,
        answers: Vec<String>,
    },
    /// Not for the person: the installer copies this folder of the volume to where they find it, and answers where that is, or
    /// nothing when it did not work.
    Take {
        #[serde(rename = "text")]
        folder: String,
    },
    /// Not for them either: the installer does this with `tilee-ai`.
    Ai(ForAi),
    /// One of a newer program, which cannot go on with this installer.
    #[serde(other)]
    Unknown,
}

/// What the installer does with `tilee-ai` of this `version`. It answers nothing when that was not wanted or did not work,
/// which it says to the person itself.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "text", rename_all = "lowercase")]
pub enum ForAi {
    /// Has the person choose an open model that fits this computer, and answers its name.
    Choose { version: String },
    /// The same while the server is set up, where the other choice is that everybody connects an AI of their own. Nobody is
    /// asked at a computer that no model runs on.
    Offer { version: String },
    /// Connects this computer with the `code` of the server, and has it fetch the model.
    Connect { version: String, model: String, code: String },
    /// Disconnects this computer and deletes the model, if it is the AI of this `server`, and answers [`ELSEWHERE`] when it is
    /// not.
    Remove { version: String, server: String },
    /// Something of a newer program, which is answered like what did not work.
    #[serde(other)]
    Unknown,
}

/// Another computer is the AI of that server, or none.
pub const ELSEWHERE: &str = "elsewhere";

/// What `tilee-ai looks` prints on its last line: what this computer could do as the AI of a server.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Looks {
    /// What the graphics card is called, if there is one that can run a model.
    pub card: Option<String>,
    /// It is a part of the processor, which can run a model but takes minutes for an answer.
    pub slow: bool,
    /// Those that fit it, the best one first.
    pub models: Vec<Fits>,
    /// The server that this computer is the AI of already.
    pub serves: Option<String>,
}

/// An open model that fits a computer.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Fits {
    pub name: String,
    pub bytes: u64,
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn read(event: &Value) -> Event {
        serde_json::from_value(event.clone()).unwrap_or_else(|why| panic!("{event}: {why}"))
    }

    #[test]
    fn each_form_is_read_and_written_as_it_was_released() {
        let cases: Value = serde_json::from_str(include_str!("../../../docs/test-vectors/setup.json")).unwrap();
        for event in cases["events"].as_array().unwrap() {
            let read = read(event);
            assert!(!matches!(read, Event::Unknown | Event::Question(Question::Unknown | Question::Ai(ForAi::Unknown))), "{event}");
            assert_eq!(json!(read), *event);
        }
        for looks in cases["looks"].as_array().unwrap() {
            assert_eq!(json!(serde_json::from_value::<Looks>(looks.clone()).unwrap()), *looks);
        }
    }

    #[test]
    fn what_a_newer_program_says_is_passed_over() {
        assert_eq!(read(&json!({ "type": "say", "text": "Hello", "tone": "calm" })), Event::Say { text: "Hello".into() });
        assert_eq!(read(&json!({ "type": "sings", "text": "Hello" })), Event::Unknown);
        assert_eq!(read(&json!({ "type": "question", "kind": "draw", "text": "Your face" })), Event::Question(Question::Unknown));
        assert_eq!(read(&json!({ "type": "question", "kind": "ai", "text": "paint", "version": "2.0.0" })), Event::Question(Question::Ai(ForAi::Unknown)));
        // An older one leaves out what is new.
        assert_eq!(read(&json!({ "type": "question", "kind": "text", "text": "Your name" })), Event::Question(Question::Text { text: "Your name".into(), default: String::new() }));
    }
}
