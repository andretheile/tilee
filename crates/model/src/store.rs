//! What is kept of the computer that has the model: `model_computer` in the file of what is between the accounts.

use rusqlite::{OptionalExtension as _, params};
use tilee_rules::agents::ServedName;
use tilee_storage::{Everyone, Result, Text, Time};

/// The computer that an administrator connected.
#[derive(Clone, Debug)]
pub(crate) struct Has {
    /// The hash of what it shows. None is connected, but the model that the last one had is still offered, when another
    /// one takes its place just now.
    pub token: String,
    pub name: String,
    pub since: Time,
    pub serves: Option<Serves>,
}

/// What it said last that it has.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Serves {
    pub model: ServedName,
    /// None while it still gets the model for the first time.
    pub context: Option<u32>,
}

/// What stands before the hash of a code that was made on the server itself, by nobody who has an account.
const OPERATORS: &str = "operator ";

pub(crate) fn now(everyone: &Everyone<'_>) -> Result<Option<Has>> {
    let mut now = everyone.db().prepare_cached("SELECT token, name, model, context, connected_at FROM model_computer WHERE token IS NOT NULL")?;
    let now = now.query_one([], |row| {
        // A name that an older version took is none any more, and the computer says it again.
        let model = row.get::<_, Option<String>>(2)?.and_then(|model| ServedName::try_from(model).ok());
        let context = row.get(3)?;
        let serves = model.map(|model| Serves { model, context });
        Ok(Has { token: row.get(0)?, name: row.get(1)?, since: row.get::<_, Text>(4)?.0, serves })
    });
    Ok(now.optional()?)
}

/// Keeps the hash of a new code, with which a computer can come until then. The one before it holds no longer. `by`: the
/// account that made it, or none for whoever runs the server.
pub(crate) fn expects(everyone: &Everyone<'_>, code: &str, by: Option<&str>, until: Time) -> Result<()> {
    let code = if by.is_some() { code.to_owned() } else { format!("{OPERATORS}{code}") };
    everyone.db().execute("UPDATE model_computer SET code = ?, made_by = ?, code_ends = ?", params![code, by, Text(until)])?;
    Ok(())
}

/// Who came with a code.
pub(crate) struct Came {
    /// The account that made the code; none where whoever runs the server did.
    pub made_by: Option<String>,
    /// There was no computer before.
    pub is_first: bool,
}

/// A computer comes with the code of this hash, and takes the place of the one before. `None` where the code does not hold,
/// as whoever made it is gone, too.
pub(crate) fn takes(everyone: &Everyone<'_>, code: &str, token: &str, name: &str) -> Result<Option<Came>> {
    let mut found =
        everyone.db().prepare_cached("SELECT made_by, connected_at IS NULL FROM model_computer WHERE (code = ?1 AND made_by IS NOT NULL OR code = ?2 || ?1) AND code_ends > ?3")?;
    let came = found.query_one(params![code, OPERATORS, Text(everyone.now())], |row| Ok(Came { made_by: row.get(0)?, is_first: row.get(1)? })).optional()?;
    if came.is_some() {
        everyone.db().execute(
            "UPDATE model_computer SET code = NULL, code_ends = NULL, made_by = NULL, token = ?, name = ?, connected_at = ?",
            params![token, name, Text(everyone.now())],
        )?;
    }
    Ok(came)
}

pub(crate) fn serves(everyone: &Everyone<'_>, serves: &Serves) -> Result<()> {
    everyone.db().execute("UPDATE model_computer SET model = ?, context = ?", params![&*serves.model, serves.context])?;
    Ok(())
}

/// It is the server's no longer, and no code for another one holds. That there was one is remembered.
pub(crate) fn leaves(everyone: &Everyone<'_>) -> Result<()> {
    everyone.db().execute("UPDATE model_computer SET code = NULL, code_ends = NULL, made_by = NULL, token = NULL, name = NULL, model = NULL, context = NULL", [])?;
    Ok(())
}
