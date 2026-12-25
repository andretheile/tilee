//! What is kept of questions.

use rusqlite::types::{FromSql, FromSqlError, FromSqlResult, ValueRef};
use rusqlite::{OptionalExtension, Params, Row, ToSql, params};
use serde::Serialize;
use serde::de::value::{Error as NoWord, StrDeserializer};
use serde::de::{DeserializeOwned, IntoDeserializer};
use tilee_kit::{Answer, Everyone, Time};
use tilee_rules::item_change::{ItemChange, Place};
use tilee_rules::names::TileName;
use tilee_storage::Text;

use super::{Ending, Entered};

/// A question that was sent.
pub(super) struct Question {
    pub id: String,
    /// The tile that it is about.
    pub owner: String,
    pub tile: TileName,
    pub asker: String,
    pub words: Words,
    pub asked_at: Time,
    pub until: Time,
    /// Its asker gave that time.
    pub timed: bool,
    pub ended: Option<(Time, Ending)>,
    /// How many of those who were asked cannot answer any more.
    pub gone: usize,
    /// What the first yes enters in the tile.
    pub change: Option<Agreed>,
    /// What became of that.
    pub entered: Option<Entered>,
}

/// What a question says.
#[derive(Clone)]
pub(super) struct Words {
    pub text: String,
    /// The first is the yes.
    pub answers: Vec<String>,
    /// So many yes settle it; [`super::EVERYBODY`]: it is settled once everybody has answered.
    pub need: u32,
}

/// A change in the tile, and what stood in its place when the question was sent.
#[derive(Clone)]
pub(super) struct Agreed {
    pub change: ItemChange,
    pub place: Place,
}

/// Somebody to whom a question went.
pub(super) struct Asked {
    pub person: String,
    /// How often they were asked.
    pub times: u32,
    pub at: Time,
    pub answer: Option<usize>,
    pub reminded_at: Option<Time>,
}

/// A question that an assistant wrote for its person to send.
pub(super) struct Written {
    pub id: String,
    pub asker: String,
    pub owner: String,
    pub tile: TileName,
    pub words: Words,
    pub until: Option<Time>,
    pub change: Option<ItemChange>,
    pub run: String,
    /// The title of the routine whose run it was, if it was one.
    pub routine: Option<String>,
    pub at: Time,
    /// The question that it became.
    pub sent: Option<String>,
}

/// A column that has a word of an enum, or another text with a form.
struct Word<T>(T);

impl<T: DeserializeOwned> FromSql for Word<T> {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        let text: StrDeserializer<'_, NoWord> = value.as_str()?.into_deserializer();
        T::deserialize(text).map(Self).map_err(|error| FromSqlError::Other(Box::new(error)))
    }
}

/// A column that counts something.
struct Count(usize);

impl FromSql for Count {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        let count = value.as_i64()?;
        usize::try_from(count).map(Self).map_err(|_| FromSqlError::OutOfRange(count))
    }
}

/// A column that has JSON.
struct Read<T>(T);

impl<T: DeserializeOwned> FromSql for Read<T> {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        serde_json::from_str(value.as_str()?).map(Self).map_err(|error| FromSqlError::Other(Box::new(error)))
    }
}

fn json(what: &impl Serialize) -> Answer<String> {
    Ok(serde_json::to_string(what)?)
}

/// A word of an enum as a column has it.
fn word(word: impl Serialize) -> Answer<Option<String>> {
    Ok(serde_json::to_value(word)?.as_str().map(str::to_owned))
}

impl Words {
    /// From the columns `text`, `answers` and `need`, of which this is the first.
    fn read(row: &Row<'_>, from: usize) -> rusqlite::Result<Self> {
        Ok(Self { text: row.get(from)?, answers: row.get::<_, Read<_>>(from + 1)?.0, need: row.get(from + 2)? })
    }
}

const QUESTION: &str = "SELECT id, owner_id, widget, asker_id, text, answers, need, asked_at, until_at, timed, ended_at, ending, gone, change, place, entered FROM asks";

