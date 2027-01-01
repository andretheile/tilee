//! Having the model answer. That goes on whether a page is there or not: a phone that is put away finds the answer when it
//! is taken up again.

use std::mem;
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tilee_kit::live::{Event, Topic};
use tilee_kit::secrets::random;
use tilee_kit::{Answer, Everyone, Refusal};
use tilee_model::{Conversation, Offer, On, Piece, Speaker};
use tilee_rules::Language;
use tilee_rules::clock::Zone;
use tilee_rules::text;
use tilee_storage::State as Standing;
use tokio::select;
use tokio::time::{Instant, sleep_until, timeout};

use crate::store::{self, Ended, Line, Role};
use crate::underway::{Place, SoFar, State};
use crate::{TITLE, Talks};

/// So long the words of an answer gather before pages are told of them. A model says up to a hundred a second.
const GATHERS: Duration = Duration::from_millis(60);
/// No model says as much in one answer.
const ANSWER: usize = 1024 * 1024;
/// How long a conversation waits for a title, and how many tokens that has with what the model thinks before.
const NAMES: Duration = Duration::from_secs(60);
const NAME: u32 = 512;
/// What is longer than this is no title.
const NAME_SAYS: usize = 120;

/// What pages hear of a conversation.
#[derive(Serialize)]
struct News<'a> {
    talk: &'a str,
    #[serde(flatten)]
    is: Is<'a>,
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Is<'a> {
    Line(&'a Line),
    /// More of the answer, which had `at` UTF-16 units before.
    Writes {
        at: usize,
        state: State,
        text: &'a str,
        /// How many people come before, while it waits for its turn.
        #[serde(skip_serializing_if = "Option::is_none")]
        before: Option<usize>,
    },
    /// Why there is no answer.
    Failed {
        code: &'a str,
        message: String,
        status: u16,
    },
}

impl Talks {
    pub(crate) fn tells(&self, person: &Arc<str>, talk: &str, is: Is<'_>) {
        self.0.kit.live.tell(&Topic::Talks(Arc::clone(person)), &Event::new("talk", &News { talk, is }));
    }

    /// The list of a person's conversations is not as it was.
    pub(crate) fn tells_list(&self, person: &Arc<str>) {
        self.0.kit.live.tell(&Topic::Talks(Arc::clone(person)), &Event::changed("talks"));
    }

    /// Has the last question of a conversation answered by this model, beside the request that wants it.
    pub(crate) fn answers(&self, place: Place, model: String, thinks: bool) {
        let this = self.clone();
        self.0.kit.work.begin(async move {
            this.tells(&place.person, &place.talk, Is::Writes { at: 0, state: State::Waits, text: "", before: None });
            let said = select! {
                biased;
                () = place.stopped() => Ok(Some(Ended::Stopped)),
                said = this.has_said(&place, &model, thinks) => said,
            };
            if place.is_void() {
                return;
            }
            let SoFar { text, .. } = place.so_far();
            let ended = match said {
                Err(why) if text.is_empty() => return this.fails(place, &why),
                Ok(None) if text.is_empty() => return this.fails(place, &Refusal::conflict("model_broke_off", "the server's AI had no answer")),
                Err(_) => Some(Ended::BrokeOff),
                Ok(ended) => ended,
            };
            let (person, talk) = (Arc::clone(&place.person), Arc::clone(&place.talk));
            if let Err(why) = this.keeps(place, text, ended).await {
                return this.tells_failure(&person, &talk, &why);
            }
            if ended.is_none()
                && let Err(why) = this.names(&person, &talk, &model).await
            {
                this.0.kit.log.seldom("talk.not-named", &[("why", &why.code())]);
            }
        });
    }

    /// Has the model say its answer in `place`. The answer is why it is not a whole one.
    async fn has_said(&self, place: &Place, model: &str, thinks: bool) -> Answer<Option<Ended>> {
        let Place { person, talk, .. } = place;
        let mut spoken = self.0.models.speaks(person, Some(model), &self.conversation(person, talk, model, thinks).await?).await?;
        let gathers = self.0.kit.tuning.wait("talk", GATHERS);
        let (mut told, mut more, mut tells) = (0, String::new(), None);
        loop {
            select! {
                piece = spoken.piece() => match piece? {
                    Some(Piece::Says(text)) => {
                        place.says(&text);
                        more += &text;
                        tells.get_or_insert_with(|| Instant::now() + gathers);
                        if place.so_far().text.len() > ANSWER {
                            return Ok(Some(Ended::TooLong));
                        }
                    }
                    Some(waits @ (Piece::Waits(_) | Piece::Reads)) => {
                        let before = if let Piece::Waits(before) = waits { Some(before) } else { None };
                        place.waits(before);
                        self.tells(person, talk, Is::Writes { at: 0, state: State::Waits, text: "", before });
                    }
                    Some(Piece::Thinks) if place.thinks() => self.tells(person, talk, Is::Writes { at: 0, state: State::Thinks, text: "", before: None }),
                    Some(Piece::Thinks) => {}
                    None => return Ok(spoken.was_too_long().then_some(Ended::TooLong)),
                },
                () = sleep_until(tells.unwrap_or_else(Instant::now)), if tells.is_some() => {
                    let text = mem::take(&mut more);
                    self.tells(person, talk, Is::Writes { at: told, state: State::Writes, text: &text, before: None });
                    told += text.encode_utf16().count();
                    tells = None;
                }
            }
        }
    }

