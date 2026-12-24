//! How a sentence for a person is made from its code: the English text with its values in their places,
//! and beside it the code with its values (a [`Said`]), from which the page makes its own sentence in its
//! language (`shell/src/i18n/said.ts`). The hub and the runner both make their sentences so, each from a
//! table of its own; the hub's is [`HUB`].
//!
//! ```
//! use tilee_rules::say;
//!
//! let ended = say!("chat.auth", agent = "Codex");
//! assert_eq!(ended.text, "Your sign-in to Codex has ended. Sign in again, then send your message again.");
//! ```
//!
//! A value is a name, a number, free text that no code covers (a vendor's error, a script's output), or a
//! sentence itself; never a piece of an English sentence. A sentence with two forms gets two codes.

mod hub;

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{Number, Value};

use crate::json;
use crate::text::units;

pub use hub::HUB;

/// A sentence as a code and its named values: what the page makes its own sentence from.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Said {
    pub code: String,
    #[serde(default, skip_serializing_if = "IndexMap::is_empty")]
    pub values: IndexMap<String, SaidValue>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum SaidValue {
    Text(String),
    Number(Number),
    Said(Said),
}

/// A sentence for a person: its English, and its code with its values; `said` is `None` when a part of it has no code.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Sentence {
    pub text: String,
    pub said: Option<Said>,
}

/// What stands in a place of a sentence: a text or a number as it is, or a sentence of its own.
#[derive(Clone, Debug)]
pub enum Part {
    Text(String),
    Number(Number),
    Sentence(Sentence),
}

/// Somebody's sentences: codes, each with its English. That is a text with `{name}` for a value, and
/// `one|other` for the two forms of a sentence with a number `{n}`. [`table!`](crate::table) makes one.
#[derive(Clone, Copy, Debug)]
pub struct Table(&'static [(&'static str, &'static str)]);

/// A code that a table has.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Code {
    name: &'static str,
    english: &'static str,
}

/// One of the hub's sentences, as a [`Sentence`](crate::said::Sentence):
///
/// ```
/// tilee_rules::say!("chat.took_over", agent = "Codex", from = "Claude");
/// ```
///
/// A code that the hub does not have, a place that gets no value and a value that has no place do not compile:
///
/// ```compile_fail
/// tilee_rules::say!("chat.took_off", agent = "Codex", from = "Claude");
/// ```
/// ```compile_fail
/// tilee_rules::say!("chat.took_over", agent = "Codex");
/// ```
/// ```compile_fail
/// tilee_rules::say!("chat.took_over", agent = "Codex", from = "Claude", to = "Grok");
/// ```
#[macro_export]
macro_rules! say {
    ($code:literal $(, $name:ident = $value:expr)* $(,)?) => {
        $crate::sentence!($crate::said::HUB, $code $(, $name = $value)*)
    };
}

/// A sentence of any [`Table`], as [`say!`](crate::say) makes one of the hub's.
#[macro_export]
macro_rules! sentence {
    ($table:expr, $code:literal $(, $name:ident = $value:expr)* $(,)?) => {{
        const CODE: $crate::said::Code = $table.code_with($code, &[$(stringify!($name)),*]);
        CODE.say([$((stringify!($name), $crate::said::Part::from($value))),*])
    }};
}

/// Codes with their English: `table! { "chat.stopped": "Stopped.", … }`.
#[macro_export]
macro_rules! table {
    ($($code:literal: $english:literal),* $(,)?) => {
        $crate::said::Table::new(&[$(($code, $english)),*])
    };
}

/// The code of [`Sentence::joined`], which every table has the page make.
const SENTENCES: &str = "sentences";
const JOINED: [&str; 6] = ["a", "b", "c", "d", "e", "f"];

impl Table {
    #[doc(hidden)]
    pub const fn new(sentences: &'static [(&'static str, &'static str)]) -> Self {
        Self(sentences)
    }

    /// The code of this name, for a name that is put together while the program runs.
    pub const fn code(self, name: &str) -> Option<Code> {
        let mut at = 0;
        while at < self.0.len() {
            let (code, english) = self.0[at];
            if same(code.as_bytes(), name.as_bytes()) {
                return Some(Code { name: code, english });
            }
            at += 1;
        }
        None
    }

