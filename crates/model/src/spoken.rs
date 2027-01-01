//! A conversation that a person has with the model itself, for the area of the hub that keeps it. An agent speaks for
//! itself ([`crate::asked`]); a person is spoken for here, and gets the words of the answer alone.

use std::borrow::Cow;

use serde_json::{Value, json};
use tilee_kit::Answer;
use tokio::select;
use tokio::sync::watch;

use crate::broke_off;
use crate::offer::Needs;
use crate::queue::Before;
use crate::said::{Comes, Said};

/// A cautious guess at how much text one token is: fewer bytes than of any European language.
const BYTES_A_TOKEN: usize = 3;
/// A conversation is a short one as long as it takes no more than this part of what the model reads at once. Beside it there
/// is room for nearly everything that an agent works with, and a model that has too little for both lets one wait.
const SHORT: u32 = 6;
/// No event of an answer is as long.
const EVENT_MOST: usize = 1024 * 1024;
/// The open models that think before every answer and can only be asked for how much, by a part of their names. Told not to think at
/// all, they think as when nothing is said, and Muse does that as hard as it can.
const ALWAYS_THINK: [&str; 2] = ["muse", "gpt-oss"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Speaker {
    Person,
    Model,
}

/// What the model is to go on with.
#[derive(Clone, Debug)]
pub struct Conversation {
    /// What it is told before anything that was said.
    pub before: String,
    /// The last line is the person's. What does not fit any more is left out from the beginning.
    pub lines: Vec<(Speaker, String)>,
    /// It may think before it answers, which takes a multiple of the time. A model that always thinks does so either way, and
    /// more with this.
    pub thinks: bool,
    /// The most tokens of the answer and of what it thinks before, if that is to be a short one.
    pub most: Option<u32>,
}

/// Something of an answer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Piece {
    /// It is not its turn yet: so many other people come before, or none where it waits for something else of its own account.
    Waits(usize),
    /// It is its turn, and the model reads what was said.
    Reads,
    /// It thinks. What it thinks is not said.
    Thinks,
    Says(String),
}

/// An answer that is on its way. Whoever drops it gives up the turn, and the program that has the model stops.
pub struct Spoken {
    stage: Stage,
    /// What came of an event that is not whole yet.
    came: Vec<u8>,
    is_over: bool,
    /// The model said why there is no more.
    has_ended: bool,
    was_too_long: bool,
}

enum Stage {
    /// For its turn, and then for the answer to begin.
    Waits {
        comes: Comes,
        before: watch::Receiver<Before>,
        /// Somebody was told that it is not its turn.
        is_told: bool,
    },
    Says(Said),
}

impl Conversation {
    /// Whether it may go beside a long answer.
    pub(crate) fn is_short(&self, needs: &Needs) -> bool {
        let text = self.before.len() + self.lines.iter().map(|(_, text)| text.len()).sum::<usize>();
        needs.context.is_some_and(|context| u32::try_from(text / BYTES_A_TOKEN).is_ok_and(|tokens| tokens <= context / SHORT))
    }

    /// What the model is asked for it. Nothing while nobody knows how much that reads.
    pub(crate) fn asked(&self, needs: &Needs) -> Option<Value> {
        let answer = needs.answer();
        let room = usize::try_from(needs.context? - answer).unwrap_or(usize::MAX).saturating_mul(BYTES_A_TOKEN).saturating_sub(self.before.len());
        let mut messages = vec![json!({ "role": "system", "content": self.before })];
        messages.extend(in_turn(fitting(&self.lines, room)).into_iter().map(|(speaker, text)| {
            let role = if speaker == Speaker::Person { "user" } else { "assistant" };
            json!({ "role": role, "content": text })
        }));
        let mut body = json!({ "model": *needs.asks, "messages": messages, "stream": true, "max_tokens": self.most.map_or(answer, |most| most.min(answer)) });
        let name = needs.asks.to_ascii_lowercase();
        let effort = match &needs.paid {
            Some(paid) => paid.at_once.as_deref().filter(|_| !self.thinks),
            None if ALWAYS_THINK.iter().any(|always| name.contains(always)) => Some(if self.thinks { "high" } else { "low" }),
            None => {
                // Programs know the one or the other, and pass over what they do not know.
                body["chat_template_kwargs"] = json!({ "enable_thinking": self.thinks });
                (!self.thinks).then_some("none")
            }
        };
        if let Some(effort) = effort {
            body["reasoning_effort"] = effort.into();
        }
        Some(body)
    }
}

