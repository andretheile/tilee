//! The end of a run: its answer, and what the person is told besides.

use std::mem;

use std::sync::Arc;

use serde::Deserialize;
use serde_json::json;
use tilee_kit::{Answer, Own};
use tilee_rules::agents::{Agent, label};
use tilee_rules::names::TileName;
use tilee_rules::said::{Part, Said, Sentence};
use tilee_rules::say;
use tilee_rules::text::{first_units, spaced, trim, units};

use crate::given::FileShown;
use crate::going::ANSWER;
use crate::heard::{UpTo, from_outside};
use crate::message::{Message, Notice, UNDER, Under, one_of};
use crate::run::{ErrorKind, Internet, Kept, Origin, Run, RunError, Status};
use crate::settings::Kind;
use crate::turns::introduced;
use crate::{Chat, Ended, store};

/// How long the reason may be why a run did not end well.
const ERROR: usize = 500;

/// From so many tokens on, a conversation is long: each step of a run takes longer then, as the model reads all of it anew.
const LONG: u64 = 200_000;

/// How a run ended, as its workspace says it. The default is an end that the workspace says nothing of.
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct End {
    ok: bool,
    /// The answer.
    #[serde(default)]
    text: String,
    error: Option<Why>,
    /// The files that the assistant changed and that were put back.
    #[serde(default)]
    reverted: UpTo<Path, 50>,
    /// Where its new files went.
    stray: Option<Stray>,
    /// The tiles that the builder changed.
    #[serde(default)]
    widgets: UpTo<TileName, 50>,
    /// The tiles whose copy for others the builder changed.
    #[serde(default)]
    offers: UpTo<TileName, 50>,
    /// The tiles that it merged with their newer version.
    #[serde(default)]
    updates: UpTo<TileName, 50>,
    /// The tiles whose instructions for the assistant it changed.
    #[serde(default)]
    playbooks: UpTo<TileName, 50>,
    /// The looks of the person's own that it made or changed.
    #[serde(default)]
    looks: UpTo<TileName, 50>,
    /// The model that answered.
    model: Option<String>,
    /// How long the agent's conversation is now, in tokens, where the agent says it.
    context_tokens: Option<u64>,
    /// The agent refused the thinking level, and did the run without one.
    #[serde(default)]
    effort_ignored: bool,
    /// The name that stood in for the chosen model's, which ends in another thinking level than the chosen one.
    model_as: Option<String>,
    /// What the builder made of the board. Its history says that too, so nothing is done with it here.
    #[serde(rename = "commit")]
    _commit: Option<Commit>,
    /// The files that the answer names.
    #[serde(skip)]
    files: Vec<FileShown>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Why {
    kind: ErrorKind,
    #[serde(default)]
    message: String,
    #[serde(default, deserialize_with = "from_outside")]
    message_said: Option<Said>,
}

/// A file in the workspace, as a person reads it.
#[derive(Deserialize)]
#[serde(try_from = "String")]
struct Path(String);

impl TryFrom<String> for Path {
    type Error = &'static str;

    fn try_from(path: String) -> Result<Self, &'static str> {
        if (1..=300).contains(&units(&path)) { Ok(Self(spaced(&path, |c| c.is_ascii_control()))) } else { Err("a path has 1 to 300 characters") }
    }
}

/// How git calls a commit, whole or cut.
#[derive(Deserialize)]
#[serde(try_from = "String")]
struct Commit;

impl TryFrom<String> for Commit {
    type Error = &'static str;

    fn try_from(name: String) -> Result<Self, &'static str> {
        let is_one = (4..=64).contains(&name.len()) && name.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte));
        if is_one { Ok(Self) } else { Err("commit must be a commit sha") }
    }
}

/// `.board/stray-<run>`, a folder that the workspace made.
#[derive(Deserialize)]
#[serde(try_from = "String")]
struct Stray(String);

impl TryFrom<String> for Stray {
    type Error = &'static str;

    fn try_from(folder: String) -> Result<Self, &'static str> {
        let name = folder.strip_prefix(".board/").unwrap_or(&folder);
        let name = name.strip_suffix('/').unwrap_or(name);
        let is_one = name.strip_prefix("stray-").is_some_and(|of| (1..=100).contains(&of.len()) && of.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte)));
        if is_one { Ok(Self(format!(".board/{name}"))) } else { Err("stray is a folder .board/stray-<run id>") }
    }
}

impl End {
    /// Leaves only those of the changed tiles whose person has to know of it: they are in the gallery, where others see them
    /// as they were.
    pub(crate) fn leaves_offered(&mut self, is_offered: impl Fn(&TileName) -> Answer<bool>) -> Answer<()> {
        let mut offered = Vec::new();
        for tile in mem::take(&mut self.widgets.0) {
            if offered.len() < UNDER && !self.offers.0.iter().take(UNDER).any(|other| *other == tile) && is_offered(&tile)? {
                offered.push(tile);
            }
        }
        self.widgets.0 = offered;
        Ok(())
    }

