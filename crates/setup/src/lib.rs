//! What the programs that set up a server of one's own say to each other. Three have a part in it: the ready server's
//! (`crates/ready`), which asks and does everything about the server;
//! the installer with a window (`crates/installer`), which runs that one and shows what it says; and `tilee-ai` (`crates/ai`),
//! which knows what this computer can do as the server's AI.
//!
//! They are not of one version: somebody opens the installer that they downloaded a year ago, and it runs the newest of the
//! others. So a form that was released stays as it is, what is new in one may be missing, and whoever reads passes over what
//! it does not know. A question of a new kind is only asked of an installer that said that it can answer it, with a setting
//! that it starts the program with, as `TILEE_BRINGS_AI` says it of [`Question::Ai`].
//!
//! The two that run on somebody's own computer also find Windows' programs here ([`of_windows`]).
//!
//! `docs/test-vectors/setup.json` has each form once, and what the programs say is held to it.

mod windows;

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

pub use windows::of_windows;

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
    /// A stage of the setting up begins: `what`, whether it has boards; `way`, how people get to it; `person`, who sets it up; `ai`; `tunnel`, the sign-in at
    /// Tailscale; `start`; and `account`, the person's own way in. The installer has one before them, for Docker.
    Stage {
        of: String,
    },
    /// How the server is now, which `watch` says at once and whenever it changed, until its input ends. A line there has it look
    /// at everything again.
    State {
        state: Box<State>,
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

/// A server that is set up. What cannot be told is left out or empty: nobody knows the people of a server that is stopped.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct State {
    pub version: String,
    /// The newest release, once somebody has looked.
    pub newest: String,
    /// Where people open it, and the same as a picture (SVG) for a phone's camera.
    pub url: String,
    pub picture: String,
    pub way: Way,
    pub runs: Runs,
    /// Workspaces are made by themselves.
    pub makes: bool,
    pub reached: Reached,
    /// The day on which Tailscale ends the way in, if it does.
    pub ends: String,
    /// Who set it up and has no account yet.
    pub awaits: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub people: Option<Vec<Person>>,
    /// By the handle: `running`, `exited` for one that sleeps, or another word of Docker's.
    pub workspaces: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub models: Option<Vec<Model>>,
    /// In GB (10⁹ bytes), and in MB: of what Docker has.
    pub disk: Room,
    pub memory: Room,
    /// Copies of the backups at a place of the person's; none from a program that makes no such copies.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub copies: Option<Copies>,
    /// Those that `set` changes, each with what stands in `.env`; nothing where the server's own default holds. `BOARDS` is
    /// `off` where it is the plain chat alone.
    pub settings: BTreeMap<String, String>,
    /// Which of them cannot be switched on with this way to it.
    pub cannot: Vec<String>,
    /// What there is to read: the names of containers, and `server.log` for what this program did.
    pub logs: Vec<String>,
}

/// How people get to it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Way {
    /// By a tunnel of Tailscale's.
    Tailscale,
    /// By a name of its own.
    Name,
    /// By its address on the internet.
    Address,
    /// Not at all from outside the home network.
    Home,
    /// Nor here, but encrypted, with an authority of its own that each device has to trust once.
    HomeEncrypted,
    /// Nobody can tell, or a newer program says something else.
    #[default]
    #[serde(rename = "", other)]
    Untold,
}

/// Whether it runs.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Runs {
    Yes,
    Starting,
    Stopped,
    /// It is there and does not work.
    No,
    #[default]
    #[serde(rename = "", other)]
    Untold,
}

/// Whether somebody outside gets in.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Reached {
    Yes,
    No,
    /// Tailscale no longer knows this computer.
    SignedOut,
    #[default]
    #[serde(rename = "", other)]
    Untold,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Person {
    pub handle: String,
    #[serde(default)]
    pub name: String,
    /// `person` or `page`.
    #[serde(default)]
    pub is: String,
    /// `active`, `suspended` or `deleting`.
    #[serde(default)]
    pub state: String,
    /// When their workspace was last there.
    #[serde(default)]
    pub seen: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Model {
    /// None while a computer has not said yet which one it has.
    #[serde(default)]
    pub name: Option<String>,
    /// `program`, `computer` or `provider`.
    #[serde(default)]
    pub on: String,
    /// What that computer is called.
    #[serde(default)]
    pub computer: Option<String>,
    /// Everybody here may use it, and not only those who were chosen.
    #[serde(default)]
    pub everyone: bool,
    /// It has come, and can answer.
    #[serde(default)]
    pub there: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Copies {
    /// What the person calls it; empty until they have chosen one.
    pub place: String,
    /// So many of them stay there.
    pub kept: u64,
    /// The newest one that arrived whole.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last: Option<Copied>,
    /// What went wrong since.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub failed: Option<NotCopied>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Copied {
    pub at: String,
    pub name: String,
    pub bytes: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct NotCopied {
    pub at: String,
    pub why: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Room {
    pub free: u64,
    pub size: u64,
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
    /// The other way round: the installer puts this backup of the person's into the folder [`GIVEN`] of the volume. Is answered
    /// with `y`, or with nothing when it did not work.
    Give {
        #[serde(rename = "text")]
        file: String,
    },
    /// Not for them either: the installer does this with `tilee-ai`.
    Ai(ForAi),
    /// Nor this, where the server is in the small Linux that the installer made on a Windows (`TILEE_OWN_LINUX`): Windows lets
    /// other devices in at these ports and at no others. Is answered with `y`, or with nothing when it did not work.
    Open {
        #[serde(rename = "text")]
        ports: String,
    },
    /// Nor the next two. The installer copies these images into that Linux, while the server still runs. Is answered with `y`,
    /// or with nothing when it did not work.
    Bring {
        #[serde(rename = "text")]
        images: String,
    },
    /// Then it copies these volumes of the stopped server there, and has it `arrive`. Is answered with `y` once it runs there,
    /// or with nothing.
    Carry {
        #[serde(rename = "text")]
        volumes: String,
    },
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
    /// asked at a computer that no model runs on. With `of` as `chat` there are no boards, and so no AI of one's own.
    Offer {
        version: String,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        of: String,
    },
    /// Connects this computer with the `code` of the server, and has it fetch the model.
    Connect { version: String, model: String, code: String },
    /// Disconnects this computer and deletes the model, if it is the AI of this `server`, and answers [`ELSEWHERE`] when it is
    /// not.
    Remove { version: String, server: String },
    /// Something of a newer program, which is answered like what did not work.
    #[serde(other)]
    Unknown,
}

/// Where a backup lies in the volume that is brought back.
pub const GIVEN: &str = "backup-to-restore";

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
    /// The models that are not here cannot be fetched now: this computer does not reach where they are.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub offline: bool,
}

/// What `tilee-ai looks` prints before that, a line each, for somebody who waits for it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "does", rename_all = "lowercase")]
pub enum Looking {
    /// It fetches the program that runs a model, without which nobody knows the graphics card: so many `bytes` `of` all of it
    /// are here.
    Fetches { bytes: u64, of: u64 },
    /// It asks that program which graphics card is here.
    Asks,
    /// Something of a newer one.
    #[serde(other)]
    Unknown,
}

/// An open model that fits a computer.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Fits {
    pub name: String,
    pub bytes: u64,
    /// It is on this computer already.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub here: bool,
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
        for looking in cases["looking"].as_array().unwrap() {
            let read: Looking = serde_json::from_value(looking.clone()).unwrap();
            assert!(read != Looking::Unknown && json!(read) == *looking, "{looking}");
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
