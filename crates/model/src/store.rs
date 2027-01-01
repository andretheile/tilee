//! What is kept of the server's models: `models` and the tables around it, in the file of what is between the accounts.

use std::sync::Arc;

use crate::paid::SealedKey;
use rusqlite::{OptionalExtension as _, Row, params};
use tilee_rules::agents::ServedName;
use tilee_storage::{Everyone, Result, Text, Time};

/// By which administrators and the tables name a model. People know it by its name.
pub(crate) type Id = i64;

/// A model of this server.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Kept {
    pub id: Id,
    pub has: Has,
    /// None while a computer has not said yet which one it has.
    pub serves: Option<Serves>,
    /// What an administrator calls it, where they do.
    pub title: Option<String>,
    /// Those accounts alone may use it that it was given to, and otherwise every account.
    pub for_chosen: bool,
}

/// What has it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Has {
    /// The one that `MODEL_URL` names.
    Program,
    Computer {
        name: String,
        since: Time,
    },
    Provider(Paid),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Serves {
    /// By which people choose it. No two are alike.
    pub name: ServedName,
    /// By which it is known where it runs.
    pub asks: ServedName,
    /// None while a computer still gets the model for the first time.
    pub context: Option<u32>,
}

/// What a paid model is asked with, and what it costs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Paid {
    /// Who made it.
    pub maker: String,
    /// The most tokens that it writes at once.
    pub answer: u32,
    /// How hard it thinks where it is to answer at once, by the provider's word for that. None where it is told nothing.
    pub at_once: Option<String>,
    /// What a token costs that it reads, and one that it writes, in billionths of a dollar.
    pub reads: i64,
    pub writes: i64,
    /// What each account can spend on it a month.
    pub dollars: u32,
}

const SELECT: &str = "SELECT m.id, m.name, m.asks, m.context, m.for_chosen, m.has, c.name, c.connected_at, p.maker, p.answer, p.at_once, p.reads, p.writes, p.dollars, m.title
     FROM models m LEFT JOIN model_computers c ON c.model = m.id LEFT JOIN model_paid p ON p.model = m.id";
/// What costs nothing comes first: the first that an account may use is the one that it has until it chooses.
const ORDER: &str = "ORDER BY m.has = 'provider', m.has = 'computer', m.id";
/// Whether the account `?1` may use it.
const MAY: &str = "EXISTS (SELECT 1 FROM users WHERE id = ?1) AND (NOT m.for_chosen OR EXISTS (SELECT 1 FROM model_people WHERE model = m.id AND account = ?1))";

impl Kept {
    fn read(row: &Row<'_>) -> rusqlite::Result<Self> {
        // A name that an older version took is none any more, and the computer says it again.
        let name = |at| Ok::<_, rusqlite::Error>(row.get::<_, Option<String>>(at)?.and_then(|name| ServedName::try_from(name).ok()));
        let context = row.get(3)?;
        let has: String = row.get(5)?;
        Ok(Self {
            id: row.get(0)?,
            serves: name(1)?.zip(name(2)?).map(|(name, asks)| Serves { name, asks, context }),
            title: row.get(14)?,
            for_chosen: row.get(4)?,
            has: match &has[..] {
                "computer" => Has::Computer { name: row.get(6)?, since: row.get::<_, Text>(7)?.0 },
                "provider" => {
                    Has::Provider(Paid { maker: row.get(8)?, answer: row.get(9)?, at_once: row.get(10)?, reads: row.get(11)?, writes: row.get(12)?, dollars: row.get(13)? })
                }
                _ => Has::Program,
            },
        })
    }
}

/// All that there are. The row for a program that nobody set up is none.
pub(crate) fn all(everyone: &Everyone<'_>) -> Result<Vec<Kept>> {
    let mut all = everyone.db().prepare_cached(&format!("{SELECT} WHERE m.has <> 'program' OR m.name IS NOT NULL {ORDER}"))?;
    Ok(all.query_map([], Kept::read)?.collect::<rusqlite::Result<_>>()?)
}

pub(crate) fn one(everyone: &Everyone<'_>, id: Id) -> Result<Option<Kept>> {
    let mut one = everyone.db().prepare_cached(&format!("{SELECT} WHERE m.id = ? AND (m.has <> 'program' OR m.name IS NOT NULL)"))?;
    Ok(one.query_one([id], Kept::read).optional()?)
}

