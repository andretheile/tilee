//! What a person and their assistant say to each other away from the board: what the person writes from their phone, and what
//! becomes of that; and what an assistant tells them by itself, with `bin/board tell`.

use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Json;
use axum::routing::post;
use serde::Deserialize;
use serde_json::{Value, json};
use tilee_channels::{Channel, FILES_MOST, FileRef, Message as Text, Remark, Said, SentFile, TileChat, To, Went};
use tilee_kit::{Account, Answer, Caller, Own, Refusal, Routes, Sent, Who};
use tilee_rules::said::Sentence;
use tilee_rules::text::{code_points, trim};
use tilee_storage::Json as Stored;
use tilee_workspaces::Why;

use crate::coming::{Brought, Coming, Post, Through, Took};
use crate::commands::Command;
use crate::conversation::Conversation;
use crate::message::{Message, Notice};
use crate::routes::{gone, is_its_own};
use crate::run::{Kept, RoutineRef, Run, Underway};
use crate::{Chat, Standing};

/// How many times a run may tell its person something.
const TELLS: u32 = 5;
/// How long that may be, as a person counts. What is too long for a channel is cut there.
const TEXT: usize = 8000;

pub(crate) fn routes(chat: &Chat) -> Routes {
    Routes::new().at("/api/workspace/runs/{run}/tell", Who::WORKSPACE, post(tell).with_state(chat.clone()))
}

impl Chat {
    /// Takes what people say elsewhere, and shows on their boards what did not reach them there.
    pub(crate) fn listens(&self) {
        let chat = self.clone();
        self.channels.hears(move |said| {
            let chat = chat.clone();
            async move { chat.hears(said).await }
        });
        let chat = self.clone();
        self.kit.on(move |remark: &Remark| chat.remarks(remark.clone()));
    }

    /// What the person is answered at once: what a command did. The answer of a run is told when it is there.
    async fn hears(&self, Said { account, key, channel, tile, text, file }: Said) -> Answer<Option<String>> {
        let through = Through::Channel(channel);
        let Some(file) = file else {
            return Ok(match self.takes(&account, Coming { waits: None, text, key, tile, through }).await? {
                Took::Run(_) => None,
                Took::Answer(answer) => Some(answer),
            });
        };
        let named = key.clone();
        if self.kit.look(&account, move |own| Ok(own.taken(&named)?.is_some())).await? {
            return Ok(None);
        }
        // What cannot be taken anyway is not fetched.
        if Command::of(&text).is_some() {
            return Err(Command::takes_no_files());
        }
        if !self.workspaces.wake(&account, Why::Chat).await {
            return Err(Refusal::workspace_offline());
        }
        if self.files.refusal(&account).await?.is_some() {
            return Err(Refusal::conflict("no_files", "files cannot be attached for this workspace now"));
        }
        self.takes_file(
            &account,
            file,
            Post {
                conversation: tile.map_or(Conversation::Assistant, Conversation::Tile),
                text,
                files: Brought::default(),
                key: Some(key),
                sent_by: None,
                through: Some(through),
                voice: None,
            },
        )
        .await?;
        Ok(None)
    }

    async fn takes_file(&self, account: &Arc<str>, file: SentFile, post: Post) -> Answer<()> {
        let file = file.fetch().await?;
        let arrived = self.files.take(account, &file.bytes).await?;
        let chat = self.clone();
        let change = self.kit.change(account, move |own| {
            // Without its message, it goes again.
            let kept = arrived.keep(own, file.name, file.kind.to_owned())?;
            chat.receives(own, Post { files: Brought { files: vec![(kept.id, None)], refused: None }, ..post }, true)
        });
        change.await.map(drop)
    }

    /// Tells the person of a run that ended, where they hear of it: on the channel that the message came by, which hears too
    /// why there is no answer, or on those that they let the routine tell them on. Gives these. Nothing of a chat that was
    /// removed goes anywhere.
    pub(crate) fn tells_end(&self, own: &Own<'_>, run: &Run, answer: Option<&str>, failure: Option<&str>) -> Answer<Vec<Channel>> {
        let there = match &run.conversation {
            Conversation::Tile(tile) => match own.get::<TileChat>(tile)? {
                None => return Ok(Vec::new()),
                there => there,
            },
            _ => None,
        };
        let (channels, text) = match &run.routine {
            Some(RoutineRef { id, title }) => {
                let Standing { tile, tells, .. } = self.standing(own, id)?.unwrap_or_default();
                let text = answer.map(|answer| Text::new(answer).about(&title[..]));
                (tells, tile.into_iter().fold(text, |text, tile| text.map(|text| text.of_tile(&*tile))))
            }
            None => {
                let message = own.report(&run.id)?.and_then(|report| report.message).map(|message| message.read::<Message>()).transpose()?;
                let text = answer.map(|answer| Text::new(answer).with_named_files()).or_else(|| failure.map(Text::new));
                (message.and_then(|message| message.channel).into_iter().collect(), text)
            }
        };
        if let Some(text) = text.filter(|_| !channels.is_empty()) {
            let text = there.iter().fold(text.by_run(&run.id[..]), Text::said_in);
            let (chat, account, to) = (self.clone(), own.id().to_owned(), channels.clone());
            own.after(move || {
                let ways = chat.channels.clone();
                // What does not go, the board says.
                let told = chat.kit.change_all(move |everyone| ways.tell(everyone, &account, To::These(&to), &text));
                chat.kit.work.begin(chat.clone().logs("end-not-told", told));
            });
        }
        Ok(channels)
    }

