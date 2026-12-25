//! What stands of the routines in their person's list behind the bell: one waits for their yes, or for more that it may;
//! one did not go well the last time; and what one said that also tells it elsewhere than on the board.

use std::collections::HashMap;
use std::sync::Arc;

use serde_json::{Value, json};
use tilee_boards::View;
use tilee_channels::{Asker, Channels, Notice};
use tilee_chat::{Chat, Conversation};
use tilee_kit::{Account, Answer};
use tilee_rules::text::code_points;

use super::Routines;
use super::routine::Routine;

/// How much stands there of what a routine said, in characters.
const EXCERPT: usize = 160;

/// They are in the list from now on.
pub(crate) fn begin(routines: &Arc<Routines>, channels: &Channels) {
    let weak = Arc::downgrade(routines);
    channels.lists(move |asker| {
        let routines = weak.upgrade();
        async move { if let Some(routines) = routines { routines.notices(asker).await } else { Ok(Vec::new()) } }
    });
}

impl Routines {
    async fn notices(&self, asker: Asker) -> Answer<Vec<Notice>> {
        let board = self.boards.board(&asker.account, View::Draft).await?;
        let chat = self.chat.clone();
        let look = self.kit.look(&asker.account, move |own| {
            let routines = own.all::<Routine>()?;
            let mut notices = Vec::new();
            for routine in &routines {
                let of = Of {
                    routine: json!({ "id": routine.id, "title": routine.does.title }),
                    tile: routine.does.widget.as_ref().map(|name| {
                        let title = board.tiles.get(name).map(|tile| tile.manifest.title_in(asker.language));
                        json!({ "widget": name, "title": title })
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

/// The routine that a notice is about, and its tile, as the page names them.
struct Of {
    routine: Value,
    tile: Option<Value>,
}

impl Of {
    fn proposed(&self, by: Option<&'static str>) -> Notice {
        Notice::waiting(format!("routine:{}", self.id()), &json!({ "kind": "routine-proposed", "routine": self.routine, "tile": self.tile, "by": by }))
    }

    fn to_change(&self, by: Option<&'static str>) -> Notice {
        Notice::waiting(format!("routine-change:{}", self.id()), &json!({ "kind": "routine-change", "routine": self.routine, "tile": self.tile, "by": by }))
    }

    fn wants(&self, Routine { asks, .. }: &Routine) -> Option<Notice> {
        if asks.is_nothing() {
            return None;
        }
        let facts = json!({ "kind": "routine-wants", "routine": self.routine, "tile": self.tile, "writes": asks.writes, "onEvent": asks.on_event, "tell": asks.tell });
        Some(Notice::waiting(format!("routine-wants:{}", self.id()), &facts))
    }

    fn failed(&self, routine: &Routine) -> Option<Notice> {
        let last = routine.failed()?;
        let mut facts = json!({ "kind": "routine-failed", "routine": self.routine, "tile": self.tile, "skipped": last.skipped, "message": last.message });
        if let Some(said) = &last.message_said {
            facts["messageSaid"] = json!(said);
        }
        Some(Notice::problem(format!("routine-failed:{}:{}", self.id(), last.at), &facts).at(last.at))
    }

    fn id(&self) -> &str {
        self.routine["id"].as_str().unwrap_or_default()
    }
}

/// Whose run it was that made one or would change it, as far as that is known still.
fn who_proposed(chat: &Chat, own: &Account<'_>, run: Option<&str>) -> Answer<Option<&'static str>> {
    let Some(run) = run else { return Ok(None) };
    Ok(chat.report(own, run)?.map(|report| if report.run.conversation == Conversation::Builder { "builder" } else { "assistant" }))
}

/// The newest answer of each that tells its results.
fn told(chat: &Chat, own: &Account<'_>, routines: &[Routine]) -> Answer<Vec<Notice>> {
    let telling: HashMap<_, _> = routines.iter().filter(|routine| !routine.may.tell.is_empty()).map(|routine| (routine.id.clone(), &routine.does.title)).collect();
    let ids: Vec<_> = telling.keys().cloned().collect();
    let answers = chat.last_answers(own, &ids, Notice::new_since(own.now()))?;
    Ok(answers
        .into_iter()
        .filter_map(|(run, answer)| {
            let id = run.routine?.id;
            let facts = json!({ "kind": "routine-told", "routine": { "id": id, "title": telling.get(&id)? }, "run": run.id, "excerpt": excerpt(&answer) });
            Some(Notice::news(format!("told:{}", run.id), &facts).at(run.ended_at?))
        })
        .collect())
}

/// The first line that says something.
fn excerpt(text: &str) -> Option<String> {
    let line = text.split('\n').map(tilee_rules::text::trim).find(|line| !line.is_empty())?;
    Some(if code_points(line) > EXCERPT { line.chars().take(EXCERPT - 1).chain(['…']).collect() } else { line.to_owned() })
}
