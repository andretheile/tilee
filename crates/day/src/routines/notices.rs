//! What stands of the routines in their person's list behind the bell: one waits for their yes, or for more that it may;
//! one did not go well the last time; and what one said that also tells it elsewhere than on the board.

use std::collections::HashMap;
use std::sync::Arc;

use schemars::JsonSchema;
use serde::Serialize;
use tilee_boards::View;
use tilee_channels::{Asker, Channel, Channels, Notice, NoticeTile};
use tilee_chat::{Chat, Mode};
use tilee_kit::{Account, Answer};
use tilee_rules::names::TileName;
use tilee_rules::said::Said;
use tilee_rules::text::code_points;

use super::Routines;
use super::routine::{Routine, Skipped};

/// How much stands there of what a routine said, in characters.
const EXCERPT: usize = 160;

/// What the entries say.
#[derive(Serialize, JsonSchema)]
#[serde(tag = "kind", rename_all_fields = "camelCase")]
enum Facts<'a> {
    #[serde(rename = "routine-proposed")]
    Proposed {
        #[serde(flatten)]
        of: Of<'a>,
        /// The conversation of the run that proposed it, as far as that run is known still.
        by: Option<Mode>,
    },
    /// A run proposes that a routine that the person allowed does something else.
    #[serde(rename = "routine-change")]
    Change {
        #[serde(flatten)]
        of: Of<'a>,
        /// As for one that is proposed.
        by: Option<Mode>,
    },
    #[serde(rename = "routine-wants")]
    Wants {
        #[serde(flatten)]
        of: Of<'a>,
        writes: &'a [TileName],
        on_event: bool,
        tell: &'a [Channel],
    },
    #[serde(rename = "routine-failed")]
    Failed {
        #[serde(flatten)]
        of: Of<'a>,
        skipped: Option<Skipped>,
        message: Option<&'a str>,
        #[serde(skip_serializing_if = "Option::is_none")]
        message_said: Option<&'a Said>,
    },
    #[serde(rename = "routine-told")]
    Told { routine: Named<'a>, run: &'a str, excerpt: Option<String> },
}

// The routine that an entry is about, and its tile. It says nothing in the page's types, where its fields stand alone.
#[derive(Clone, Copy, Serialize, JsonSchema)]
struct Of<'a> {
    routine: Named<'a>,
    tile: Option<NoticeTile<'a>>,
}

#[derive(Clone, Copy, Serialize, JsonSchema)]
#[schemars(rename = "NoticeRoutine")]
struct Named<'a> {
    id: &'a str,
    title: &'a str,
}

/// One of the list.
type Entry = Notice<Facts<'static>>;

/// They are in the list from now on.
pub(crate) fn begin(routines: &Arc<Routines>, channels: &Channels) {
    let weak = Arc::downgrade(routines);
    channels.lists(move |asker| {
        let routines = weak.upgrade();
        async move { if let Some(routines) = routines { routines.notices(asker).await } else { Ok(Vec::new()) } }
    });
}

impl Routines {
    async fn notices(&self, asker: Asker) -> Answer<Vec<Entry>> {
        let board = self.boards.board(&asker.account, View::Draft).await?;
        let chat = self.chat.clone();
        let look = self.kit.look(&asker.account, move |own| {
            let routines = own.all::<Routine>()?;
            let mut notices = Vec::new();
            for routine in &routines {
                let of = Of {
                    routine: Named { id: &routine.id, title: &routine.does.title },
                    tile: routine.does.widget.as_ref().map(|name| {
                        let title = board.tiles.get(name).map(|tile| tile.manifest.title_in(asker.language));
                        NoticeTile { widget: name, title }
                    }),
                };
                if routine.approved {
                    if let Some(change) = &routine.change {
                        notices.push(of.to_change(who_proposed(&chat, own, change.run.as_deref())?).at(change.at));
                    }
                    notices.extend(of.wants(routine));
                    notices.extend(of.failed(routine));
                } else {
                    notices.push(of.proposed(who_proposed(&chat, own, routine.proposed_run.as_deref())?));
                }
            }
            if !asker.only_waiting {
                notices.extend(told(&chat, own, &routines)?);
            }
            Ok(notices)
        });
        look.await
    }
}

impl Of<'_> {
    fn proposed(self, by: Option<Mode>) -> Entry {
        Notice::waiting(format!("routine:{}", self.routine.id), &Facts::Proposed { of: self, by })
    }

    fn to_change(self, by: Option<Mode>) -> Entry {
        Notice::waiting(format!("routine-change:{}", self.routine.id), &Facts::Change { of: self, by })
    }

    fn wants(self, Routine { asks, .. }: &Routine) -> Option<Entry> {
        if asks.is_nothing() {
            return None;
        }
        let facts = Facts::Wants { of: self, writes: &asks.writes, on_event: asks.on_event, tell: &asks.tell };
        Some(Notice::waiting(format!("routine-wants:{}", self.routine.id), &facts))
    }

    fn failed(self, routine: &Routine) -> Option<Entry> {
        let last = routine.failed()?;
        let facts = Facts::Failed { of: self, skipped: last.skipped, message: last.message.as_deref(), message_said: last.message_said.as_ref() };
        Some(Notice::problem(format!("routine-failed:{}:{}", self.routine.id, last.at), &facts).at(last.at))
    }
}

/// Whose run it was that made one or would change it, as far as that is known still.
fn who_proposed(chat: &Chat, own: &Account<'_>, run: Option<&str>) -> Answer<Option<Mode>> {
    let Some(run) = run else { return Ok(None) };
    Ok(chat.report(own, run)?.map(|report| report.run.conversation.mode()))
}

/// The newest answer of each that tells its results.
fn told(chat: &Chat, own: &Account<'_>, routines: &[Routine]) -> Answer<Vec<Entry>> {
    let telling: HashMap<_, _> = routines.iter().filter(|routine| !routine.may.tell.is_empty()).map(|routine| (routine.id.clone(), &routine.does.title)).collect();
    let ids: Vec<_> = telling.keys().cloned().collect();
    let answers = chat.last_answers(own, &ids, Notice::new_since(own.now()))?;
    Ok(answers
        .into_iter()
        .filter_map(|(run, answer)| {
            let id = run.routine?.id;
            let facts = Facts::Told { routine: Named { id: &id, title: telling.get(&id)? }, run: &run.id, excerpt: excerpt(&answer) };
            Some(Notice::news(format!("told:{}", run.id), &facts).at(run.ended_at?))
        })
        .collect())
}

/// The first line that says something.
fn excerpt(text: &str) -> Option<String> {
    let line = text.split('\n').map(tilee_rules::text::trim).find(|line| !line.is_empty())?;
    Some(if code_points(line) > EXCERPT { line.chars().take(EXCERPT - 1).chain(['…']).collect() } else { line.to_owned() })
}
