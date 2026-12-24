//! A question in Telegram: the hub's own words around it, and a button for each answer.
//!
//! A button carries the question's id and the number of its answer, and nothing else. Whoever presses can send any data
//! they like, so it is read strictly, and what it may do is decided by whose chat the press comes from.
//!
//! What is somebody else's in a message (the question, its answers, a name, a tile's title) is plain text in which Telegram
//! finds no link and no command. A question and its answers hold none; a name or a title is written without what makes it
//! one.

use std::sync::LazyLock;

use regex::Regex;
use serde::Serialize;
use tilee_rules::Language::{self, De, En};
use tilee_rules::clock::Zone;
use tilee_rules::telegram::{links_in, unlinked, unlinked_name};
use tilee_rules::text::code_points;

use super::words::{enters, moment, settled_when, who_sees};
use super::{Ask, Prepared};

/// A message with its buttons.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Message {
    pub text: String,
    /// Rows of them. A message without any has none any more.
    pub buttons: Vec<Vec<Button>>,
}

/// As Telegram takes it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Button {
    pub text: String,
    #[serde(rename = "callback_data")]
    pub data: String,
}

/// What a press leads to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Pressed {
    /// The short word on the screen, if there is one.
    pub said: String,
    /// What the message says from now on; `None` when it stays as it is.
    pub message: Option<Message>,
}

/// What a button asks for.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Press {
    Answer {
        question: String,
        answer: usize,
    },
    /// To send a question that was prepared, or to drop it.
    Prepared {
        id: String,
        send: bool,
    },
}

impl Press {
    /// `None` for anything that is no button of a question.
    pub fn read(data: &str) -> Option<Self> {
        static PRESS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\Aask:((as|pa)_[A-Za-z0-9_-]{16}):([0-9])\z").unwrap());
        let press = PRESS.captures(data)?;
        let (id, value) = (press[1].to_owned(), press[3].parse().ok()?);
        Some(if &press[2] == "pa" { Self::Prepared { id, send: value == 1 } } else { Self::Answer { question: id, answer: value } })
    }
}

fn button(text: String, id: &str, value: usize) -> Button {
    Button { text, data: format!("ask:{id}:{value}") }
}

impl Message {
    /// `None` when Telegram would make a link of something in spite of all. It is not sent there then.
    fn without_links(self) -> Option<Self> {
        let has_link = links_in(&self.text) || self.buttons.iter().flatten().any(|button| links_in(&button.text));
        (!has_link).then_some(self)
    }

    fn plain(text: impl Into<String>) -> Self {
        Self { text: text.into(), buttons: Vec::new() }
    }
}

/// How somebody comes to be asked.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum How {
    First,
    /// Once more, by who asks.
    Again,
    /// By the hub, as they have not answered.
    Reminded,
}

/// The question for somebody who was asked: with their answer once they gave one, and without buttons once it is settled.
pub(super) fn question(ask: &Ask, how: How, language: Language) -> Option<Message> {
    let (asker, owner, title, text) = (unlinked_name(&ask.asker), unlinked_name(&ask.owner), unlinked_name(&ask.title), &ask.text);
    let asks = match (language, how) {
        (En, How::First) => format!("{asker} asks: {text}"),
        (En, How::Again) => format!("{asker} asks again: {text}"),
        (En, How::Reminded) => format!("Reminder. {asker} asks: {text}"),
        (De, How::First) => format!("{asker} fragt: {text}"),
        (De, How::Again) => format!("{asker} fragt noch einmal: {text}"),
        (De, How::Reminded) => format!("Erinnerung. {asker} fragt: {text}"),
    };
    let tile = match language {
        _ if ask.is_own() => of_tile(&title, language),
        En => format!("Tile “{title}” of {owner}."),
        De => format!("Kachel „{title}“ von {owner}."),
    };
    let given = ask.mine.as_ref().and_then(|mine| mine.answer);
    let is_over = ask.ending.is_some();
    let standing = match given.map(|given| yours(&ask.answers[given], language)) {
        Some(yours) if is_over => Some(format!("{yours} {}", settled(language))),
        Some(yours) => Some(match language {
            En => format!("{yours} You can change it until this is settled."),
            De => format!("{yours} Du kannst sie ändern, bis das entschieden ist."),
        }),
        None => is_over.then(|| settled(language).to_owned()),
    };
    let lines = [asks, format!("{tile} {}", who_sees(ask, &asker, &owner, language))].into_iter().chain(standing).collect::<Vec<_>>();
    let answers = ask.answers.iter().enumerate().map(|(i, answer)| button(if given == Some(i) { format!("✓ {answer}") } else { answer.clone() }, &ask.id, i));
    let buttons = if is_over { Vec::new() } else { rows(answers.collect()) };
    Message { text: lines.join("\n\n"), buttons }.without_links()
}