    /// The code of this name whose places are exactly these; anything else ends the build.
    #[doc(hidden)]
    pub const fn code_with(self, name: &str, places: &[&str]) -> Code {
        let Some(code) = self.code(name) else { panic!("the table has no sentence with this code") };
        let mut at = 0;
        while at < places.len() {
            assert!(code.has_place(places[at]), "the sentence has no place for one of the values");
            at += 1;
        }
        assert!(code.has_only(places), "a place of the sentence gets no value");
        code
    }

    pub fn codes(self) -> impl Iterator<Item = Code> {
        self.0.iter().map(|&(name, english)| Code { name, english })
    }

    /// The English of a sentence of which only the code and its values were kept; `None` for a code that this table does not have.
    pub fn again(self, said: &Said) -> Option<String> {
        if said.code == SENTENCES {
            let parts: Option<Vec<_>> = JOINED.iter().map_while(|name| said.values.get(*name)).map(|part| self.part_again(part)).collect();
            return Some(parts?.iter().map(Part::shown).collect::<Vec<_>>().join(" "));
        }
        let values: Option<Vec<_>> = said.values.iter().map(|(name, value)| Some((name.as_str(), self.part_again(value)?))).collect();
        Some(self.code(&said.code)?.say(values?).text)
    }

    fn part_again(self, value: &SaidValue) -> Option<Part> {
        Some(match value {
            SaidValue::Text(text) => Part::Text(text.clone()),
            SaidValue::Number(number) => Part::Number(number.clone()),
            SaidValue::Said(said) => Part::Text(self.again(said)?),
        })
    }
}

impl Code {
    pub const fn name(self) -> &'static str {
        self.name
    }

    pub const fn english(self) -> &'static str {
        self.english
    }

    /// The sentence with its values in their places. A sentence among them gives its text to the English and
    /// its said to the said; one without a said leaves the whole sentence without one, so that the page
    /// shows it in English rather than half translated.
    pub fn say<'a>(self, values: impl IntoIterator<Item = (&'a str, Part)>) -> Sentence {
        let values: IndexMap<&str, Part> = values.into_iter().collect();
        let mut form = self.english;
        // Two forms only in a sentence with a number: a `|` elsewhere is text (`/web off|search|sites|open`).
        if let (Some((one, other)), true) = (form.split_once('|'), form.contains("{n}")) {
            let is_one = matches!(values.get("n"), Some(Part::Number(n)) if n.as_f64() == Some(1.0));
            form = if is_one { one } else { other };
        }
        let mut text = String::with_capacity(form.len() + 32);
        while let Some((from, to)) = place(form.as_bytes(), 0) {
            let (before, in_braces, after) = (&form[..from - 1], &form[from - 1..=to], &form[to + 1..]);
            text.push_str(before);
            match values.get(&form[from..to]) {
                Some(value) => text.push_str(&value.shown()),
                None => text.push_str(in_braces),
            }
            form = after;
        }
        text.push_str(form);
        let said: Option<IndexMap<String, SaidValue>> = values.into_iter().map(|(name, value)| Some((name.to_owned(), value.said()?))).collect();
        Sentence { text, said: said.map(|values| Said { code: self.name.to_owned(), values }) }
    }

    const fn has_place(self, name: &str) -> bool {
        let (english, name) = (self.english.as_bytes(), name.as_bytes());
        let mut at = 0;
        while let Some((from, to)) = place(english, at) {
            if same_at(english, from, to, name) {
                return true;
            }
            at = to;
        }
        false
    }

    const fn has_only(self, names: &[&str]) -> bool {
        let english = self.english.as_bytes();
        let mut at = 0;
        while let Some((from, to)) = place(english, at) {
            let mut one = 0;
            while one < names.len() && !same_at(english, from, to, names[one].as_bytes()) {
                one += 1;
            }
            if one == names.len() {
                return false;
            }
            at = to;
        }
        true
    }
}

const fn same(a: &[u8], b: &[u8]) -> bool {
    same_at(a, 0, a.len(), b)
}

const fn same_at(text: &[u8], from: usize, to: usize, other: &[u8]) -> bool {
    if to - from != other.len() {
        return false;
    }
    let mut at = 0;
    while at < other.len() {
        if text[from + at] != other[at] {
            return false;
        }
        at += 1;
    }
    true
}

