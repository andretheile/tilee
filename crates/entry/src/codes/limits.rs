//! How many codes may be asked for and typed. An address counts the same whether it has an account or not: otherwise the
//! limit would say which it is.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use tilee_kit::clients::Client;
use tilee_kit::limits::{Failures, Rate};
use tilee_kit::{Answer, Time};

use super::challenge::{Claim, Wants};
use crate::entry::{too_many, too_many_codes};

const HOUR: Duration = Duration::from_secs(60 * 60);
const DAY: Duration = Duration::from_secs(24 * 60 * 60);
/// How many addresses an invitation can be tried with.
const ADDRESSES: usize = 5;

/// The tables of these refuse when they are full, and forget nothing: somebody with many addresses of the internet could
/// otherwise have the count of an e-mail address forgotten, and it would be sent more than the limit.
pub(super) struct Limits {
    asked: Failures<Client>,
    typed: Rate<Client>,
    /// By mailbox, as `anna+1@` and `anna+2@` reach the same person.
    of_hour: Failures<String>,
    of_day: Failures<String>,
    /// By whoever asks for them ([`asker`]).
    of_asker: Failures<Arc<str>>,
    /// The mailboxes that each invitation was tried with.
    tried_with: Mutex<HashMap<Arc<str>, HashSet<String>>>,
}

impl Limits {
    pub fn new() -> Self {
        Self {
            asked: Failures::new(10, HOUR),
            typed: Rate::new(30, Duration::from_secs(15 * 60)),
            of_hour: Failures::new(5, HOUR).room_for(50_000),
            of_day: Failures::new(10, DAY).room_for(50_000),
            of_asker: Failures::new(10, DAY),
            tried_with: Mutex::default(),
        }
    }

    /// Whether a mail may go out for a claim. `from` is who asks for a new code; for the one that they have, it is `None`.
    pub fn check(&self, claim: &Claim, from: Option<Client>, now: Time) -> Answer<()> {
        if let Some(from) = from {
            self.asked.check(&from, Some(from), now).map_err(|wait| too_many(wait, "too many codes were asked for from your address; try again in an hour"))?;
        }
        let mailbox = claim.address.mailbox();
        self.of_hour.check(&mailbox, from, now).and_then(|()| self.of_day.check(&mailbox, from, now)).map_err(|_| too_many_codes("address"))?;
        let Some((asker, what)) = asker(claim) else { return Ok(()) };
        self.of_asker.check(asker, from, now).map_err(|_| too_many_codes(what))?;
        let tried_with = self.tried_with.lock().unwrap_or_else(PoisonError::into_inner);
        let is_one_more = tried_with.get(asker).is_some_and(|tried| tried.len() >= ADDRESSES && !tried.contains(&mailbox));
        if is_one_more { Err(too_many_codes(what)) } else { Ok(()) }
    }

    /// Counts a mail, also one that goes to nobody.
    pub fn count(&self, claim: &Claim, from: Option<Client>, now: Time) {
        if let Some(from) = from {
            self.asked.fail(from, Some(from), now);
        }
        let mailbox = claim.address.mailbox();
        self.of_hour.fail(mailbox.clone(), from, now);
        self.of_day.fail(mailbox.clone(), from, now);
        if let Some((asker, _)) = asker(claim) {
            self.of_asker.fail(Arc::clone(asker), from, now);
        }
        if let Some(invite) = claim.invite() {
            self.tried_with.lock().unwrap_or_else(PoisonError::into_inner).entry(Arc::clone(&invite.id)).or_default().insert(mailbox);
        }
    }

    /// Counts a code that somebody types while there is one.
    pub(crate) fn take_try(&self, from: Client, now: Time) -> Answer<()> {
        self.typed.take(from, now).map_err(|wait| too_many(wait, "too many codes were typed from your address; try again in 15 minutes"))
    }

    /// An account or an invitation is no more.
    pub fn forget(&self, asker: &Arc<str>) {
        self.of_asker.clear(asker);
        self.tried_with.lock().unwrap_or_else(PoisonError::into_inner).remove(asker);
    }
}

/// Who asks, as far as that is known, and what the page calls it: an invitation, or whoever is signed in and asks for their
/// own account. That an address has an account must not show, and so nobody is one who asks for a new password.
fn asker(claim: &Claim) -> Option<(&Arc<str>, &'static str)> {
    match &claim.wants {
        Wants::Account { invite, .. } => invite.as_ref().map(|invite| (&invite.id, "invitation")),
        Wants::NewPassword(_) => None,
        Wants::Address(whose) => Some((&whose.person, "account")),
    }
}
