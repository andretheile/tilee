//! What other areas ask about a run by its id.

use std::collections::{BTreeMap, BTreeSet};

use schemars::JsonSchema;
use serde::Serialize;
use tilee_kit::{Account, Answer, Time};

use crate::Chat;
use crate::conversation::Conversation;
use crate::message::Message;
use crate::routes::SHOWN;
use crate::run::{Kept, Run, Underway};

/// How many characters of a run's id stand in a note.
const MARK: usize = 8;

/// The run that wrote something in the notes of an account.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(rename = "NoteRun")]
pub struct Writer {
    pub conversation: Conversation,
    /// Its answer, while the chat still shows that.
    pub message: Option<String>,
    /// When it was asked for.
    pub at: Time,
    /// The title of the routine that it did.
    pub routine: Option<String>,
}

/// What became of a run, for whoever sent its message.
#[derive(Clone, Debug, PartialEq)]
pub struct Report {
    pub run: Run,
    /// The name of the app that its message came through, and what that named the message.
    pub app: Option<String>,
    pub key: Option<String>,
    pub answer: Option<String>,
    /// What stands in the chat of why there is none.
    pub failure: Option<String>,
    /// What it would hand to the builder.
    pub suggestion: Option<String>,
}

impl Chat {
    /// The runs whose marks stand in notes, by mark: that is the first eight characters of a run's id after `run_`. One
    /// that is gone is left out, and one that could be of two runs.
    pub fn writers(&self, own: &Account<'_>, marks: &BTreeSet<String>) -> Answer<BTreeMap<String, Writer>> {
        let mut found = BTreeMap::new();
        for marked in own.marked(marks, SHOWN)? {
            let Kept { run, taken_at, .. } = marked.run.read()?;
            let mark = run.id.chars().skip("run_".len()).take(MARK).collect::<String>();
            let writer = Writer { conversation: run.conversation, message: marked.answer, at: taken_at, routine: run.routine.map(|routine| routine.title) };
            found.entry(mark).and_modify(|other| *other = None).or_insert(Some(writer));
        }
        Ok(found.into_iter().filter_map(|(mark, writer)| Some((mark, writer?))).collect())
    }

    /// Whether a run that waits or goes answers what its person wrote on the board, in the chat about all of it: not in
    /// one about a tile or with the builder, nor through an app, which gets the answer.
    pub fn is_for_the_board(&self, own: &Account<'_>, run: &str) -> Answer<bool> {
        let answers = |(kept, message): (Kept, Option<Message>)| kept.run.conversation == Conversation::Assistant && message.is_some_and(|message| message.app.is_none());
        Ok(Underway::of(own)?.take(run).is_some_and(answers))
    }

    /// The newest answer of each of these routines, with its run, if that ended well and not before `since`.
    pub fn last_answers(&self, own: &Account<'_>, routines: &[String], since: Time) -> Answer<Vec<(Run, String)>> {
        own.reports(routines, since)?.into_iter().map(|found| Ok((found.run.read::<Kept>()?.run, found.answer.read::<Message>()?.text))).collect()
    }

    /// What became of a run until now; `None` when it is gone, or never was.
    pub fn report(&self, own: &Account<'_>, run: &str) -> Answer<Option<Report>> {
        let Some(report) = own.report(run)? else { return Ok(None) };
        let read = |message: Option<tilee_storage::Json>| message.map(|message| message.read::<Message>()).transpose();
        let (message, answer, failure) = (read(report.message)?, read(report.answer)?, read(report.failure)?);
        let kept: Kept = report.run.read()?;
        let suggestion = answer.as_ref().and_then(|answer| answer.under.suggestion.clone()).or(kept.under.suggestion);
        Ok(Some(Report {
            run: kept.run,
            app: message.and_then(|message| message.app),
            key: report.key,
            answer: answer.map(|answer| answer.text),
            failure: failure.map(|failure| failure.text),
            suggestion: suggestion.map(|suggestion| suggestion.request),
        }))
    }
}