impl Question {
    fn read(row: &Row<'_>) -> rusqlite::Result<Self> {
        let (ended_at, ending): (Option<Text>, Option<Word<Ending>>) = (row.get(10)?, row.get(11)?);
        let (change, place): (Option<Read<ItemChange>>, Option<Read<Place>>) = (row.get(13)?, row.get(14)?);
        Ok(Self {
            id: row.get(0)?,
            owner: row.get(1)?,
            tile: row.get::<_, Word<_>>(2)?.0,
            asker: row.get(3)?,
            words: Words::read(row, 4)?,
            asked_at: row.get::<_, Text>(7)?.0,
            until: row.get::<_, Text>(8)?.0,
            timed: row.get(9)?,
            ended: ended_at.zip(ending).map(|(at, ending)| (at.0, ending.0)),
            gone: row.get::<_, Count>(12)?.0,
            change: change.map(|change| Agreed { change: change.0, place: place.map(|place| place.0).unwrap_or_default() }),
            entered: row.get::<_, Option<Word<_>>>(15)?.map(|entered| entered.0),
        })
    }

    pub fn insert(&self, everyone: &Everyone<'_>) -> Answer<()> {
        let (change, place) =
            self.change.as_ref().map(|agreed| Ok::<_, serde_json::Error>((serde_json::to_string(&agreed.change)?, serde_json::to_string(&agreed.place)?))).transpose()?.unzip();
        let mut insert = everyone.db().prepare_cached(
            "INSERT INTO asks (id, owner_id, widget, asker_id, text, answers, need, asked_at, until_at, timed, change, place) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )?;
        let Words { text, answers, need } = &self.words;
        insert.execute(params![self.id, self.owner, &*self.tile, self.asker, text, json(answers)?, need, Text(self.asked_at), Text(self.until), self.timed, change, place])?;
        Ok(())
    }

    /// Ends it, once.
    pub fn end(&self, everyone: &Everyone<'_>, ending: Ending) -> Answer<bool> {
        let mut end = everyone.db().prepare_cached("UPDATE asks SET ended_at = ?, ending = ? WHERE id = ? AND ended_at IS NULL")?;
        Ok(end.execute(params![Text(everyone.now()), word(ending)?, self.id])? > 0)
    }

    /// Notes what became of its change, once.
    pub fn enter(&self, everyone: &Everyone<'_>, entered: Entered) -> Answer<bool> {
        let mut enter = everyone.db().prepare_cached("UPDATE asks SET entered = ? WHERE id = ? AND entered IS NULL")?;
        Ok(enter.execute(params![word(entered)?, self.id])? > 0)
    }

    pub(crate) fn is_to_be_entered(&self) -> bool {
        self.change.is_some() && self.entered.is_none() && matches!(self.ended, Some((_, Ending::Settled)))
    }
}

fn rows<T>(everyone: &Everyone<'_>, sql: &str, with: impl Params, read: impl Fn(&Row<'_>) -> rusqlite::Result<T>) -> Answer<Vec<T>> {
    let mut rows = everyone.db().prepare_cached(sql)?;
    Ok(rows.query_map(with, |row| read(row))?.collect::<rusqlite::Result<_>>()?)
}

fn execute(everyone: &Everyone<'_>, sql: &str, with: impl Params) -> Answer<usize> {
    Ok(everyone.db().prepare_cached(sql)?.execute(with)?)
}

pub(super) fn question(everyone: &Everyone<'_>, id: &str) -> Answer<Option<Question>> {
    Ok(everyone.db().prepare_cached(&format!("{QUESTION} WHERE id = ?"))?.query_one([id], Question::read).optional()?)
}

/// All questions about tiles of an account.
pub(super) fn questions_about(everyone: &Everyone<'_>, owner: &str) -> Answer<Vec<Question>> {
    rows(everyone, &format!("{QUESTION} WHERE owner_id = ?"), [owner], Question::read)
}

/// Those that this account asked, or that are about its tiles.
pub(super) fn questions_with(everyone: &Everyone<'_>, account: &str) -> Answer<Vec<Question>> {
    rows(everyone, &format!("{QUESTION} WHERE asker_id = ?1 OR owner_id = ?1"), [account], Question::read)
}