/// Where the name of the next place of `text` from `at` on begins and ends: letters and digits in braces, a letter first.
const fn place(text: &[u8], mut at: usize) -> Option<(usize, usize)> {
    while at < text.len() {
        if text[at] == b'{' && at + 1 < text.len() && text[at + 1].is_ascii_alphabetic() {
            let mut end = at + 2;
            while end < text.len() && text[end].is_ascii_alphanumeric() {
                end += 1;
            }
            if end < text.len() && text[end] == b'}' {
                return Some((at + 1, end));
            }
        }
        at += 1;
    }
    None
}

impl Sentence {
    /// A text that no code covers: shown as it is.
    pub fn plain(text: impl Into<String>) -> Self {
        Self { text: text.into(), said: None }
    }

    /// Sentences one after another, joined by a space, each keeping its own code; those without a text are
    /// left out. More than six have no code together.
    pub fn joined(parts: impl IntoIterator<Item = Self>) -> Self {
        let mut parts: Vec<Self> = parts.into_iter().filter(|part| !part.text.is_empty()).collect();
        if parts.len() == 1 {
            return parts.remove(0);
        }
        let text = parts.iter().map(|part| part.text.as_str()).collect::<Vec<_>>().join(" ");
        if parts.len() > JOINED.len() {
            return Self::plain(text);
        }
        let values: Option<IndexMap<_, _>> = JOINED.iter().zip(parts).map(|(name, part)| Some(((*name).to_owned(), SaidValue::Said(part.said?)))).collect();
        Self { text, said: values.map(|values| Said { code: SENTENCES.to_owned(), values }) }
    }
}

impl Part {
    fn shown(&self) -> String {
        match self {
            Self::Text(text) => text.clone(),
            Self::Number(number) => json::number(number.as_f64().unwrap_or_default()),
            Self::Sentence(sentence) => sentence.text.clone(),
        }
    }

    fn said(self) -> Option<SaidValue> {
        Some(match self {
            Self::Text(text) => SaidValue::Text(text),
            Self::Number(number) => SaidValue::Number(number),
            Self::Sentence(sentence) => SaidValue::Said(sentence.said?),
        })
    }
}

impl From<&str> for Part {
    fn from(text: &str) -> Self {
        Self::Text(text.to_owned())
    }
}

impl From<&String> for Part {
    fn from(text: &String) -> Self {
        Self::Text(text.clone())
    }
}

impl From<String> for Part {
    fn from(text: String) -> Self {
        Self::Text(text)
    }
}

impl From<Sentence> for Part {
    fn from(sentence: Sentence) -> Self {
        Self::Sentence(sentence)
    }
}

macro_rules! from_numbers {
    ($($number:ty),*) => {
        $(impl From<$number> for Part {
            fn from(number: $number) -> Self {
                Self::Number(number.into())
            }
        })*
    };
}

from_numbers!(u8, u16, u32, u64, usize, i32, i64, Number);

/// What a said that comes from outside may hold: the length of a code, of a value's name and of a text, the
/// values of one sentence, and how deep sentences may stand in it.
const CODE_MAX: usize = 100;
const NAME_MAX: usize = 40;
const TEXT_MAX: usize = 2000;
const VALUES_MAX: usize = 20;
const DEEP: usize = 3;
/// In the whole sentence, its sentences inside it included.
const ALL_VALUES_MAX: usize = 60;
const ALL_TEXT_MAX: usize = 8000;

impl Said {
    /// Takes a said that a runner sent: its token can be in an agent's hands. `None` for anything that is not
    /// a code with plain values within the bounds, so that a sentence the hub cannot vouch for is shown by
    /// its English text alone.
    pub fn from_outside(value: &Value) -> Option<Self> {
        Self::checked(value, 0, &mut Left { values: ALL_VALUES_MAX, text: ALL_TEXT_MAX })
    }

    fn checked(value: &Value, depth: usize, left: &mut Left) -> Option<Self> {
        let value = value.as_object().filter(|_| depth <= DEEP)?;
        let code = value.get("code")?.as_str().filter(|code| code.len() <= CODE_MAX && is_code(code))?;
        let values = match value.get("values") {
            None => IndexMap::new(),
            Some(values) => {
                let values = values.as_object().filter(|values| values.len() <= VALUES_MAX)?;
                values.iter().map(|(name, value)| Some((name.clone(), left.takes(name, value, depth)?))).collect::<Option<_>>()?
            }
        };
        Some(Self { code: code.to_owned(), values })
    }
}