/// Those that this account may use.
pub(crate) fn of(everyone: &Everyone<'_>, account: &str) -> Result<Vec<Kept>> {
    let mut of = everyone.db().prepare_cached(&format!("{SELECT} WHERE m.name IS NOT NULL AND {MAY} {ORDER}"))?;
    Ok(of.query_map([account], Kept::read)?.collect::<rusqlite::Result<_>>()?)
}

/// The accounts that may use it.
pub(crate) fn whose(everyone: &Everyone<'_>, id: Id) -> Result<Vec<Arc<str>>> {
    let mut whose = everyone.db().prepare_cached(
        "SELECT u.id FROM models m JOIN users u WHERE m.id = ? AND (NOT m.for_chosen OR EXISTS (SELECT 1 FROM model_people WHERE model = m.id AND account = u.id)) ORDER BY u.id",
    )?;
    Ok(whose.query_map([id], |row| row.get::<_, String>(0).map(Arc::from))?.collect::<rusqlite::Result<_>>()?)
}

/// Whether anybody could use one.
pub(crate) fn is_any(everyone: &Everyone<'_>) -> Result<bool> {
    Ok(everyone.db().prepare_cached("SELECT 1 FROM models WHERE name IS NOT NULL")?.exists([])?)
}

/// Keeps what the program of `MODEL_URL` has, or that there is none.
pub(crate) fn has_program(everyone: &Everyone<'_>, has: Option<(&ServedName, u32)>) -> Result<()> {
    let mut program = everyone.db().prepare_cached("SELECT id FROM models WHERE has = 'program'")?;
    let id = program.query_one([], |row| row.get(0))?;
    match has {
        Some((asks, context)) => serves(everyone, id, asks, Some(context)).map(drop),
        None => {
            everyone.db().execute("UPDATE models SET name = NULL, asks = NULL, context = NULL, title = NULL WHERE id = ?", [id])?;
            Ok(())
        }
    }
}

/// Keeps which model it is. Where another one has that name already, people know this one by a number behind it.
pub(crate) fn serves(everyone: &Everyone<'_>, id: Id, asks: &ServedName, context: Option<u32>) -> Result<Serves> {
    let mut is_same = everyone.db().prepare_cached("SELECT name FROM models WHERE id = ? AND asks = ?")?;
    let before = is_same.query_one(params![id, &**asks], |row| row.get::<_, String>(0)).optional()?;
    let name = match before.and_then(|name| ServedName::try_from(name).ok()) {
        Some(name) => name,
        None => free_name(everyone, id, asks)?,
    };
    everyone.db().execute("UPDATE models SET name = ?, asks = ?, context = ? WHERE id = ?", params![&*name, &**asks, context, id])?;
    Ok(Serves { name, asks: asks.clone(), context })
}

fn free_name(everyone: &Everyone<'_>, id: Id, wanted: &ServedName) -> Result<ServedName> {
    let mut is_taken = everyone.db().prepare_cached("SELECT 1 FROM models WHERE id <> ?2 AND (name = ?1 OR title = ?1 COLLATE NOCASE)")?;
    let (mut name, mut number) = (wanted.clone(), 1);
    while is_taken.exists(params![&*name, id])? {
        number += 1;
        // A name that has no room for a number stays, and the change is refused: nobody has two such models.
        let Ok(next) = ServedName::try_from(format!("{}-{number}", &**wanted)) else { break };
        name = next;
    }
    Ok(name)
}

/// Whether another one is called that already, by an administrator or by its own name.
pub(crate) fn is_called(everyone: &Everyone<'_>, id: Id, title: &str) -> Result<bool> {
    let mut others = everyone.db().prepare_cached("SELECT 1 FROM models WHERE id <> ?1 AND (title = ?2 COLLATE NOCASE OR name = ?2 COLLATE NOCASE)")?;
    Ok(others.exists(params![id, title])?)
}

/// Keeps what an administrator calls it, or that they do not. The answer says whether that was otherwise.
pub(crate) fn calls(everyone: &Everyone<'_>, id: Id, title: Option<&str>) -> Result<bool> {
    Ok(everyone.db().execute("UPDATE models SET title = ?2 WHERE id = ?1 AND title IS NOT ?2", params![id, title])? > 0)
}