/// Those that others asked this person about others' tiles.
pub(super) fn questions_to(everyone: &Everyone<'_>, person: &str) -> Answer<Vec<Question>> {
    rows(everyone, &format!("{QUESTION} WHERE asker_id <> ?1 AND owner_id <> ?1 AND id IN (SELECT ask_id FROM ask_people WHERE person_id = ?1)"), [person], Question::read)
}

/// The open ones whose time is up.
pub(super) fn questions_due(everyone: &Everyone<'_>) -> Answer<Vec<Question>> {
    rows(everyone, &format!("{QUESTION} WHERE ended_at IS NULL AND until_at <= ?"), [Text(everyone.now())], Question::read)
}

/// The settled ones whose change is not entered.
pub(super) fn to_be_entered(everyone: &Everyone<'_>) -> Answer<Vec<String>> {
    rows(everyone, "SELECT id FROM asks WHERE ending = 'settled' AND change IS NOT NULL AND entered IS NULL", [], |row| row.get(0))
}

pub(super) fn open_about(everyone: &Everyone<'_>, owner: &str, tile: &str) -> Answer<usize> {
    let mut open = everyone.db().prepare_cached("SELECT COUNT(*) FROM asks WHERE owner_id = ? AND widget = ? AND ended_at IS NULL")?;
    Ok(open.query_one([owner, tile], |row| row.get::<_, Count>(0))?.0)
}

pub(super) fn delete_question(everyone: &Everyone<'_>, id: &str) -> Answer<()> {
    execute(everyone, "DELETE FROM asks WHERE id = ?", [id])?;
    Ok(())
}

/// A question that ended goes with its answers after a while, and so does the count of who asked whom.
pub(super) fn sweep(everyone: &Everyone<'_>, ended_before: Time, sent_before: Time) -> Answer<()> {
    execute(everyone, "DELETE FROM asks WHERE ended_at IS NOT NULL AND ended_at <= ?", [Text(ended_before)])?;
    execute(everyone, "DELETE FROM ask_sent WHERE at <= ?", [Text(sent_before)])?;
    Ok(())
}

// --- whom it went to

/// Those to whom a question went, in the order in which its asker is told of them.
pub(super) fn asked(everyone: &Everyone<'_>, question: &str) -> Answer<Vec<Asked>> {
    let sql = "SELECT p.person_id, p.times, p.asked_at, p.answer, p.reminded_at FROM ask_people p JOIN users u ON u.id = p.person_id
               WHERE p.ask_id = ? ORDER BY u.name COLLATE NOCASE, u.handle";
    rows(everyone, sql, [question], |row| {
        let reminded: Option<Text> = row.get(4)?;
        Ok(Asked {
            person: row.get(0)?,
            times: row.get(1)?,
            at: row.get::<_, Text>(2)?.0,
            answer: row.get::<_, Option<Count>>(3)?.map(|answer| answer.0),
            reminded_at: reminded.map(|at| at.0),
        })
    })
}

pub(super) fn ask(everyone: &Everyone<'_>, question: &str, person: &str, remind_at: Option<Time>) -> Answer<()> {
    let sql = "INSERT INTO ask_people (ask_id, person_id, asked_at, remind_at) VALUES (?, ?, ?, ?)";
    execute(everyone, sql, params![question, person, Text(everyone.now()), remind_at.map(Text)])?;
    Ok(())
}

/// Asks somebody who has not answered once more, which takes the place of their reminder.
pub(super) fn ask_again(everyone: &Everyone<'_>, question: &str, person: &str) -> Answer<()> {
    let sql = "UPDATE ask_people SET times = times + 1, asked_at = ?, remind_at = NULL WHERE ask_id = ? AND person_id = ? AND answer IS NULL";
    execute(everyone, sql, params![Text(everyone.now()), question, person])?;
    Ok(())
}

pub(super) fn keep_answer(everyone: &Everyone<'_>, question: &str, person: &str, answer: usize) -> Answer<()> {
    let sql = "UPDATE ask_people SET answer = ?, answered_at = ?, remind_at = NULL WHERE ask_id = ? AND person_id = ?";
    execute(everyone, sql, params![i64::try_from(answer).unwrap_or(i64::MAX), Text(everyone.now()), question, person])?;
    Ok(())
}