struct Left {
    values: usize,
    text: usize,
}

impl Left {
    fn takes(&mut self, name: &str, value: &Value, depth: usize) -> Option<SaidValue> {
        if !is_value_name(name) {
            return None;
        }
        self.values = self.values.checked_sub(1)?;
        Some(match value {
            Value::String(text) => {
                let length = units(text);
                self.text = self.text.checked_sub(length).filter(|_| length <= TEXT_MAX)?;
                SaidValue::Text(text.clone())
            }
            Value::Number(number) => SaidValue::Number(number.clone()),
            inner => SaidValue::Said(Said::checked(inner, depth + 1, self)?),
        })
    }
}

/// Lower-case words of letters, digits and `_`, joined by dots, such as `chat.auth`. The page looks a code and a
/// value up by its name, so none is one that every object of JavaScript has.
fn is_code(code: &str) -> bool {
    let word = |word: &str| !word.is_empty() && word.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_');
    code.starts_with(|c: char| c.is_ascii_lowercase()) && code.split('.').all(word) && !json::is_inherited(code)
}

fn is_value_name(name: &str) -> bool {
    name.len() <= NAME_MAX && name.starts_with(|c: char| c.is_ascii_alphabetic()) && name.bytes().all(|b| b.is_ascii_alphanumeric()) && !json::is_inherited(name)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const TEST: Table = crate::table! {
        "sentences": "{a} {b} {c} {d} {e} {f}",
        "test.stopped": "Stopped.",
        "test.files": "{agent} has {n} file.|{agent} has {n} files.",
        "test.outer": "Not started: {reason}.",
        "test.help": "`/web off|search` and {braces that} {are, no} {place}",
    };

    fn sent(sentence: &Sentence) -> Value {
        serde_json::to_value(&sentence.said).unwrap()
    }

    #[test]
    fn is_its_english_and_its_code_with_its_values() {
        let files = |n: Number| sentence!(TEST, "test.files", agent = "Codex", n = n);
        assert_eq!(files(2.into()).text, "Codex has 2 files.");
        assert_eq!(files(1.into()).text, "Codex has 1 file.");
        assert_eq!(files(Number::from_f64(1.5).unwrap()).text, "Codex has 1.5 files.");
        assert_eq!(files(Number::from_f64(1.0).unwrap()).text, "Codex has 1 file.");
        assert_eq!(sent(&files(2.into())), json!({ "code": "test.files", "values": { "agent": "Codex", "n": 2 } }));
        assert_eq!(sent(&sentence!(TEST, "test.stopped")), json!({ "code": "test.stopped" }));
        // What stands in a place is not looked at for places, and a `|` without a number is text.
        assert_eq!(sentence!(TEST, "test.outer", reason = "{reason}|{n}").text, "Not started: {reason}|{n}.");
        assert_eq!(sentence!(TEST, "test.help", place = "x").text, "`/web off|search` and {braces that} {are, no} x");
    }

    #[test]
    fn a_sentence_in_it_gives_its_said_or_leaves_it_without_one() {
        let coded = sentence!(TEST, "test.outer", reason = sentence!(TEST, "test.stopped"));
        assert_eq!((coded.text.as_str(), sent(&coded)), ("Not started: Stopped..", json!({ "code": "test.outer", "values": { "reason": { "code": "test.stopped" } } })));
        let free = sentence!(TEST, "test.outer", reason = Sentence::plain("Something the CLI said"));
        assert_eq!(free, Sentence::plain("Not started: Something the CLI said."));
    }

    #[test]
    fn a_code_made_while_the_program_runs() {
        assert_eq!(TEST.code("test.none"), None);
        let code = TEST.code("test.outer").unwrap();
        assert_eq!((code.name(), code.english()), ("test.outer", "Not started: {reason}."));
        assert_eq!(code.say([]).text, "Not started: {reason}.");
    }

    #[test]
    fn several_are_joined_and_keep_their_codes() {
        let stopped = || sentence!(TEST, "test.stopped");
        assert_eq!(Sentence::joined([stopped(), Sentence::plain("")]), stopped());
        assert_eq!(Sentence::joined([]), Sentence { text: String::new(), said: Some(Said { code: "sentences".into(), values: IndexMap::new() }) });
        let two = Sentence::joined([stopped(), sentence!(TEST, "test.outer", reason = "x")]);
        assert_eq!(two.text, "Stopped. Not started: x.");
        assert_eq!(sent(&two), json!({ "code": "sentences", "values": { "a": { "code": "test.stopped" }, "b": { "code": "test.outer", "values": { "reason": "x" } } } }));
        assert_eq!(TEST.again(&two.said.unwrap()).unwrap(), two.text);
        assert_eq!(Sentence::joined([stopped(), Sentence::plain("Free.")]), Sentence::plain("Stopped. Free."));
        assert_eq!(Sentence::joined(std::iter::repeat_with(stopped).take(7)).said, None);
    }

    #[test]
    fn its_english_is_made_again_from_what_is_kept() {
        let kept: Said = serde_json::from_value(json!({ "code": "share.person_shared", "values": { "name": "Mia", "handle": "mia" } })).unwrap();
        assert_eq!(HUB.again(&kept).unwrap(), "Shared with Mia (@mia)");
        assert_eq!(HUB.again(&Said { code: "share.none".into(), ..kept }), None);
    }

    #[test]
    fn the_hubs_codes_are_codes_and_each_is_there_once() {
        let mut seen = std::collections::HashSet::new();
        for code in HUB.codes() {
            assert!(is_code(code.name()), "{}", code.name());
            assert!(seen.insert(code.name()), "{} is there twice", code.name());
        }
    }

    #[test]
    fn a_said_from_outside_is_a_code_with_plain_values_or_nothing() {
        for good in [
            json!({ "code": "run.stopped" }),
            json!({ "code": "run.x", "values": { "agent": "Codex", "n": 3, "why": { "code": "run.y" } } }),
            json!({ "code": "run.x", "values": { "a": "x".repeat(2000), "b": "x".repeat(2000), "c": "x".repeat(2000), "d": "x".repeat(2000) } }),
        ] {
            assert_eq!(serde_json::to_value(Said::from_outside(&good)).unwrap(), good);
        }
        assert_eq!(Said::from_outside(&json!({ "code": "run.x", "values": {}, "more": 1 })), Some(Said { code: "run.x".into(), values: IndexMap::new() }));

        let many = |n: usize| -> Value { (0..n).map(|i| (format!("v{i}"), json!("x"))).collect::<serde_json::Map<_, _>>().into() };
        let inner = || json!({ "code": "run.y", "values": many(20) });
        assert!(Said::from_outside(&json!({ "code": "run.x", "values": { "a": inner(), "b": inner() } })).is_some());
        let nested = |deep: usize| (0..deep).fold(json!({ "code": "a" }), |said, _| json!({ "code": "a", "values": { "v": said } }));
        assert!(Said::from_outside(&nested(3)).is_some());
        for bad in [
            json!(null),
            json!("run.x"),
            json!([]),
            json!({}),
            json!({ "code": "Run.X" }),
            json!({ "code": "run x" }),
            json!({ "code": "run." }),
            json!({ "code": ".run" }),
            json!({ "code": "_run" }),
            json!({ "code": "a".repeat(101) }),
            json!({ "code": "constructor" }),
            json!({ "code": "run.x", "values": null }),
            json!({ "code": "run.x", "values": [] }),
            json!({ "code": "run.x", "values": { "a-b": "1" } }),
            json!({ "code": "run.x", "values": { "toString": "1" } }),
            json!({ "code": "run.x", "values": { "__proto__": "1" } }),
            json!({ "code": "run.x", "values": { "a": true } }),
            json!({ "code": "run.x", "values": { "a": ["a"] } }),
            json!({ "code": "run.x", "values": { "a": "x".repeat(2001) } }),
            json!({ "code": "run.x", "values": { "a": "🥛".repeat(1001) } }),
            json!({ "code": "run.x", "values": { "a": { "code": "bad code" } } }),
            json!({ "code": "run.x", "values": { "a": "x".repeat(2000), "b": "x".repeat(2000), "c": "x".repeat(2000), "d": "x".repeat(2000), "e": "x" } }),
            json!({ "code": "run.x", "values": { "a": inner(), "b": inner(), "c": inner() } }),
            json!({ "code": "run.x", "values": many(21) }),
            nested(4),
        ] {
            assert_eq!(Said::from_outside(&bad), None, "{bad}");
        }
    }
}