    /// Finds the files that the answer names, so that it is shown with them.
    pub(crate) fn finds_files(&mut self, named: impl Fn(&str) -> Answer<Vec<FileShown>>) -> Answer<()> {
        self.files = named(trim(&self.text))?;
        Ok(())
    }

    /// Why it did not end well, if it did not.
    pub fn error(&self) -> Option<RunError> {
        let why = |Why { kind, message, message_said }: &Why| {
            let shown = first_units(trim(message), ERROR);
            // A message that was cut is not what its code says.
            RunError { kind: *kind, message: shown.to_owned(), message_said: message_said.clone().filter(|_| shown == trim(message)) }
        };
        let unsaid = || RunError::new(ErrorKind::Crash, say!("chat.run_failed"));
        (!self.ok).then(|| self.error.as_ref().map_or_else(unsaid, why))
    }
}

/// What the person is told of an end.
struct Told<'a> {
    run: &'a Run,
    messages: Vec<Message>,
    now: tilee_kit::Time,
}

impl Told<'_> {
    fn notice(&mut self, about: Notice, sentence: Sentence) {
        self.messages.push(Message::about(self.run, about, sentence, self.now));
    }
}

impl Chat {
    /// A run is over: its token holds no longer, its answer and what went wrong stand in its conversation, and the next
    /// one goes.
    pub(crate) fn end(&self, own: &Own<'_>, mut kept: Kept, error: Option<RunError>, mut end: End) -> Answer<Run> {
        let had_gone = kept.run.status == Status::Running;
        (kept.token, kept.model_key) = (None, None);
        kept.run.ended_at = Some(own.now());
        kept.run.status = match error.as_ref().map(|error| error.kind) {
            None => Status::Done,
            Some(ErrorKind::Cancelled) => Status::Cancelled,
            Some(_) => Status::Failed,
        };
        kept.run.error = error;
        if had_gone && kept.run.status != Status::Done {
            // Its agent may not have begun, and then nobody heard which tile the chat is about.
            introduced(own, &kept.run.conversation, None)?;
        }

        let mut told = Told { run: &kept.run, messages: Vec::new(), now: own.now() };
        let answer = answer(&kept, &end);
        let has_answer = answer.is_some();
        let text = answer.as_ref().map(|(words, _)| words.text.clone());
        if let Some((words, under)) = answer {
            let mut message = Message::answer(&kept.run, words, under, model(&end), own.now());
            message.files = mem::take(&mut end.files);
            told.messages.push(message);
        }
        about_setting(own, &mut told, &kept, &end, has_answer)?;
        about_files(&mut told, &end);
        let failure = failure(&kept);
        let why = failure.as_ref().map(|(_, sentence)| sentence.text.clone());
        if let Some((about, sentence)) = failure {
            told.notice(about, sentence);
        }
        let messages = told.messages;
        self.say(own, Some(&kept), &messages)?;
        self.show_run(own, &kept.run)?;
        let told_on = self.tells_end(own, &kept.run, text.as_deref(), why.as_deref())?;

        let run = kept.run.clone();
        let took = run.started_at.map_or(0, |began| (own.now().0 - began.0).max(0));
        let (chat, account): (_, Arc<str>) = (self.clone(), own.id().into());
        own.after(move || {
            chat.going.over(&run.id);
            let cause = if run.origin == Origin::Routine { "routine" } else { "chat" };
            // To the nearest second.
            chat.kit.happened("run.ended", [("account", json!(*account)), ("cause", json!(cause)), ("outcome", json!(run.status)), ("seconds", json!((took + 500) / 1000))]);
            chat.kit.tell(&Ended { account: Arc::clone(&account), run, answer: text, failure: why, told_on });
            if had_gone {
                let (kit, next) = (Arc::clone(&chat.kit), chat);
                kit.work.begin(async move { next.go_on(&account).await });
            }
        });
        Ok(kept.run)
    }
}