/// Who said yes first.
pub(super) fn first_yes(everyone: &Everyone<'_>, question: &str) -> Answer<Option<String>> {
    let mut first = everyone.db().prepare_cached("SELECT person_id FROM ask_people WHERE ask_id = ? AND answer = 0 ORDER BY answered_at, rowid LIMIT 1")?;
    Ok(first.query_one([question], |row| row.get(0)).optional()?)
}

/// Takes people off a question, with what they answered.
pub(super) fn take_off(everyone: &Everyone<'_>, question: &str, people: &[String]) -> Answer<()> {
    for person in people {
        execute(everyone, "DELETE FROM ask_people WHERE ask_id = ? AND person_id = ?", [question, person])?;
    }
    execute(everyone, "UPDATE asks SET gone = gone + ? WHERE id = ?", params![i64::try_from(people.len()).unwrap_or(i64::MAX), question])?;
    Ok(())
}

/// Whoever is to be reminded now: the question, the person, and when it ends.
pub(super) fn reminders_due(everyone: &Everyone<'_>) -> Answer<Vec<(String, String, Time)>> {
    let sql = "SELECT p.ask_id, p.person_id, a.until_at FROM ask_people p JOIN asks a ON a.id = p.ask_id WHERE p.remind_at <= ? AND p.answer IS NULL AND a.ended_at IS NULL";
    rows(everyone, sql, [Text(everyone.now())], |row| Ok((row.get(0)?, row.get(1)?, row.get::<_, Text>(2)?.0)))
}

/// Has them reminded later, or not at all.
pub(super) fn remind_at(everyone: &Everyone<'_>, question: &str, person: &str, at: Option<Time>) -> Answer<()> {
    execute(everyone, "UPDATE ask_people SET remind_at = ? WHERE ask_id = ? AND person_id = ?", params![at.map(Text), question, person])?;
    Ok(())
}

/// Notes that they were reminded, so that they never are again.
pub(super) fn reminded(everyone: &Everyone<'_>, question: &str, person: &str) -> Answer<()> {
    execute(everyone, "UPDATE ask_people SET remind_at = NULL, reminded_at = ? WHERE ask_id = ? AND person_id = ?", params![Text(everyone.now()), question, person])?;
    Ok(())
}

// --- how often somebody asks

/// Notes for the limits that these people were asked, once.
pub(super) fn note_sent(everyone: &Everyone<'_>, send: &str, asker: &str, people: &[String]) -> Answer<()> {
    for person in people {
        execute(everyone, "INSERT INTO ask_sent (send, asker_id, person_id, at) VALUES (?, ?, ?, ?)", params![send, asker, person, Text(everyone.now())])?;
    }
    Ok(())
}

/// How often this asker has sent a question since then; to one person, if one is named.
pub(super) fn sent_since(everyone: &Everyone<'_>, asker: &str, to: Option<&str>, since: Time) -> Answer<usize> {
    let mut sent = everyone.db().prepare_cached("SELECT COUNT(DISTINCT send) FROM ask_sent WHERE asker_id = ?1 AND at > ?2 AND (?3 IS NULL OR person_id = ?3)")?;
    Ok(sent.query_one(params![asker, Text(since), to], |row| row.get::<_, Count>(0))?.0)
}

// --- no more questions

/// What a person wants no more questions from.
pub(super) enum Stop {
    Tile { owner: String, tile: TileName },
    Asker(String),
}

pub(super) fn is_stopped(everyone: &Everyone<'_>, person: &str, asker: &str, owner: &str, tile: &str) -> Answer<bool> {
    let mut stops = everyone.db().prepare_cached(
        "SELECT EXISTS (SELECT 1 FROM ask_person_stops WHERE person_id = ?1 AND asker_id = ?2) OR EXISTS (SELECT 1 FROM ask_tile_stops WHERE person_id = ?1 AND owner_id = ?3 AND widget = ?4)",
    )?;
    Ok(stops.query_one([person, asker, owner, tile], |row| row.get(0))?)
}