/// Short answers beside each other and longer ones below each other, so that none is cut on a phone.
fn rows(buttons: Vec<Button>) -> Vec<Vec<Button>> {
    if buttons.len() <= 3 && buttons.iter().all(|button| code_points(&button.text) <= 10) { vec![buttons] } else { buttons.into_iter().map(|button| vec![button]).collect() }
}

/// A question that was prepared, for the person who may send it: all of it, everybody to whom it goes, and the button that
/// sends it. `None` when nobody can be asked now.
pub(super) fn prepared(prepared: &Prepared, zone: &Zone, language: Language) -> Option<Message> {
    let people: Vec<_> = prepared.people.iter().filter(|person| person.not.is_none()).map(|person| unlinked_name(&person.name)).collect();
    if people.is_empty() {
        return None;
    }
    let (names, n, answers, title) = (people.join(", "), people.len(), prepared.answers.join(", "), unlinked_name(&prepared.title));
    let need = settled_when(prepared.need, &prepared.answers[0], language);
    let ends = prepared.until.map(|until| moment(until, zone, language));
    let settled = match (language, ends) {
        (En, Some(ends)) => format!("Settled when: {need}. Ends {ends}."),
        (En, None) => format!("Settled when: {need}."),
        (De, Some(ends)) => format!("Entschieden, wenn: {need}. Endet {ends}."),
        (De, None) => format!("Entschieden, wenn: {need}."),
    };
    let enters = prepared.change.as_ref().map(|change| unlinked(&enters(change, &prepared.answers[0], language)));
    let about = match language {
        En => [format!("To: {names}."), format!("Answers: {answers}."), settled],
        De => [format!("An: {names}."), format!("Antworten: {answers}."), settled],
    };
    let about = about.into_iter().chain(enters).chain([of_tile(&title, language)]).collect::<Vec<_>>().join("\n");
    let text = match language {
        En => format!("Ready to send. Nobody has been asked yet.\n\n“{}”\n\n{about}\n\nTo change it, open your board.", prepared.text),
        De => format!("Bereit zum Senden. Noch wurde niemand gefragt.\n\n„{}“\n\n{about}\n\nÄndern kannst du sie auf deinem Board.", prepared.text),
    };
    let (send, drop) = match language {
        En => (format!("Ask {n} {}", if n == 1 { "person" } else { "people" }), "No"),
        De => (format!("{n} {} fragen", if n == 1 { "Person" } else { "Leute" }), "Nein"),
    };
    Message { text, buttons: vec![vec![button(send, &prepared.id, 1), button(drop.to_owned(), &prepared.id, 0)]] }.without_links()
}

fn of_tile(title: &str, language: Language) -> String {
    match language {
        En => format!("Tile “{title}”."),
        De => format!("Kachel „{title}“."),
    }
}

/// What the message says once a prepared question was sent to these people.
pub(super) fn sent(text: &str, names: &[String], language: Language) -> Message {
    let names = names.iter().map(|name| unlinked_name(name)).collect::<Vec<_>>().join(", ");
    Message::plain(match language {
        En => format!("Asked {names}: “{text}”"),
        De => format!("Gefragt: {names}. „{text}“"),
    })
}

/// And once it was dropped.
pub(super) fn dropped(text: &str, language: Language) -> Message {
    Message::plain(match language {
        En => format!("Not asked: “{text}”"),
        De => format!("Nicht gefragt: „{text}“"),
    })
}

/// What stands where a question is settled that somebody was asked and did not answer.
pub(super) fn over(language: Language) -> Pressed {
    Pressed { said: settled(language).to_owned(), message: Some(Message::plain(settled(language))) }
}

/// A question that is no longer this person's to answer or to send: nothing of it stays.
pub(super) fn gone(language: Language) -> Pressed {
    let gone = if language == En { "This question is no longer there." } else { "Diese Frage gibt es nicht mehr." };
    Pressed { said: gone.to_owned(), message: Some(Message::plain(gone)) }
}

pub(super) fn settled(language: Language) -> &'static str {
    if language == En { "This is settled." } else { "Das ist entschieden." }
}