/// What the agent said, or what the hub says for it where only something under its answer does; with that. A run that has
/// nothing to say leaves nothing.
fn answer(kept: &Kept, end: &End) -> Option<(Sentence, Under)> {
    let is_done = kept.run.status == Status::Done;
    let built = Kind::of(&kept.run) == Kind::Builder;
    let some = |tiles: &UpTo<TileName, 50>, are_shown: bool| tiles.0.iter().filter(|_| are_shown).take(UNDER).cloned().collect::<Vec<_>>();
    let mut under = Under {
        prepared: some(&end.offers, built && is_done),
        changed_offered: some(&end.widgets, built && is_done),
        merged: some(&end.updates, built && is_done),
        playbooks: some(&end.playbooks, built),
        looks: some(&end.looks, built),
        is_long: built && end.context_tokens.is_some_and(|tokens| tokens >= LONG),
        ..kept.under.clone()
    };
    if !is_done {
        under.next.clear();
    }
    let text = trim(&end.text);
    let words = if !(text.is_empty() || kept.quiet && says_nothing(text)) {
        Sentence::plain(first_units(text, ANSWER))
    } else if !under.offers.is_empty() {
        say!("chat.offers_only")
    } else if !under.prepared.is_empty() {
        say!("chat.copy_only")
    } else if !under.merged.is_empty() {
        say!("chat.merged_only")
    } else if !under.looks.is_empty() {
        say!("chat.looks_only")
    } else if !under.playbooks.is_empty() {
        say!("chat.playbooks_only")
    } else if under.suggestion.is_some() {
        say!("chat.suggestion_only")
    } else if !under.proposed.is_empty() {
        say!("chat.proposed_only")
    } else if under.settings {
        say!("chat.settings_only")
    } else if !under.keys.is_empty() {
        say!("chat.key_only")
    } else if !under.pages.is_empty() {
        say!("chat.page_only")
    } else if !under.contents.is_empty() && kept.run.routine.is_none() {
        say!("chat.contents_only")
    } else {
        return None;
    };
    Some((words, under))
}

/// Whether an answer is the word NOTHING, by which a quiet routine says that there is nothing to say. An agent may still
/// mark it up, or end it with a full stop.
pub(crate) fn says_nothing(answer: &str) -> bool {
    const MARKS: [char; 5] = ['*', '_', '`', '"', '\''];
    let is_mark = |c: char| tilee_rules::text::is_space(c) || MARKS.contains(&c);
    let word = answer.trim_start_matches(is_mark);
    word.is_empty() || word.strip_prefix("NOTHING").is_some_and(|rest| rest.chars().all(|c| is_mark(c) || c == '.' || c == '!'))
}

fn model(end: &End) -> Option<String> {
    let model: String = end.model.as_deref()?.chars().filter(|c| !c.is_ascii_control()).collect();
    Some(first_units(trim(&model), 100).to_owned()).filter(|model| !model.is_empty())
}

/// Says where the run was not started as the person chose: the internet, the thinking level, the model.
fn about_setting(own: &Own<'_>, told: &mut Told<'_>, kept: &Kept, end: &End, has_answer: bool) -> Answer<()> {
    let Run { agent, internet, routine, error, .. } = &kept.run;
    let name = label(agent).unwrap_or(agent);
    if let Some(internet) = internet
        && let Some(given) = internet.given
        && (given > internet.asked || given < internet.asked && (has_answer || routine.is_none()))
    {
        let sentence = other_internet(internet, name);
        // An agent that cannot do what is set cannot do it in the next run either: a chat says so once, not under each answer.
        let is_known = given < internet.asked && routine.is_none() && store::was_said(own, &kept.run.conversation, Notice::Internet, &sentence.text)?;
        if !is_known {
            told.notice(Notice::Internet, sentence);
        }
    }
    let kind = Kind::of(&kept.run).as_str();
    let (model, effort) = (kept.setting.model.as_deref(), kept.setting.effort.as_deref());
    if let Some(effort) = effort.filter(|_| end.effort_ignored) {
        told.notice(Notice::Model, one_of("chat.effort_ignored", kind, [("agent", name.into()), ("effort", effort.into())]));
    }
    if let (Some(model), Some(effort), Some(short)) = (model, effort, end.model_as.as_deref())
        && model.strip_prefix(short).is_some_and(|rest| rest.starts_with('-'))
        && agent.parse::<Agent>().is_ok_and(|agent| agent.model(short).is_ok())
    {
        told.notice(Notice::Model, say!("chat.model_short", agent = name, effort = effort, model = model, short = short));
    }
    if let (Some(model), Some(error)) = (model, error)
        && error.kind == ErrorKind::Crash
        && error.message.to_lowercase().contains(&model.to_lowercase())
    {
        told.notice(Notice::Model, one_of("chat.model_refused", kind, [("agent", name.into()), ("model", model.into())]));
    }
    Ok(())
}