pub(super) fn stop(everyone: &Everyone<'_>, id: &str, person: &str, from: &Stop) -> Answer<()> {
    let at = Text(everyone.now());
    match from {
        Stop::Tile { owner, tile } => {
            let sql = "INSERT INTO ask_tile_stops (id, person_id, owner_id, widget, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING";
            execute(everyone, sql, params![id, person, owner, &**tile, at])?
        }
        Stop::Asker(asker) => {
            execute(everyone, "INSERT INTO ask_person_stops (id, person_id, asker_id, at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING", params![id, person, asker, at])?
        }
    };
    Ok(())
}

/// The open questions of that which this person has not answered.
pub(super) fn unanswered(everyone: &Everyone<'_>, person: &str, from: &Stop) -> Answer<Vec<String>> {
    let (owner, tile, asker): (_, Option<&str>, _) = match from {
        Stop::Tile { owner, tile } => (Some(owner), Some(tile), None),
        Stop::Asker(asker) => (None, None, Some(asker)),
    };
    let sql = "SELECT a.id FROM asks a JOIN ask_people p ON p.ask_id = a.id
               WHERE p.person_id = ?1 AND p.answer IS NULL AND a.ended_at IS NULL AND ((a.owner_id = ?2 AND a.widget = ?3) OR a.asker_id = ?4)";
    rows(everyone, sql, params![person, owner, tile, asker], |row| row.get(0))
}

/// All that a person wants no more questions from, the newest first, each with its id and since when.
pub(super) fn stops(everyone: &Everyone<'_>, person: &str) -> Answer<Vec<(String, Stop, Time)>> {
    let sql = "SELECT id, owner_id, widget, NULL, at FROM ask_tile_stops WHERE person_id = ?1
               UNION ALL SELECT id, NULL, NULL, asker_id, at FROM ask_person_stops WHERE person_id = ?1 ORDER BY at DESC, id";
    rows(everyone, sql, [person], |row| {
        let stop = match row.get(3)? {
            Some(asker) => Stop::Asker(asker),
            None => Stop::Tile { owner: row.get(1)?, tile: row.get::<_, Word<_>>(2)?.0 },
        };
        Ok((row.get(0)?, stop, row.get::<_, Text>(4)?.0))
    })
}

pub(super) fn unstop(everyone: &Everyone<'_>, person: &str, id: &str) -> Answer<bool> {
    let tiles = execute(everyone, "DELETE FROM ask_tile_stops WHERE id = ? AND person_id = ?", [id, person])?;
    let people = execute(everyone, "DELETE FROM ask_person_stops WHERE id = ? AND person_id = ?", [id, person])?;
    Ok(tiles + people > 0)
}

/// Forgets what people said of tiles of this owner that are not `there`, so that a later one of the name does not inherit it.
pub(super) fn keep_stops_of(everyone: &Everyone<'_>, owner: &str, there: impl Fn(&str) -> bool) -> Answer<()> {
    let stopped: Vec<String> = rows(everyone, "SELECT DISTINCT widget FROM ask_tile_stops WHERE owner_id = ?", [owner], |row| row.get(0))?;
    for tile in stopped.iter().filter(|tile| !there(tile)) {
        execute(everyone, "DELETE FROM ask_tile_stops WHERE owner_id = ? AND widget = ?", [owner, tile])?;
    }
    Ok(())
}

// --- what assistants prepared

const WRITTEN: &str = "SELECT id, asker_id, owner_id, widget, text, answers, need, until_at, change, run, CASE WHEN routine_id IS NOT NULL THEN COALESCE(routine_title, '') END, made_at, ask_id FROM ask_prepared";

impl Written {
    fn read(row: &Row<'_>) -> rusqlite::Result<Self> {
        let (until, change): (Option<Text>, Option<Read<ItemChange>>) = (row.get(7)?, row.get(8)?);
        Ok(Self {
            id: row.get(0)?,
            asker: row.get(1)?,
            owner: row.get(2)?,
            tile: row.get::<_, Word<_>>(3)?.0,
            words: Words::read(row, 4)?,
            until: until.map(|until| until.0),
            change: change.map(|change| change.0),
            run: row.get(9)?,
            routine: row.get(10)?,
            at: row.get::<_, Text>(11)?.0,
            sent: row.get(12)?,
        })
    }