    /// Shows in the chat that it concerns, or in the one with the board's assistant, that something did not reach the person.
    fn remarks(&self, Remark { account, channel, sentence, run, tile_chat }: Remark) {
        let chat = self.clone();
        let shows = self.kit.change(&account, move |own| {
            let conversation = place(own, tile_chat.as_deref())?;
            let run = run.map(|run| run.to_string());
            chat.say(own, None, &[Message::notice(conversation, Notice::Channel, sentence, own.now()).on(channel, run)])
        });
        self.kit.work.begin(self.clone().logs("remark-not-shown", shows));
    }

    /// Has a run tell its person something wherever they let it, and shows there on the board what went.
    async fn tells_person(&self, caller: &Caller, run: String, text: Text) -> Answer<Vec<Went>> {
        // It counts before it goes, so that several at once are not more than there may be.
        let of = run.clone();
        let there = self.kit.change_as(caller, move |own| {
            let Some((mut kept, _)) = Underway::of(own)?.take_going(&of) else { return Err(gone(own, &of)?) };
            if kept.told >= TELLS {
                return Err(Refusal::new(StatusCode::TOO_MANY_REQUESTS, "tell_limit", format!("a run may tell at most {TELLS} times; nothing more was sent")));
            }
            kept.told += 1;
            own.keep_run(Some(&Stored::of(&kept)?), &[])?;
            Ok(match &kept.run.conversation {
                Conversation::Tile(tile) => own.get::<TileChat>(tile)?,
                _ => None,
            })
        });
        let text = match there.await? {
            Some(there) => text.said_in(&there),
            None => text,
        }
        .by_run(&run[..]);
        let (chat, account, of) = (self.clone(), Arc::clone(&caller.account), run.clone());
        let tells = self.kit.change_all(move |everyone| {
            let went = chat.channels.tell(everyone, &account, To::WhereverAssistantMay, &text)?;
            let shown = went.clone();
            // Also when whoever asked for it is gone by then.
            everyone.after(move || chat.shows_told(&account, of, shown));
            Ok(went)
        });
        let went = tells.await;
        if went.is_err() {
            self.shows_told(&caller.account, run, Vec::new());
        }
        went
    }

    /// Shows what a run told its person. One that reached them nowhere does not count.
    fn shows_told(&self, account: &Arc<str>, run: String, went: Vec<Went>) {
        let chat = self.clone();
        let shows = self.kit.change(account, move |own| {
            let Some(mut kept) = own.run(&run)?.map(|run| run.read::<Kept>()).transpose()? else { return Ok(()) };
            let tile = if let Conversation::Tile(tile) = &kept.run.conversation { Some(&**tile) } else { None };
            let conversation = place(own, tile)?;
            let shown = |Went { channel, text, .. }: Went| Message::notice(conversation.clone(), Notice::Told, Sentence::plain(text), own.now()).on(channel, Some(run.clone()));
            let shown: Vec<_> = went.into_iter().filter(|went| went.sent).map(shown).collect();
            if shown.is_empty() {
                kept.told = kept.told.saturating_sub(1);
            }
            chat.say(own, Some(&kept), &shown)
        });
        self.kit.work.begin(self.clone().logs("told-not-shown", shows));
    }

    async fn logs<T>(self, what: &'static str, done: impl Future<Output = Answer<T>>) {
        if let Err(refusal) = done.await {
            self.kit.log.warn(what, &[("error", &refusal)]);
        }
    }
}

/// The chat about a tile while there is one, or the one with the board's assistant.
fn place(own: &Account<'_>, tile: Option<&str>) -> Answer<Conversation> {
    let there = tile.map(|tile| own.get::<TileChat>(tile)).transpose()?.flatten();
    Ok(there.map_or(Conversation::Assistant, |there| Conversation::Tile(there.tile)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Tells {
    text: String,
    /// Files that were given in a chat, which go along.
    #[serde(default)]
    files: Vec<FileRef>,
}

/// An assistant tells its person something while it works.
async fn tell(State(chat): State<Chat>, caller: Caller, Path(run): Path<String>, sent: Sent) -> Answer<Json<Value>> {
    is_its_own(&caller, &run, "bin/board tell is for an assistant's run, with its run token")?;
    let Tells { text, files } = sent.json(64 * 1024).await?;
    let text = trim(&text);
    let invalid = |why: String| Err(Refusal::invalid("invalid_body", why));
    if text.is_empty() {
        return invalid("text: text must not be empty".into());
    }
    if code_points(text) > TEXT {
        return invalid(format!("text: text may have at most {TEXT} characters"));
    }
    if files.len() > FILES_MOST {
        return invalid(format!("files: at most {FILES_MOST} files per tell"));
    }
    let told = chat.tells_person(&caller, run, Text::new(text).with_files(files)).await?;
    Ok(Json(json!({ "told": told })))
}