    /// Keeps an answer, as far as it came, unless the conversation is gone. Its place is free once pages know it.
    async fn keeps(&self, place: Place, text: String, ended: Option<Ended>) -> Answer<()> {
        let (this, person) = (self.clone(), Arc::clone(&place.person));
        let of = Arc::clone(&person);
        let line = move |at| Line { id: random::<12>(), role: Role::Answer, text, at, ended };
        let change = self.0.kit.change_if(
            &person,
            move |everyone| is_served(everyone, &of),
            move |own, ()| {
                let line = line(own.now());
                if store::add(own, &place.talk, &line)? {
                    own.after(move || {
                        this.tells(&place.person, &place.talk, Is::Line(&line));
                        this.tells_list(&place.person);
                    });
                }
                Ok(())
            },
        );
        change.await
    }

    fn fails(&self, place: Place, why: &Refusal) {
        let (person, talk) = (Arc::clone(&place.person), Arc::clone(&place.talk));
        // Whoever asks again when they hear of it finds the place free.
        drop(place);
        self.tells_failure(&person, &talk, why);
    }

    fn tells_failure(&self, person: &Arc<str>, talk: &str, why: &Refusal) {
        if why.code() == "internal_error" {
            self.0.kit.log.warn("talk-failed", &[("account", &format_args!("@{person}")), ("error", why)]);
        }
        self.tells(person, talk, Is::Failed { code: why.code(), message: format!("{why:#}"), status: why.status().as_u16() });
    }

    /// Has the model give a conversation a title after its first answer, unless the person gave it one meanwhile. Until then
    /// the first words stand there, and if there is no title in what it says they stay.
    async fn names(&self, person: &Arc<str>, talk: &Arc<str>, model: &str) -> Answer<()> {
        let of = Arc::clone(talk);
        let look = self.0.kit.look(person, move |own| {
            let lines = store::lines(own, &of)?;
            Ok(if let [question, _] = &lines[..] { store::title(own, &of)?.filter(|title| *title == first_words(&question.text)) } else { None })
        });
        let Some(was) = look.await? else { return Ok(()) };
        let of = Arc::clone(person);
        let language = self.0.kit.look_at_all(move |everyone| Ok(everyone.language(&of)?)).await?;
        // It has read all of this just now, and so reads only what is new.
        let mut conversation = self.conversation(person, talk, model, false).await?;
        conversation.lines.push((Speaker::Person, name_it(language).into()));
        conversation.most = Some(NAME);
        let says = async {
            let (mut spoken, mut said) = (self.0.models.speaks(person, Some(model), &conversation).await?, String::new());
            while let Some(piece) = spoken.piece().await? {
                if let Piece::Says(text) = piece {
                    said += &text;
                    if said.len() > NAME_SAYS {
                        return Ok(None);
                    }
                }
            }
            Ok::<_, Refusal>(as_title(&said).filter(|_| !spoken.was_too_long()))
        };
        let Ok(Some(title)) = timeout(NAMES, says).await.unwrap_or(Ok(None)) else { return Ok(()) };
        let (this, talk, of, asks) = (self.clone(), Arc::clone(talk), Arc::clone(person), Arc::clone(person));
        let change = self.0.kit.change_if(
            person,
            move |everyone| is_served(everyone, &asks),
            move |own, ()| {
                if store::rename(own, &talk, &title, Some(&was))? {
                    own.after(move || this.tells_list(&of));
                }
                Ok(())
            },
        );
        change.await
    }

