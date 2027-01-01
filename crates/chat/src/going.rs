//! What is known of the runs that go for only as long as they do: what each said so far, when it was last heard of, and
//! the tokens and keys that their agents act with. Whether a run goes is what is stored of it; this follows from that, and is
//! made anew when the hub starts, while the agents work on.

use std::collections::hash_map::Entry;
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use schemars::JsonSchema;
use serde::Serialize;
use tilee_kit::{RunKind, Time};
use tilee_rules::said::Said;
use tilee_rules::text::{first_units, units};

use crate::conversation::Conversation;

/// The longest answer that a run gives, in UTF-16 units. Nor does a page get more of what it says on the way.
pub(crate) const ANSWER: usize = 100_000;
/// How many lines of what it does are shown.
const LINES: usize = 20;

#[derive(Default)]
pub(crate) struct Going(Mutex<Table>);

#[derive(Default)]
struct Table {
    runs: HashMap<Arc<str>, One>,
    /// The runs by the hashes of their tokens.
    tokens: HashMap<String, Arc<str>>,
    /// Those with a model of the server, by the hashes of their keys to it.
    model_keys: HashMap<String, Arc<str>>,
}

struct One {
    account: Arc<str>,
    kind: RunKind,
    conversation: Conversation,
    has: Secrets,
    /// The workspace has it.
    sent: bool,
    /// The workspace said something about it.
    heard: bool,
    last: Time,
    so_far: SoFar,
}

/// What a run said and did, for a page that opens in the middle of it.
#[derive(Clone, Default, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SoFar {
    text: String,
    #[serde(skip)]
    units: usize,
    /// The last lines of what it does, the oldest first.
    activity: VecDeque<String>,
    /// Their codes, null where a line has none.
    activity_said: VecDeque<Option<Said>>,
    /// While it waits for the server's AI: how many other people come before, or none where something else of its account does.
    #[serde(skip_serializing_if = "Option::is_none")]
    before: Option<usize>,
}

/// What a run shows to the hub, as hashes.
#[derive(Clone, Default)]
pub(crate) struct Secrets {
    pub token: String,
    /// What the server's AI answers it for, and with which of its models, where that is its agent. A run from before there
    /// was more than one names none.
    pub model_key: Option<(String, Option<String>)>,
}

/// A run that goes, for whoever asks with its token.
pub(crate) struct Its {
    pub account: Arc<str>,
    pub run: Arc<str>,
    pub kind: RunKind,
}

impl Going {
    /// A run goes from now on, and whoever has its token acts for it.
    pub fn begins(&self, run: Its, conversation: Conversation, has: Secrets, now: Time) {
        self.goes(run, conversation, has, now, false);
    }

    /// A run went already when the hub stopped, so its workspace has it. Nothing changes for one that is known.
    pub fn went_on(&self, run: Its, conversation: Conversation, has: Secrets, now: Time) {
        self.goes(run, conversation, has, now, true);
    }

    fn goes(&self, Its { account, run, kind }: Its, conversation: Conversation, has: Secrets, now: Time, sent: bool) {
        let Table { runs, tokens, model_keys } = &mut *self.table();
        if let Entry::Vacant(place) = runs.entry(run) {
            tokens.insert(has.token.clone(), Arc::clone(place.key()));
            model_keys.extend(has.model_key.clone().map(|(key, _)| (key, Arc::clone(place.key()))));
            place.insert(One { account, kind, conversation, has, sent, heard: sent, last: now, so_far: SoFar::default() });
        }
    }

    /// The workspace has the run now; `false` when it was ended meanwhile.
    pub fn is_sent(&self, run: &str) -> bool {
        self.with(run, |one| one.sent = true).is_some()
    }

    pub fn was_sent(&self, run: &str) -> bool {
        self.with(run, |one| one.sent).unwrap_or_default()
    }

    /// The workspace says something about the run.
    pub fn hears<T>(&self, run: &str, now: Time, what: impl FnOnce(&mut SoFar) -> T) -> Option<T> {
        self.with(run, |one| {
            (one.heard, one.last) = (true, now);
            what(&mut one.so_far)
        })
    }

    pub(crate) fn was_heard(&self, run: &str) -> bool {
        self.with(run, |one| one.heard).unwrap_or_default()
    }