/// The last lines that fit into so many bytes, and the very last in any case. When they fit no longer, half of the room is
/// made free at once: what the program has read of a conversation it need not read again as long as that begins alike.
fn fitting(lines: &[(Speaker, String)], room: usize) -> &[(Speaker, String)] {
    let (mut from, mut size) = (0, 0);
    for (at, (_, text)) in lines.iter().enumerate() {
        size += text.len();
        if size > room {
            while from < at && size > room / 2 {
                size -= lines[from].1.len();
                from += 1;
            }
        }
    }
    let begins = lines[from..].iter().position(|(speaker, _)| *speaker == Speaker::Person).unwrap_or(0);
    &lines[from + begins..]
}

/// The lines as many models insist on them: each speaker in turn, and nobody without a word.
fn in_turn(lines: &[(Speaker, String)]) -> Vec<(Speaker, Cow<'_, str>)> {
    let mut turns: Vec<(Speaker, Cow<'_, str>)> = Vec::new();
    for (speaker, text) in lines.iter().filter(|(_, text)| !text.is_empty()) {
        match turns.last_mut() {
            Some((last, said)) if last == speaker => *said = format!("{said}\n\n{text}").into(),
            _ => turns.push((*speaker, text.into())),
        }
    }
    turns
}

impl Spoken {
    pub(crate) fn new(comes: Comes, before: watch::Receiver<Before>) -> Self {
        Self { stage: Stage::Waits { comes, before, is_told: false }, came: Vec::new(), is_over: false, has_ended: false, was_too_long: false }
    }

    /// The next piece, or `None` after the last. Nothing is lost when this is dropped while it waits.
    pub async fn piece(&mut self) -> Answer<Option<Piece>> {
        loop {
            while let Some(end) = self.came.iter().position(|byte| *byte == b'\n') {
                let line: Vec<u8> = self.came.drain(..=end).collect();
                if self.is_over {
                    continue;
                }
                if let Some(piece) = self.hears(&line)? {
                    return Ok(Some(piece));
                }
            }
            if self.is_over {
                return Ok(None);
            }
            let said = match &mut self.stage {
                Stage::Says(said) => said,
                Stage::Waits { comes, before, is_told } => select! {
                    biased;
                    Ok(()) = before.changed() => match *before.borrow_and_update() {
                        Some(others) => {
                            *is_told = true;
                            return Ok(Some(Piece::Waits(others)));
                        }
                        None if *is_told => return Ok(Some(Piece::Reads)),
                        None => continue,
                    },
                    said = comes => {
                        self.stage = Stage::Says(said?);
                        continue;
                    }
                },
            };
            match said.answer.piece().await {
                Ok(Some(more)) if self.came.len() + more.len() <= EVENT_MOST => self.came.extend_from_slice(&more),
                Ok(None) if self.has_ended => self.is_over = true,
                _ => return Err(broke_off()),
            }
        }
    }

    /// Whether it had to end before the model was done.
    #[must_use]
    pub fn was_too_long(&self) -> bool {
        self.was_too_long
    }

    fn hears(&mut self, line: &[u8]) -> Answer<Option<Piece>> {
        let Some(data) = line.strip_prefix(b"data:").map(<[u8]>::trim_ascii) else { return Ok(None) };
        if data == b"[DONE]" {
            self.is_over = true;
            return Ok(None);
        }
        let said: Value = serde_json::from_slice(data).map_err(|_| broke_off())?;
        if !said["error"].is_null() {
            return Err(broke_off());
        }
        let choice = &said["choices"][0];
        if let Some(why) = choice["finish_reason"].as_str() {
            self.has_ended = true;
            self.was_too_long = why == "length";
        }
        let has = |name: &str| choice["delta"][name].as_str().filter(|text| !text.is_empty());
        Ok(match has("content") {
            Some(text) => Some(Piece::Says(text.to_owned())),
            // The two names that there are for it.
            None => has("reasoning_content").or_else(|| has("reasoning")).map(|_| Piece::Thinks),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::Speaker::{Model, Person};
    use super::*;

    fn lines(said: &[(Speaker, &str)]) -> Vec<(Speaker, String)> {
        said.iter().map(|(speaker, text)| (*speaker, (*text).to_owned())).collect()
    }

    fn asked(name: &str, said: &[(Speaker, &str)], thinks: bool, most: Option<u32>) -> Value {
        let needs = Needs { asks: name.to_owned().try_into().unwrap(), context: Some(100), paid: None };
        Conversation { before: "Be kind.".into(), lines: lines(said), thinks, most }.asked(&needs).unwrap()
    }

    #[test]
    fn it_is_asked_for_an_answer_with_thoughts_or_without() {
        let body = asked("m", &[(Person, "Hello")], false, None);
        let expected = json!({
            "model": "m", "messages": [{ "role": "system", "content": "Be kind." }, { "role": "user", "content": "Hello" }], "stream": true, "max_tokens": 25,
            "chat_template_kwargs": { "enable_thinking": false }, "reasoning_effort": "none",
        });
        assert_eq!(body, expected);
        let body = asked("m", &[(Person, "Hello")], true, Some(10));
        assert_eq!((&body["reasoning_effort"], &body["chat_template_kwargs"]["enable_thinking"], &body["max_tokens"]), (&Value::Null, &json!(true), &json!(10)));
        assert_eq!(asked("m", &[(Person, "Hello")], true, Some(100))["max_tokens"], 25);
    }

    #[test]
    fn a_model_that_always_thinks_is_asked_for_little_or_for_much() {
        for name in ["Muse-Glimmer-1.5-30B-3bit", "meta/muse-glimmer:30b", "openai/gpt-oss-20b"] {
            let effort = |thinks| {
                let body = asked(name, &[(Person, "Hello")], thinks, None);
                assert!(body.get("chat_template_kwargs").is_none(), "{name}");
                body["reasoning_effort"].clone()
            };
            assert_eq!([effort(false), effort(true)], ["low", "high"], "{name}");
        }
    }

    #[test]
    fn a_question_without_an_answer_is_asked_with_the_next() {
        let said = [(Person, "One?"), (Model, ""), (Person, "Two?"), (Model, "2"), (Person, "Three?")];
        assert_eq!(in_turn(&lines(&said)), [(Person, "One?\n\nTwo?".into()), (Model, "2".into()), (Person, "Three?".into())]);
    }

    #[test]
    fn a_long_conversation_begins_later_and_then_stays_as_it_is() {
        let said: Vec<_> = (0..40).map(|n| (if n % 2 == 0 { Person } else { Model }, "x".repeat(10))).collect();
        let begins = |count: usize| count - fitting(&said[..count], 100).len();
        assert_eq!([1, 9, 10].map(begins), [0, 0, 0]);
        // Half of the room is free, and the first line is a question.
        assert_eq!([11, 13, 16].map(begins), [6, 6, 6]);
        assert_eq!([17, 21].map(begins), [12, 12]);
        // The last is there also when it alone is too much.
        let long = lines(&[(Person, "a"), (Model, "b"), (Person, &"x".repeat(1000))]);
        assert_eq!(fitting(&long, 100), &long[2..]);
    }
}
