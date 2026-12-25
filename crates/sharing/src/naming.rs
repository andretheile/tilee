//! Naming a person: every way to do it (somebody for a list, for a tile, for a note) answers alike, with one count of the
//! names that nobody has, so that none tells more than another who has an account here.

use std::time::Duration;

use axum::http::StatusCode;
use tilee_kit::limits::Failures;
use tilee_kit::settings::Origin;
use tilee_kit::{Answer, Everyone, Refusal};
use tilee_rules::addresses::{Person, Server};
use tilee_rules::text::{first_units, trim};

/// The account of nobody: whatever is asked of it is not there.
const NOBODY: &str = "0";

/// How many handles that nobody has one account may name within an hour: enough for typing mistakes, too few to find out
/// who has an account here.
const MISSES: usize = 30;

pub(crate) struct Naming {
    /// `None` where the server has no name that others could know it by, on a computer of one's own.
    here: Option<Server>,
    misses: Failures<String>,
}

/// Somebody as they were named.
pub(crate) struct Named {
    /// Their account, or [`NOBODY`].
    pub id: String,
    pub handle: String,
    server: Option<Server>,
}

/// The account that has this handle, or [`NOBODY`].
fn account(everyone: &Everyone<'_>, handle: &str) -> Answer<String> {
    Ok(everyone.called(handle)?.map_or_else(|| NOBODY.to_owned(), |account| account.id))
}

impl Naming {
    pub fn new(origin: &Origin) -> Self {
        Self { here: Server::at(origin.as_str()).ok(), misses: Failures::new(MISSES, Duration::from_secs(60 * 60)).forgetting() }
    }

    /// Whom somebody means who typed this: a handle, or a full address with this server's name.
    pub fn read(&self, everyone: &Everyone<'_>, typed: &str) -> Answer<Named> {
        let person = self.here.as_ref().and_then(|here| Person::read(typed, here));
        Ok(match person {
            Some(Person { handle, server: None }) => Named { id: account(everyone, &handle)?, handle: handle.to_string(), server: None },
            Some(Person { server, .. }) => Named { id: NOBODY.to_owned(), handle: trim(typed).to_lowercase(), server },
            None => {
                let handle = trim(typed).to_lowercase();
                Named { id: account(everyone, &handle)?, handle, server: None }
            }
        })
    }

    /// Refuses `by` after too many handles that nobody has, for a while: whether somebody has the next one or not, so that
    /// the refusal tells nothing. People whom they know already are still taken.
    pub(crate) fn may_name(&self, everyone: &Everyone<'_>, by: &str, named: &[Named]) -> Answer<()> {
        let Err(wait) = self.misses.check(&by.to_owned(), None, everyone.now()) else { return Ok(()) };
        for Named { id, .. } in named {
            if id != by && !everyone.knows(by, id)? {
                let refusal = Refusal::new(StatusCode::TOO_MANY_REQUESTS, "too_many_handles", "you named many handles that nobody has here; try again later");
                return Err(refusal.retry_after(wait));
            }
        }
        Ok(())
    }

    /// Why somebody who has no account here cannot be taken. It counts, unless they are on another server, which says
    /// nothing of who is here.
    pub fn nobody(&self, everyone: &Everyone<'_>, by: &str, named: &Named) -> Refusal {
        if let (Some(_), Some(here)) = (&named.server, &self.here) {
            let who = first_units(&named.handle, 80);
            return Refusal::missing("other_server", format!("\"{who}\" is on another server; only somebody with an account on {here} can be named"));
        }
        self.misses.fail(by.to_owned(), None, everyone.now());
        Refusal::missing("unknown_user", format!("there is no user \"{}\"", first_units(&named.handle, 40)))
    }
}
