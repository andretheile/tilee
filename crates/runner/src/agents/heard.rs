//! What a CLI lets hear of itself while it works, in the words of every one of them.
//!
//! Each CLI prints lines of JSON in a form of its own. A [`Reader`] of its own says here what a line means, and what follows
//! from that is the same for all: what the person sees of it, what the answer is, and whether there is one.

use std::collections::{BTreeMap, BTreeSet};
use std::mem::take;
use std::path::PathBuf;

use rustix::process::Pid;
use serde_json::{Value, json};
use tilee_rules::agents::ErrorKind;
use tilee_rules::said::Sentence;
use tilee_rules::text::{first_units, trim};

use super::activity::{self, Does};

/// The most characters that the name of a model has.
const MODEL: usize = 100;
/// So many calls of its tools are remembered.
const CALLS: usize = 10_000;
/// So much is kept of why one failed.
const WORDS: usize = 1000;
/// The name of a tool that changes several files at once.
pub const PATCH: &str = "apply_patch";

/// Reads the lines of one run.
pub trait Reader: Send {
    fn line(&mut self, line: &Value, heard: &mut Heard);
}

/// What there is to know of a run while it goes.
#[derive(Clone, Debug, PartialEq)]
pub enum Event {
    /// Its CLI was started, maybe once more: this is the first process of it.
    Starts(Pid),
    /// It has printed its first line.
    Prints,
    /// More of what it says.
    Says(String),
    /// What it does now.
    Does(Sentence),
}

/// What went wrong, as the CLI says it.
#[derive(Clone, Debug, PartialEq)]
pub struct Wrong {
    /// Nothing where the CLI does not say it by a word of its own. Then its text may tell.
    pub kind: Option<ErrorKind>,
    pub message: Sentence,
}

impl Wrong {
    pub fn new(message: impl Into<String>) -> Self {
        Self::of(None, message)
    }

    pub fn of(kind: Option<ErrorKind>, message: impl Into<String>) -> Self {
        Self { kind, message: Sentence::plain(message) }
    }
}

/// One use of a tool, as the CLI tells of it.
#[derive(Clone, Debug, PartialEq)]
pub struct Call {
    pub tool: String,
    pub does: Does,
    pub input: Value,
    /// Whether it worked, or what the CLI says of why not. Nothing for as long as that is not known.
    pub ended: Option<Result<(), String>>,
}

/// What a check goes by beside the answer.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Trace {
    pub calls: Vec<Call>,
    /// The tools that the CLI says it has.
    pub offered: BTreeSet<String>,
}

pub struct Heard {
    /// Where it works.
    folder: PathBuf,
    events: Vec<Event>,
    /// The files that its own tools wrote.
    wrote: Vec<PathBuf>,
    said: String,
    /// What it says is in parts, each a paragraph or more: where the last one with words begins.
    last: usize,
    /// Which part it is in. A tool ends one.
    part: Option<(String, u64)>,
    /// The messages that came in pieces.
    in_pieces: BTreeSet<String>,
    calls: BTreeSet<String>,
    /// What there is for a check, with where in it the call of a name is.
    trace: Option<(Trace, BTreeMap<String, usize>)>,
    has_begun: bool,
    session: Option<String>,
    model: Option<String>,
    context: Option<u64>,
    trouble: Option<Wrong>,
    is_over: bool,
    /// The answer that it names itself, or why it has none.
    word: Option<Result<String, Wrong>>,
}

impl Heard {
    pub fn new(folder: PathBuf) -> Self {
        Self {
            folder,
            events: Vec::new(),
            wrote: Vec::new(),
            said: String::new(),
            last: 0,
            part: None,
            in_pieces: BTreeSet::new(),
            calls: BTreeSet::new(),
            trace: None,
            has_begun: false,
            session: None,
            model: None,
            context: None,
            trouble: None,
            is_over: false,
            word: None,
        }
    }