    /// A conversation as the model is asked to go on with it.
    async fn conversation(&self, person: &Arc<str>, talk: &Arc<str>, model: &str, thinks: bool) -> Answer<Conversation> {
        let (of, talk, models, model) = (Arc::clone(person), Arc::clone(talk), self.0.models.clone(), model.to_owned());
        let look = move |everyone: &Everyone<'_>| Ok((models.offered(everyone, &of, Some(&model))?, everyone.language(&of)?, everyone.timezone(&of)?));
        let (offer, language, zone) = self.0.kit.look_at_all(look).await?;
        let lines = self.0.kit.look(person, move |own| store::lines(own, &talk)).await?;
        let day = Zone::named(&zone).unwrap_or_default().day(self.0.kit.clock.now().0).strftime("%A, %-d %B %Y").to_string();
        let lines = lines.into_iter().map(|Line { role, text, .. }| (if role == Role::Person { Speaker::Person } else { Speaker::Model }, text));
        Ok(Conversation { before: before(&who_is(&offer), &day, language), lines: lines.collect(), thinks, most: None })
    }
}

/// What the model has to know. Nothing in it is of the person's board, and it is the same all day, so that the model does not
/// read a conversation anew for it.
fn before(who: &str, day: &str, language: Language) -> String {
    let language = match language {
        Language::En => "English",
        Language::De => "German",
    };
    format!(
        "You talk with a person in a private chat. You are {who}.\n\
         Today is {day}. The person's language is {language}. Answer in the language in which they write to you.\n\
         This conversation is all you have. You cannot look anything up, open links or files, remember other conversations, or do anything outside of this one, and you see \
         nothing of the person's board in Tilee, its tiles and its data. When you are asked for any of that, say briefly that this chat only talks. Never say that you did \
         something that you cannot do. When an answer depends on what may have changed since you learned it, or you are not sure, say so.\n\
         Answer to the point, at the length that the question asks for. Your answer is shown as Markdown with tables and code, without pictures and formulas."
    )
}

/// What it is told of itself, as many a model takes itself for another one. It knows by what name people here call it.
fn who_is(Offer { model, title, on, .. }: &Offer) -> String {
    match (on, title) {
        (On::Provider { maker, .. }, None) => format!("{model}, an AI model of {maker}"),
        (On::Provider { maker, .. }, Some(title)) => format!("{title}, which is what {model}, an AI model of {maker}, is called here"),
        (On::Server | On::Computer { .. }, None) => "an open AI model that runs on a private server".to_owned(),
        (On::Server | On::Computer { .. }, Some(title)) => format!("{title}, an open AI model that runs on a private server"),
    }
}

/// What the model is asked for a title with: in the language of the person, as it often gives one in the language in which it
/// was asked.
fn name_it(language: Language) -> &'static str {
    match language {
        Language::En => "Give this conversation a title of two to five words, in the language in which I wrote before. Answer with the title alone, without quotation marks.",
        Language::De => {
            "Gib diesem Gespräch einen Titel aus zwei bis fünf Wörtern, in der Sprache, in der ich zuvor geschrieben habe. Antworte nur mit dem Titel, ohne Anführungszeichen."
        }
    }
}

/// What a conversation is called at first.
pub(crate) fn first_words(question: &str) -> String {
    text::line(question, 60)
}

/// The title in what the model said, without what it put around it.
fn as_title(said: &str) -> Option<String> {
    let first = said.trim().lines().next()?;
    let title = first.trim_matches(|c: char| c.is_whitespace() || "\"'„“”‚‘’«»*#_`".contains(c)).trim_end_matches(['.', ':']);
    Some(text::line(title, TITLE)).filter(|title| !title.is_empty())
}

fn is_served(everyone: &Everyone<'_>, account: &str) -> Answer<()> {
    if everyone.state(account)? == Standing::Served { Ok(()) } else { Err(Refusal::missing("not_found", "there is no such account")) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_title_is_what_is_left_of_what_the_model_said() {
        for (said, title) in [
            ("Birthday party ideas", Some("Birthday party ideas")),
            ("„Ideen für den Geburtstag“\n\nIch hoffe, das passt!", Some("Ideen für den Geburtstag")),
            ("**Pasta without eggs.**", Some("Pasta without eggs")),
            ("  \n ", None),
            ("\"\"", None),
        ] {
            assert_eq!(as_title(said).as_deref(), title, "{said}");
        }
    }

    #[test]
    fn the_model_hears_of_the_day_and_the_language() {
        let day = Zone::named("Europe/Berlin").unwrap().day(1_798_099_200_000).strftime("%A, %-d %B %Y").to_string();
        let before = before("an AI model", &day, Language::De);
        assert!(before.contains("Today is Thursday, 24 December 2026. The person's language is German."), "{before}");
    }
}