/// Lets those accounts alone use it that it is given to, or every account. The answer says whether that was otherwise.
pub(crate) fn keeps_to_chosen(everyone: &Everyone<'_>, id: Id, on: bool) -> Result<bool> {
    Ok(everyone.db().execute("UPDATE models SET for_chosen = ?2 WHERE id = ?1 AND for_chosen <> ?2", params![id, on])? > 0)
}

/// Gives it to an account, or takes it back. The answer says whether that was otherwise.
pub(crate) fn gives(everyone: &Everyone<'_>, id: Id, account: &str, on: bool) -> Result<bool> {
    let changed = if on {
        everyone.db().execute("INSERT INTO model_people (model, account, given_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING", params![id, account, Text(everyone.now())])?
    } else {
        everyone.db().execute("DELETE FROM model_people WHERE model = ? AND account = ?", params![id, account])?
    };
    Ok(changed > 0)
}

/// The accounts that it was given to, by their names.
pub(crate) fn people(everyone: &Everyone<'_>, id: Id) -> Result<Vec<Person>> {
    let mut people =
        everyone.db().prepare_cached("SELECT u.id, u.handle, u.name FROM model_people p JOIN users u ON u.id = p.account WHERE p.model = ? ORDER BY u.name, u.handle")?;
    Ok(people.query_map([id], |row| Ok(Person { account: row.get(0)?, handle: row.get(1)?, name: row.get(2)? }))?.collect::<rusqlite::Result<_>>()?)
}

pub(crate) struct Person {
    pub account: String,
    pub handle: String,
    pub name: String,
}

/// The server has it no longer.
pub(crate) fn removes(everyone: &Everyone<'_>, id: Id) -> Result<()> {
    everyone.db().execute("DELETE FROM models WHERE id = ? AND has <> 'program'", [id])?;
    everyone.db().execute("DELETE FROM model_key WHERE NOT EXISTS (SELECT 1 FROM model_paid)", [])?;
    Ok(())
}

/// Keeps the hash of a code, with which a computer can come once until then. `by`: the account that made it, or none for
/// whoever runs the server.
pub(crate) fn expects(everyone: &Everyone<'_>, code: &str, by: Option<&str>, until: Time) -> Result<()> {
    everyone.db().execute("DELETE FROM model_codes WHERE ends <= ?", [Text(everyone.now())])?;
    everyone.db().execute("INSERT INTO model_codes (code, made_by, ends) VALUES (?, ?, ?)", params![code, by, Text(until)])?;
    Ok(())
}

/// Who came with a code.
pub(crate) struct Came {
    /// The account that made the code; none where whoever runs the server did.
    pub made_by: Option<String>,
}

/// Uses the code of this hash up. None where it does not hold.
pub(crate) fn takes(everyone: &Everyone<'_>, code: &str) -> Result<Option<Came>> {
    let mut takes = everyone.db().prepare_cached("DELETE FROM model_codes WHERE code = ? AND ends > ? RETURNING made_by")?;
    Ok(takes.query_one(params![code, Text(everyone.now())], |row| Ok(Came { made_by: row.get(0)? })).optional()?)
}

/// Each computer, with the hash of what it shows.
pub(crate) fn computers(everyone: &Everyone<'_>) -> Result<Vec<(Id, String)>> {
    let mut computers = everyone.db().prepare_cached("SELECT model, token FROM model_computers")?;
    Ok(computers.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<rusqlite::Result<_>>()?)
}

pub(crate) fn is_computer(everyone: &Everyone<'_>, id: Id, token: &str) -> Result<bool> {
    Ok(everyone.db().prepare_cached("SELECT 1 FROM model_computers WHERE model = ? AND token = ?")?.exists(params![id, token])?)
}

/// A computer that was the server's under the hash `was` is so from now on with a new one, and keeps its model and its people.
pub(crate) fn comes_again(everyone: &Everyone<'_>, was: &str, token: &str, name: &str) -> Result<Option<Id>> {
    let mut again = everyone.db().prepare_cached("UPDATE model_computers SET token = ?, name = ?, connected_at = ? WHERE token = ? RETURNING model")?;
    Ok(again.query_one(params![token, name, Text(everyone.now()), was], |row| row.get(0)).optional()?)
}