    /// The same for a check, which has to know of every use of a tool.
    pub fn traced(folder: PathBuf) -> Self {
        Self { trace: Some(Default::default()), ..Self::new(folder) }
    }

    /// A piece of a message. `block` tells the parts of one message from each other.
    pub fn piece(&mut self, message: &str, block: u64, text: &str) {
        if !self.in_pieces.contains(message) {
            self.in_pieces.insert(message.to_owned());
        }
        self.says(message, block, text);
    }

    /// A block of a message as a whole, which may have come in pieces before.
    pub fn whole(&mut self, message: &str, block: u64, text: &str) {
        if !self.in_pieces.contains(message) {
            self.says(message, block, text);
        }
    }

    fn says(&mut self, message: &str, block: u64, text: &str) {
        if text.is_empty() {
            return;
        }
        let mut more = String::new();
        if self.part.as_ref().is_none_or(|(in_message, in_block)| in_message != message || *in_block != block) {
            self.part = Some((message.to_owned(), block));
            if !self.said.is_empty() {
                // Up to the blank line between two of them.
                more = "\n".repeat(2 - self.said.chars().rev().take(2).take_while(|&c| c == '\n').count());
            }
            if !trim(&self.said[self.last..]).is_empty() {
                self.last = self.said.len() + more.len();
            }
        }
        more.push_str(text);
        self.said.push_str(&more);
        self.has_begun = true;
        self.events.push(Event::Says(more));
    }

    /// It uses a tool. `call` is its name for this one use, which it may speak of more than once.
    pub fn uses(&mut self, call: &str, tool: &str, input: &Value) {
        self.traces(call, tool, || input.clone());
        self.does(call, activity::of(tool, input, &self.folder));
    }

    /// What came of a use of a tool. One that failed stays so.
    pub fn has_used(&mut self, call: &str, ended: Result<(), &str>) {
        if let Some((trace, at)) = &mut self.trace
            && let Some(call) = at.get(call).and_then(|&at| trace.calls.get_mut(at))
            && !matches!(call.ended, Some(Err(_)))
        {
            call.ended = Some(ended.map_err(|words| first_units(words, WORDS).to_owned()));
        }
    }

    /// It has a tool of this name.
    pub fn offers(&mut self, tool: &str) {
        if let Some((trace, _)) = &mut self.trace {
            trace.offered.insert(tool.to_owned());
        }
    }

    fn traces(&mut self, call: &str, tool: &str, input: impl FnOnce() -> Value) {
        let Some((trace, at)) = &mut self.trace else { return };
        if let Some(call) = at.get(call).filter(|_| !call.is_empty()).and_then(|&at| trace.calls.get_mut(at)) {
            // The first word of it may have come without what it was given.
            let input = input();
            if input.as_object().is_some_and(|input| !input.is_empty()) {
                call.input = input;
            }
        } else if trace.calls.len() < CALLS {
            at.insert(call.to_owned(), trace.calls.len());
            trace.calls.push(Call { tool: tool.to_owned(), does: Does::by(tool), input: input(), ended: None });
        }
    }

    fn does(&mut self, call: &str, what: Sentence) {
        if !call.is_empty() && self.calls.len() < CALLS && !self.calls.insert(call.to_owned()) {
            return;
        }
        self.part = None;
        self.has_begun = true;
        self.events.push(Event::Does(what));
    }

    /// It changes several files at once.
    pub fn edits(&mut self, call: &str, files: &[&str]) {
        self.traces(call, PATCH, || json!({ "paths": files }));
        self.does(call, activity::edits(files, &self.folder));
    }

    /// One of its own tools has written a file.
    pub fn wrote(&mut self, file: &str) {
        self.wrote.push(self.folder.join(file));
    }

    /// The name of its session, by which it goes on with it another time. It becomes an argument of the CLI then.
    pub fn is_in(&mut self, session: &Value) {
        if let Some(session) = session.as_str().filter(|session| is_session(session)) {
            self.session = Some(session.to_owned());
        }
    }

