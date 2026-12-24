//! How many codes may be asked for and typed. An address counts the same whether it has an account or not: otherwise the
//! limit would say which it is.

use std::sync::Arc;
use std::time::Duration;

use tilee_kit::clients::Client;
use tilee_kit::limits::{Failures, Rate};
use tilee_kit::{Answer, Time};
use tilee_rules::mails::Purpose;

use super::challenge::{Claim, Whose, too_many_codes};
use crate::entry::too_many;

const HOUR: Duration = Duration::from_secs(60 * 60);
const DAY: Duration = Duration::from_secs(24 * 60 * 60);

/// The tables of these refuse when they are full, and forget nothing: somebody with many addresses of the internet could
/// otherwise have the count of an e-mail address forgotten, and it would be sent more than the limit.
pub(super) struct Limits {
    asked: Failures<Client>,
    typed: Rate<Client>,
    /// By mailbox, as `anna+1@` and `anna+2@` reach the same person.
    of_hour: Failures<String>,
    of_day: Failures<String>,
    /// For the address of an account.
    of_account: Failures<Arc<str>>,
}

impl Limits {
    pub fn new() -> Self {
        Self {
            asked: Failures::new(10, HOUR),
            typed: Rate::new(30, Duration::from_secs(15 * 60)),
            of_hour: Failures::new(5, HOUR).room_for(50_000),
            of_day: Failures::new(10, DAY).room_for(50_000),
            of_account: Failures::new(10, DAY),
        }
    }

    /// Whether a mail may go out for a claim. `from` is who asks for a new code; for the one that they have, it is `None`.
    pub fn check(&self, claim: &Claim, from: Option<Client>, now: Time) -> Answer<()> {
        if let Some(from) = from {
            self.asked.check(&from, Some(from), now).map_err(|wait| too_many(wait, "too many codes were asked for from your address; try again in an hour"))?;
        }
        let mailbox = claim.address.mailbox();
        self.of_hour.check(&mailbox, from, now).and_then(|()| self.of_day.check(&mailbox, from, now)).map_err(|_| too_many_codes("address"))?;
        match asker(claim) {
            Some(person) => self.of_account.check(person, from, now).map_err(|_| too_many_codes("account")),
            None => Ok(()),
        }
    }

    /// Counts a mail, also one that goes to nobody.
    pub fn count(&self, claim: &Claim, from: Option<Client>, now: Time) {
        if let Some(from) = from {
            self.asked.fail(from, Some(from), now);
        }
        let mailbox = claim.address.mailbox();
        self.of_hour.fail(mailbox.clone(), from, now);
        self.of_day.fail(mailbox, from, now);
        if let Some(person) = asker(claim) {
            self.of_account.fail(Arc::clone(person), from, now);
        }
    }

    /// Counts a code that somebody types while there is one.
    pub fn take_try(&self, from: Client, now: Time) -> Answer<()> {
        self.typed.take(from, now).map_err(|wait| too_many(wait, "too many codes were typed from your address; try again in 15 minutes"))
    }

    pub fn forget(&self, person: &Arc<str>) {
        self.of_account.clear(person);
    }
}

/// Who is signed in and asks for their own account. That an address has one must not show, and so it is never looked at
/// for a new password.
fn asker(claim: &Claim) -> Option<&Arc<str>> {
    claim.whose.as_ref().filter(|_| claim.purpose == Purpose::Address).map(|Whose { person, .. }| person)
}