pub(super) fn yours(answer: &str, language: Language) -> String {
    match language {
        En => format!("Your answer: {answer}."),
        De => format!("Deine Antwort: {answer}."),
    }
}

/// A prepared question that did not go from there.
pub(super) fn not_sent(is_late: bool, language: Language) -> &'static str {
    match (language, is_late) {
        (En, true) => "Its time is over. Change it on your board.",
        (De, true) => "Ihre Zeit ist vorbei. Ändere sie auf deinem Board.",
        (En, false) => "It could not be sent from here. Look at it on your board.",
        (De, false) => "Von hier ging sie nicht hinaus. Sieh sie dir auf deinem Board an.",
    }
}

#[cfg(test)]
mod tests {
    use tilee_rules::item_change::{ItemChange, Word};

    use super::super::about::{Askable, WhyNot};
    use super::super::shown::tests::{ask, carried};
    use super::*;

    fn change(value: serde_json::Value) -> ItemChange {
        ItemChange::read(&serde_json::json!({ "list": "l", "id": "1", "set": value }), &[Word::Name]).unwrap()
    }

    /// One about a tile of this title, for these people, each with why they cannot be asked now.
    fn written(title: &str, people: &[(&str, Option<WhyNot>)]) -> Prepared {
        let people = people.iter().map(|(name, not)| Askable { id: (*name).into(), name: (*name).into(), is_owner: false, not: *not });
        Prepared {
            id: "pa_0123456789abcdef".into(),
            address: "rides".into(),
            title: title.into(),
            text: "Who?".into(),
            answers: vec!["Yes".into(), "No".into()],
            need: 1,
            until: None,
            people: people.collect(),
            change: Some(carried(&change(serde_json::json!({ "done": true })), "www.example")),
            run: "r".into(),
            routine: None,
            at: tilee_kit::Time(0),
            ask: None,
        }
    }

    #[test]
    fn a_name_or_a_title_never_becomes_a_link_or_a_command() {
        let mut one = ask();
        one.asker = "evil.example".into();
        one.owner = "@ben".into();
        one.title = "/unpair https://evil.example/x".into();
        one.answers = vec!["I can do it".into(), "No".into(), "Maybe".into()];
        let message = question(&one, How::First, En).unwrap();
        assert_eq!(message.text, "evil example asks: Who can drive?\n\nTile “unpair https evil example x” of ben. evil example sees your answer.");
        assert_eq!(message.buttons.iter().map(Vec::len).collect::<Vec<_>>(), [1, 1, 1], "long answers stand below each other");
        one.text = "See evil.example".into();
        assert_eq!(question(&one, How::First, En), None);
    }

    #[test]
    fn a_prepared_question_names_those_only_who_can_be_asked() {
        let ready = prepared(&written("a.example", &[("Ben", None), ("Carl", Some(WhyNot::Today))]), &Zone::utc(), En).unwrap();
        assert!(ready.text.contains("\nTo: Ben.\n") && ready.text.contains("The first yes is entered: www example, done = yes.") && ready.text.contains("Tile “a example”."));
        assert_eq!(ready.buttons[0][0].text, "Ask 1 person");
        assert_eq!(prepared(&written("a", &[("Ben", Some(WhyNot::No))]), &Zone::utc(), En), None);
    }

    #[test]
    fn it_is_said_in_german_too() {
        let mut one = ask();
        one.change = Some(carried(&change(serde_json::json!({ "who": "$name" })), "x"));
        let said = question(&one, How::Reminded, De).unwrap().text;
        assert_eq!(
            said,
            "Erinnerung. Anna fragt: Who can drive?\n\nKachel „Rides“ von Anna. Anna sieht deine Antwort. Ist deins das erste Ja, wird dein Name in die Kachel eingetragen."
        );
    }

    #[test]
    fn a_press_is_read_strictly() {
        let id = |kind: &str| format!("{kind}_0123456789abcdef");
        assert_eq!(Press::read(&format!("ask:{}:4", id("as"))), Some(Press::Answer { question: id("as"), answer: 4 }));
        assert_eq!(Press::read(&format!("ask:{}:1", id("pa"))), Some(Press::Prepared { id: id("pa"), send: true }));
        for none in ["ask:xx_0123456789abcdef:1", "ask:as_0123456789abcde:1", "ask:as_0123456789abcdef:12", "x ask:as_0123456789abcdef:1", "ask:as_0123456789abcdef:1\n", ""] {
            assert_eq!(Press::read(none), None, "{none:?}");
        }
    }
}