/// Less internet than was chosen is said calmly. More, which no workspace that works would give, is a warning.
fn other_internet(Internet { asked, given, note, note_said }: &Internet, agent: &str) -> Sentence {
    let given = given.unwrap_or(*asked);
    let note = note.as_ref().map(|note| Sentence { text: note.clone(), said: note_said.clone() });
    let asked_for = ("asked", Part::from(asked.as_str()));
    match note {
        Some(note) if given < *asked => {
            // It begins the sentence.
            let text = note.text.trim_end_matches(|c: char| c == '.' || c == ';' || tilee_rules::text::is_space(c));
            let mut rest = text.chars();
            let text = rest.next().map(|first| first.to_uppercase().chain(rest).collect()).unwrap_or_default();
            one_of("chat.internet.less_note", given.as_str(), [("reason", Sentence { text, ..note }.into())])
        }
        None if given < *asked => one_of("chat.internet.less", given.as_str(), [("agent", agent.into()), asked_for]),
        Some(note) => one_of("chat.internet.more_note", given.as_str(), [asked_for, ("note", note.into())]),
        None => one_of("chat.internet.more", given.as_str(), [asked_for]),
    }
}

fn about_files(told: &mut Told<'_>, end: &End) {
    let files = end.reverted.0.iter().map(|Path(path)| path.as_str()).collect::<Vec<_>>().join(", ");
    if files.is_empty() {
        return;
    }
    let sentence = match &end.stray {
        Some(Stray(folder)) => say!("chat.reverted_moved", files = files, folder = folder),
        None => say!("chat.reverted", files = files),
    };
    told.notice(Notice::Reverted, sentence);
}

/// What is said of a run that did not end well. A quiet routine says it only when the person has to sign in, as its other
/// failures stand where the routines are.
fn failure(kept: &Kept) -> Option<(Notice, Sentence)> {
    let RunError { kind, message, message_said } = kept.run.error.as_ref()?;
    let name = label(&kept.run.agent).unwrap_or(&kept.run.agent);
    if *kind == ErrorKind::Auth {
        // Its organisation may have switched the agent off, and then signing in again is of no use.
        let by_policy = message.to_lowercase().contains("access denied by policy");
        return Some(if by_policy { (Notice::Failed, say!("chat.policy", agent = name)) } else { (Notice::Auth, say!("chat.auth", agent = name)) });
    }
    // That it had too much internet was said already.
    if kept.quiet || message_said.as_ref().is_some_and(|said| said.code == "chat.internet_stopped") {
        return None;
    }
    let (about, unsaid) = match kind {
        ErrorKind::Cancelled => (Notice::Cancelled, say!("chat.stopped")),
        ErrorKind::Unavailable => (Notice::Unavailable, say!("chat.not_available")),
        _ => (Notice::Failed, say!("chat.run_failed")),
    };
    Some((about, if message.is_empty() { unsaid } else { Sentence { text: message.clone(), said: message_said.clone() } }))
}

#[cfg(test)]
mod tests {
    use tilee_rules::internet::Level;

    use super::*;

    #[test]
    fn nothing_is_said_by_one_word() {
        for nothing in ["", " \n", "NOTHING", "**NOTHING**", "\"NOTHING.\"", "`NOTHING`!"] {
            assert!(says_nothing(nothing), "{nothing}");
        }
        for something in ["Nothing", "NOTHING new", "NOTHINGS", "The plants need water."] {
            assert!(!says_nothing(something), "{something}");
        }
    }

    #[test]
    fn there_is_a_sentence_for_every_other_level_of_internet() {
        let note = Sentence { text: "this agent has no switch for it; ".into(), said: None };
        for (asked, given) in Level::ALL.into_iter().flat_map(|asked| Level::ALL.map(|given| (asked, given))).filter(|(asked, given)| asked != given) {
            let has = |note: Option<String>| Internet { asked, given: Some(given), note, note_said: None };
            let (bare, with) = (other_internet(&has(None), "Codex"), other_internet(&has(Some(note.text.clone())), "Codex"));
            let is_warning = given > asked;
            assert_eq!([&bare, &with].map(|sentence| sentence.text.contains("more internet than you chose")), [is_warning; 2]);
            assert_eq!(with.text.starts_with("This agent has no switch for it; this run "), !is_warning, "{}", with.text);
        }
    }

    #[test]
    fn there_is_a_sentence_for_every_kind_of_run() {
        for kind in ["builder", "assistant", "routine"] {
            one_of("chat.effort_ignored", kind, []);
            one_of("chat.model_refused", kind, []);
        }
    }

    #[test]
    fn a_folder_of_stray_files_is_named_in_one_way() {
        let read = |folder: &str| Stray::try_from(folder.to_owned()).map(|Stray(folder)| folder);
        for folder in ["stray-run_a-1", ".board/stray-run_a-1", ".board/stray-run_a-1/"] {
            assert_eq!(read(folder).unwrap(), ".board/stray-run_a-1");
        }
        assert!(["", "stray-", ".board/../stray-a", "stray-a/b"].iter().all(|folder| read(folder).is_err()));
    }
}