/// A new computer, for those whom its model is given to, or for every account.
pub(crate) fn comes(everyone: &Everyone<'_>, token: &str, name: &str, for_chosen: bool) -> Result<Id> {
    let id = adds(everyone, "computer", for_chosen)?;
    everyone.db().execute("INSERT INTO model_computers (model, token, name, connected_at) VALUES (?, ?, ?, ?)", params![id, token, name, Text(everyone.now())])?;
    Ok(id)
}

/// A new paid one, which nobody uses until it is given to them.
pub(crate) fn adds_paid(everyone: &Everyone<'_>, asks: &ServedName, name: &ServedName, context: u32, paid: &Paid) -> Result<Id> {
    let id = adds(everyone, "provider", true)?;
    let Paid { maker, answer, at_once, reads, writes, dollars } = paid;
    let mut add = everyone.db().prepare_cached("INSERT INTO model_paid (model, maker, answer, at_once, reads, writes, dollars) VALUES (?, ?, ?, ?, ?, ?, ?)")?;
    add.execute(params![id, maker, answer, at_once, reads, writes, dollars])?;
    let name = free_name(everyone, id, name)?;
    everyone.db().execute("UPDATE models SET name = ?, asks = ?, context = ? WHERE id = ?", params![&*name, &**asks, context, id])?;
    Ok(id)
}

fn adds(everyone: &Everyone<'_>, has: &str, for_chosen: bool) -> Result<Id> {
    let mut add = everyone.db().prepare_cached("INSERT INTO models (has, for_chosen, added_at) VALUES (?, ?, ?) RETURNING id")?;
    Ok(add.query_one(params![has, for_chosen, Text(everyone.now())], |row| row.get(0))?)
}

/// Keeps what each account can spend on it a month. The answer says whether that was otherwise.
pub(crate) fn limits(everyone: &Everyone<'_>, id: Id, dollars: u32) -> Result<bool> {
    Ok(everyone.db().execute("UPDATE model_paid SET dollars = ?2 WHERE model = ?1 AND dollars <> ?2", params![id, dollars])? > 0)
}

/// What an account spent on it in the month of now, in billionths of a dollar.
pub(crate) fn spent(everyone: &Everyone<'_>, id: Id, account: &str) -> Result<i64> {
    let mut spent = everyone.db().prepare_cached("SELECT spent FROM model_spent WHERE model = ? AND account = ? AND month = ?")?;
    Ok(spent.query_one(params![id, account, month(everyone.now())], |row| row.get(0)).optional()?.unwrap_or(0))
}

/// The same of all accounts together.
pub(crate) fn spent_by_all(everyone: &Everyone<'_>, id: Id) -> Result<i64> {
    let mut spent = everyone.db().prepare_cached("SELECT COALESCE(SUM(spent), 0) FROM model_spent WHERE model = ? AND month = ?")?;
    Ok(spent.query_one(params![id, month(everyone.now())], |row| row.get(0))?)
}

/// Adds to that, where the model and the account are still there.
pub(crate) fn spends(everyone: &Everyone<'_>, id: Id, account: &str, more: i64) -> Result<()> {
    let mut spend = everyone.db().prepare_cached(
        "INSERT INTO model_spent (model, account, month, spent) SELECT m.model, u.id, ?3, ?4 FROM model_paid m JOIN users u WHERE m.model = ?1 AND u.id = ?2
         ON CONFLICT DO UPDATE SET spent = spent + excluded.spent",
    )?;
    spend.execute(params![id, account, month(everyone.now()), more])?;
    Ok(())
}

/// Such as `2026-12`, by the universal time.
fn month(now: Time) -> String {
    now.to_string()[..7].to_owned()
}

pub(crate) fn key(everyone: &Everyone<'_>) -> Result<Option<SealedKey>> {
    Ok(everyone.db().prepare_cached("SELECT key FROM model_key")?.query_one([], |row| row.get(0).map(SealedKey)).optional()?)
}

pub(crate) fn keeps_key(everyone: &Everyone<'_>, SealedKey(key): &SealedKey) -> Result<()> {
    everyone.db().execute("INSERT INTO model_key (id, key) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET key = excluded.key", [key])?;
    Ok(())
}