    pub fn insert(&self, everyone: &Everyone<'_>, routine: Option<&str>, people: &[String]) -> Answer<()> {
        let Words { text, answers, need } = &self.words;
        let change = self.change.as_ref().map(serde_json::to_string).transpose()?;
        let sql = "INSERT INTO ask_prepared (id, asker_id, owner_id, widget, text, answers, need, until_at, change, run, routine_id, routine_title, made_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";
        let values =
            params![self.id, self.asker, self.owner, &*self.tile, text, json(answers)?, need, self.until.map(Text), change, self.run, routine, self.routine, Text(self.at)];
        execute(everyone, sql, values)?;
        for person in people {
            execute(everyone, "INSERT INTO ask_prepared_people (prepared_id, person_id) VALUES (?, ?)", [&self.id, person])?;
        }
        Ok(())
    }

    /// Whom it would go to.
    pub fn people(&self, everyone: &Everyone<'_>) -> Answer<Vec<String>> {
        rows(everyone, "SELECT person_id FROM ask_prepared_people WHERE prepared_id = ?", [&self.id], |row| row.get(0))
    }

    /// Notes that it became this question.
    pub fn became(&self, everyone: &Everyone<'_>, question: &str) -> Answer<()> {
        execute(everyone, "UPDATE ask_prepared SET ask_id = ? WHERE id = ?", [question, &self.id])?;
        execute(everyone, "DELETE FROM ask_prepared_people WHERE prepared_id = ?", [&self.id])?;
        Ok(())
    }
}

pub(super) fn written(everyone: &Everyone<'_>, id: &str) -> Answer<Option<Written>> {
    Ok(everyone.db().prepare_cached(&format!("{WRITTEN} WHERE id = ?"))?.query_one([id], Written::read).optional()?)
}

fn all_written(everyone: &Everyone<'_>, rest: &str, with: &[&dyn ToSql]) -> Answer<Vec<Written>> {
    rows(everyone, &format!("{WRITTEN} {rest}"), with, Written::read)
}

/// Everything that was written for a person, the newest first.
pub(super) fn written_for(everyone: &Everyone<'_>, person: &str, most: u32) -> Answer<Vec<Written>> {
    all_written(everyone, "WHERE asker_id = ? ORDER BY made_at DESC, id LIMIT ?", params![person, most])
}

/// What is not sent of what was written about the tiles of an account.
pub(super) fn unsent_about(everyone: &Everyone<'_>, owner: &str) -> Answer<Vec<Written>> {
    all_written(everyone, "WHERE owner_id = ? AND ask_id IS NULL", params![owner])
}

/// What is not sent and would go to this person.
pub(super) fn unsent_to(everyone: &Everyone<'_>, person: &str) -> Answer<Vec<Written>> {
    all_written(everyone, "WHERE ask_id IS NULL AND id IN (SELECT prepared_id FROM ask_prepared_people WHERE person_id = ?)", params![person])
}

pub(super) fn unsent_before(everyone: &Everyone<'_>, then: Time) -> Answer<Vec<Written>> {
    all_written(everyone, "WHERE ask_id IS NULL AND made_at <= ?", params![Text(then)])
}

/// What of a run's is not sent, in the order in which it was written.
pub(super) fn unsent_of_run(everyone: &Everyone<'_>, person: &str, run: &str) -> Answer<Vec<String>> {
    rows(everyone, "SELECT id FROM ask_prepared WHERE asker_id = ? AND run = ? AND ask_id IS NULL ORDER BY rowid", [person, run], |row| row.get(0))
}