    pub fn so_far(&self, run: &str) -> SoFar {
        self.with(run, |one| one.so_far.clone()).unwrap_or_default()
    }

    /// The runs of which nothing was heard since then, each with its account.
    pub(crate) fn silent_since(&self, then: Time) -> Vec<(Arc<str>, Arc<str>)> {
        self.table().runs.iter().filter(|(_, one)| one.last < then).map(|(run, one)| (Arc::clone(&one.account), Arc::clone(run))).collect()
    }

    /// The run that goes with the token that has this hash.
    pub fn with_token(&self, hash: &str) -> Option<Its> {
        let table = self.table();
        table.its(table.tokens.get(hash)?)
    }

    /// The run that goes with the key to a model of the server that has this hash.
    pub fn with_model_key(&self, hash: &str) -> Option<Its> {
        let table = self.table();
        table.its(table.model_keys.get(hash)?)
    }

    /// The model that a run of the server's AI works with, if it names one.
    pub fn model_of(&self, run: &str) -> Option<String> {
        self.with(run, |one| one.has.model_key.clone())??.1
    }

    /// So many people come before the run at the server's AI, or it waits no longer. The answer is the conversation that it goes
    /// in.
    pub fn waits(&self, run: &str, before: Option<usize>) -> Option<Conversation> {
        self.with(run, |one| {
            one.so_far.before = before;
            one.conversation.clone()
        })
    }

    /// The run goes no longer.
    pub fn over(&self, run: &str) {
        let mut table = self.table();
        if let Some(one) = table.runs.remove(run) {
            table.tokens.remove(&one.has.token);
            one.has.model_key.map(|(key, _)| table.model_keys.remove(&key));
        }
    }

    /// Nothing of the account goes any longer.
    pub fn forget(&self, account: &str) {
        let runs: Vec<_> = self.table().runs.iter().filter(|(_, one)| *one.account == *account).map(|(run, _)| Arc::clone(run)).collect();
        runs.iter().for_each(|run| self.over(run));
    }

    fn with<T>(&self, run: &str, what: impl FnOnce(&mut One) -> T) -> Option<T> {
        self.table().runs.get_mut(run).map(what)
    }

    fn table(&self) -> MutexGuard<'_, Table> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Table {
    fn its(&self, run: &Arc<str>) -> Option<Its> {
        let One { account, kind, .. } = self.runs.get(run)?;
        Some(Its { account: Arc::clone(account), run: Arc::clone(run), kind: kind.clone() })
    }
}

impl SoFar {
    /// Takes more of its text: as much as an answer may still have, which is what the pages get of it.
    pub fn says(&mut self, text: &str) -> Option<String> {
        let more = first_units(text, ANSWER.saturating_sub(self.units));
        self.units += units(more);
        self.text.push_str(more);
        (!more.is_empty()).then(|| more.to_owned())
    }

    /// Takes a line of what it does; `false` for the one that stands there already, by which a workspace says that a long
    /// step still goes on.
    pub fn does(&mut self, line: &str, said: Option<&Said>) -> bool {
        if line.is_empty() || self.activity.back().is_some_and(|last| last == line) {
            return false;
        }
        if self.activity.len() == LINES {
            self.activity.pop_front();
            self.activity_said.pop_front();
        }
        self.activity.push_back(line.to_owned());
        self.activity_said.push_back(said.cloned());
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_gets_as_much_of_a_run_as_an_answer_may_have() {
        let mut so_far = SoFar::default();
        assert_eq!(so_far.says("é").as_deref(), Some("é"));
        assert_eq!(so_far.says(&"x".repeat(ANSWER)).map(|more| more.len()), Some(ANSWER - 1));
        assert_eq!((so_far.says("more"), so_far.units), (None, ANSWER));
    }

    #[test]
    fn the_last_lines_of_what_a_run_does_are_kept_and_none_twice_in_a_row() {
        let mut so_far = SoFar::default();
        let took: Vec<bool> = ["Reading", "Reading", "", "Building", "Reading"].iter().map(|line| so_far.does(line, None)).collect();
        assert_eq!(took, [true, false, false, true, true]);
        for n in 0..LINES {
            so_far.does(&n.to_string(), None);
        }
        assert_eq!((so_far.activity.len(), so_far.activity_said.len(), so_far.activity[0].as_str()), (LINES, LINES, "0"));
    }
}