    /// The model that answers.
    pub fn is_by(&mut self, model: &Value) {
        let model: String = model.as_str().unwrap_or_default().chars().filter(|c| !c.is_ascii_control()).collect();
        let model = trim(&model);
        // Claude Code names a message of its own so.
        if !model.is_empty() && model != "<synthetic>" && model.chars().count() <= MODEL {
            self.model = Some(model.to_owned());
        }
    }

    /// So many tokens the model read before it answered just now, those that its vendor still had included: the whole
    /// conversation as it stood then.
    pub fn has_read<const N: usize>(&mut self, tokens: [&Value; N]) {
        let tokens = tokens.into_iter().filter_map(Value::as_u64).fold(0, u64::saturating_add);
        if tokens > 0 {
            self.context = Some(tokens);
        }
    }

    /// Something went wrong, after which it may still go on. It is why there is no answer if there is none.
    pub fn is_in_trouble(&mut self, wrong: Wrong) {
        self.trouble = Some(wrong);
    }

    /// It did what it was asked. The answer is what it said last when `answer` is empty.
    pub fn has_answered(&mut self, answer: &str) {
        self.has_ended();
        // What went wrong first stays so.
        self.word.get_or_insert(Ok(trim(answer).to_owned()));
    }

    pub fn has_failed(&mut self, wrong: Wrong) {
        self.has_ended();
        if !matches!(self.word, Some(Err(_))) {
            self.word = Some(Err(wrong));
        }
    }

    /// It does nothing more, whether it was well or not.
    pub fn has_ended(&mut self) {
        self.is_over = true;
    }

    /// It goes on, although it had said that it was over.
    pub fn goes_on(&mut self) {
        if matches!(self.word, Some(Ok(_))) {
            (self.word, self.is_over) = (None, false);
        }
    }

    pub(super) fn is_over(&self) -> bool {
        self.is_over
    }

    /// Whether it did or said anything.
    pub(super) fn has_begun(&self) -> bool {
        self.has_begun
    }

    pub(super) fn new_events(&mut self) -> Vec<Event> {
        take(&mut self.events)
    }

    pub(super) fn new_files(&mut self) -> Vec<PathBuf> {
        take(&mut self.wrote)
    }

    /// What it was in the end: what it said, its answer or why there is none, if it said that, and by whom and where.
    pub(super) fn end(self) -> End {
        let Self { said, last, word, trouble, session, model, context, trace, .. } = self;
        let word = match word {
            Some(Ok(answer)) if answer.is_empty() => Some(Ok(trim(&said[last..]).to_owned())),
            Some(word) => Some(word),
            None => trouble.map(Err),
        };
        End { said, word, session, model, context, trace: trace.map(|(trace, _)| trace).unwrap_or_default() }
    }
}

#[derive(Default)]
pub(super) struct End {
    pub said: String,
    pub word: Option<Result<String, Wrong>>,
    pub session: Option<String>,
    pub model: Option<String>,
    /// How long the conversation was in the end, in tokens, where the CLI says it.
    pub context: Option<u64>,
    pub trace: Trace,
}

/// Whether a text can be the name of a CLI's session: it never reads as an option.
pub fn is_session(name: &str) -> bool {
    let is_own = |b: u8| b.is_ascii_alphanumeric() || b"_.:-".contains(&b);
    name.len() <= 128 && name.starts_with(|c: char| c.is_ascii_alphanumeric()) && name.bytes().all(is_own)
}

/// The text of a line's part, or none.
pub fn text(part: &Value) -> &str {
    part.as_str().unwrap_or_default()
}

/// What a CLI makes heard with these lines, for the tests of each reader.
#[cfg(test)]
pub(super) fn hear(mut reader: Box<dyn Reader>, lines: &[Value]) -> (Vec<Event>, End) {
    let mut heard = Heard::traced("/repo".into());
    for line in lines {
        reader.line(line, &mut heard);
    }
    (heard.new_events(), heard.end())
}