/// How many questions this run wrote, sent or not, and how many wait for their person, without this one.
pub(super) fn written_besides(everyone: &Everyone<'_>, person: &str, run: &str, one: Option<&str>) -> Answer<(usize, usize)> {
    let sql = "SELECT COUNT(CASE WHEN run = ? THEN 1 END), COUNT(CASE WHEN ask_id IS NULL THEN 1 END) FROM ask_prepared WHERE asker_id = ? AND id IS NOT ?";
    Ok(everyone.db().prepare_cached(sql)?.query_one(params![run, person, one], |row| Ok((row.get::<_, Count>(0)?.0, row.get::<_, Count>(1)?.0)))?)
}

/// One that waits already and asks the same about the same tile.
pub(super) fn unsent_like(everyone: &Everyone<'_>, one: &Written) -> Answer<Option<String>> {
    let sql = "SELECT id FROM ask_prepared WHERE asker_id = ? AND owner_id = ? AND widget = ? AND text = ? AND ask_id IS NULL";
    Ok(everyone.db().prepare_cached(sql)?.query_one([&one.asker, &one.owner, &*one.tile, &one.words.text], |row| row.get(0)).optional()?)
}

pub(super) fn delete_written(everyone: &Everyone<'_>, id: &str) -> Answer<bool> {
    Ok(execute(everyone, "DELETE FROM ask_prepared WHERE id = ? AND ask_id IS NULL", [id])? > 0)
}

// --- what concerns somebody

/// Which questions somebody looks for, by the ids and the owners of the tiles they are about.
pub(super) enum Which {
    /// All that concern them: the open ones, then those that ended, the newest first.
    All,
    One(String),
    /// Those that wait for their answer.
    Unanswered,
    /// Their own that ended by themselves since then.
    EndedSince(Time),
}

pub(super) fn find(everyone: &Everyone<'_>, person: &str, which: &Which, most: u32) -> Answer<Vec<(String, String)>> {
    let read = |row: &Row<'_>| Ok((row.get(0)?, row.get(1)?));
    match which {
        Which::All => {
            let sql = "SELECT id, owner_id FROM asks WHERE asker_id = ?1 OR owner_id = ?1 OR id IN (SELECT ask_id FROM ask_people WHERE person_id = ?1)
                       ORDER BY ended_at IS NOT NULL, COALESCE(ended_at, asked_at) DESC, id LIMIT ?2";
            rows(everyone, sql, params![person, most], read)
        }
        Which::One(id) => rows(everyone, "SELECT id, owner_id FROM asks WHERE id = ?", [id], read),
        Which::Unanswered => {
            let sql = "SELECT a.id, a.owner_id FROM asks a JOIN ask_people p ON p.ask_id = a.id
                       WHERE p.person_id = ? AND p.answer IS NULL AND a.ended_at IS NULL AND a.until_at > ?
                       ORDER BY MAX(p.asked_at, COALESCE(p.reminded_at, '')) DESC LIMIT ?";
            rows(everyone, sql, params![person, Text(everyone.now()), most], read)
        }
        Which::EndedSince(then) => {
            let sql = "SELECT id, owner_id FROM asks WHERE asker_id = ? AND ended_at >= ? AND ending <> 'closed' ORDER BY ended_at DESC, rowid DESC LIMIT ?";
            rows(everyone, sql, params![person, Text(*then), most], read)
        }
    }
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;

    use super::*;

    #[test]
    fn a_word_is_kept_as_its_json_has_it() {
        for (entered, kept) in [(Entered::NoRight, "no_right"), (Entered::Made, "made"), (Entered::Unnamed, "unnamed")] {
            assert_eq!(word(entered).unwrap().as_deref(), Some(kept));
            assert_eq!(Word::<Entered>::column_result(ValueRef::Text(kept.as_bytes())).unwrap().0, entered);
        }
        assert!(Word::<Ending>::column_result(ValueRef::Text(b"other")).is_err());
    }

    #[derive(Debug, PartialEq, Deserialize)]
    struct Form {
        n: u32,
    }

    #[test]
    fn a_column_that_has_no_json_is_a_fault() {
        assert_eq!(Read::<Form>::column_result(ValueRef::Text(br#"{"n":1}"#)).unwrap().0, Form { n: 1 });
        assert!(Read::<Form>::column_result(ValueRef::Text(b"{")).is_err());
    }
}
