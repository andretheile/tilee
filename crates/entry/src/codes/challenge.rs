//! One claim to an address: its code, how often that was sent and typed, and how long all of it holds.

use std::sync::Arc;
use std::time::Duration;

use aws_lc_rs::rand;
use axum::http::StatusCode;
use schemars::JsonSchema;
use serde::Serialize;
use tilee_kit::limits::Wait;
use tilee_kit::secrets::is_same;
use tilee_kit::{Answer, Refusal, Time};
use tilee_rules::Language;
use tilee_rules::email::EmailAddress;
use tilee_rules::mails::{Mail, Purpose};

use crate::entry::too_many_codes;
use crate::joining::Invite;

const MINUTE: Duration = Duration::from_secs(60);
/// How long a code can be typed, and how often wrong.
const CODE_LIFE: Duration = MINUTE.saturating_mul(10);
const TRIES: u32 = 5;
/// How often it is sent, and how long after the last time.
const SENDS: u32 = 3;
const BETWEEN: Duration = Duration::from_secs(30);
/// How long the page finds what it asked for, so that it can say what became of it.
pub(super) const LIFE: Duration = MINUTE.saturating_mul(60);
/// How long a new password can be set after the right code.
const PROOF_LIFE: Duration = MINUTE.saturating_mul(10);

/// Somebody says that an address is theirs.
#[derive(Clone, Debug)]
pub(crate) struct Claim {
    pub wants: Wants,
    pub address: EmailAddress,
    /// The one of the page, in which the mail is written.
    pub language: Language,
}

/// What for.
#[derive(Clone, Debug)]
pub(crate) enum Wants {
    /// An account that has it, with an invitation or without one. The address may have an account already, and so it is
    /// said here what it gets.
    Account { invite: Option<Invite>, gets: Gets },
    /// A new password for the account that has it, if there is one.
    NewPassword(Option<Whose>),
    /// To give it to the account that they are signed in to.
    Address(Whose),
}

/// What an address is sent. Whoever asks for a code never learns which of these it was, and without a code everything that
/// they type is wrong.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Gets {
    Code,
    /// That it has an account already.
    Word,
    Nothing,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Whose {
    pub person: Arc<str>,
    pub handle: String,
}

pub(super) struct Challenge {
    pub claim: Claim,
    /// The mail has it, and nothing else ever does.
    code: Option<String>,
    began: Time,
    sends: u32,
    last_sent: Time,
    wrong: u32,
    /// Until when it counts as proven, once it is.
    proven: Option<Time>,
}

/// What somebody claims, as the page gets it.
#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "CodeCurrent")]
pub(crate) struct Shown {
    pub purpose: Purpose,
    pub address: String,
    pub state: State,
    pub expires_at: Time,
    /// Null when it is not sent again.
    pub resend_at: Option<Time>,
    pub sends_left: u32,
    /// Whose account it is, which only the right code tells.
    pub handle: Option<String>,
}

/// How far a claim is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "CodeState")]
pub(crate) enum State {
    Sent,
    /// The right code was typed.
    Verified,
}

impl Claim {
    pub fn purpose(&self) -> Purpose {
        match self.wants {
            Wants::Account { .. } => Purpose::SignUp,
            Wants::NewPassword(_) => Purpose::NewPassword,
            Wants::Address(_) => Purpose::Address,
        }
    }

    /// Whose account it is about, if it is about one that is there.
    pub fn whose(&self) -> Option<&Whose> {
        match &self.wants {
            Wants::Account { .. } => None,
            Wants::NewPassword(whose) => whose.as_ref(),
            Wants::Address(whose) => Some(whose),
        }
    }

    pub fn invite(&self) -> Option<&Invite> {
        if let Wants::Account { invite, .. } = &self.wants { invite.as_ref() } else { None }
    }

    /// The handle of the account, or the only one that the invitation is for: what the right code tells.
    pub fn handle(&self) -> Option<&str> {
        self.whose().map(|whose| &*whose.handle).or_else(|| self.invite()?.handle.as_deref())
    }

    fn gets(&self) -> Gets {
        match &self.wants {
            Wants::Account { gets, .. } => *gets,
            Wants::NewPassword(None) => Gets::Nothing,
            Wants::NewPassword(Some(_)) | Wants::Address(_) => Gets::Code,
        }
    }

    /// How often it may be sent. Whoever wants an account without an invitation asks anew, which counts for them.
    fn sends(&self) -> u32 {
        if matches!(self.wants, Wants::Account { invite: None, .. }) { 1 } else { SENDS }
    }
}

impl Challenge {
    /// A new one, whose code is being sent for the first time.
    pub fn new(claim: Claim, now: Time) -> Self {
        let code = (claim.gets() == Gets::Code).then(new_code);
        Self { claim, code, began: now, sends: 1, last_sent: now, wrong: 0, proven: None }
    }

    /// What the address is sent, each time the same.
    pub fn mail(&self) -> Option<Mail<'_>> {
        match self.claim.gets() {
            Gets::Code => self.code.as_deref().map(|code| Mail::Code { purpose: self.claim.purpose(), code }),
            Gets::Word => Some(Mail::AddressTaken { by_invitation: self.claim.invite().is_some() }),
            Gets::Nothing => None,
        }
    }

    /// Until when there is anything to say of it.
    pub fn ends(&self) -> Time {
        self.proven.unwrap_or(self.began + LIFE)
    }

    pub(crate) fn is_proven(&self) -> bool {
        self.proven.is_some()
    }

    /// Refuses to send it once more.
    pub(crate) fn may_be_sent(&self, now: Time) -> Answer<()> {
        if self.is_proven() {
            return Err(Refusal::conflict("already_verified", "this address is confirmed already"));
        }
        if self.expired(now).is_some() {
            return Err(gone("the code no longer works; ask for a new one"));
        }
        if self.sends >= self.claim.sends() {
            return Err(too_many_codes("sends"));
        }
        let wait = (self.last_sent + BETWEEN).0 - now.0;
        if wait > 0 {
            let refusal = Refusal::new(StatusCode::TOO_MANY_REQUESTS, "too_soon", "wait a moment before the code is sent again");
            return Err(refusal.retry_after(Wait(Duration::from_millis(wait.unsigned_abs()))));
        }
        Ok(())
    }

    pub fn was_sent(&mut self, now: Time) {
        self.sends += 1;
        self.last_sent = now;
    }

    /// Refuses a code whatever it is.
    pub(crate) fn may_be_typed(&self, now: Time) -> Answer<()> {
        if self.is_proven() {
            return Err(Refusal::conflict("already_verified", "this code was used already"));
        }
        match self.expired(now) {
            Some(by @ "tries") => Err(gone("the code was typed wrong too often; ask for a new one").beside("reason", by)),
            Some(by) => Err(gone("the code has expired; ask for a new one").beside("reason", by)),
            None => Ok(()),
        }
    }

    /// Whether what somebody typed is the code; if not, how many tries are left. It takes as long where there is none.
    pub fn is_typed(&mut self, typed: &str, now: Time) -> Result<(), u32> {
        let typed: String = typed.chars().filter(|c| !c.is_whitespace() && *c != '-').collect();
        let is_right = is_same(&typed, self.code.as_deref().unwrap_or("no code")) && self.code.is_some();
        if !is_right {
            self.wrong += 1;
            return Err(TRIES.saturating_sub(self.wrong));
        }
        self.proven = Some(now + if self.claim.purpose() == Purpose::NewPassword { PROOF_LIFE } else { LIFE });
        Ok(())
    }

    pub fn shown(&self) -> Shown {
        let sends_left = self.claim.sends().saturating_sub(self.sends);
        let handle = self.claim.handle().filter(|_| self.is_proven()).map(str::to_owned);
        Shown {
            purpose: self.claim.purpose(),
            address: self.claim.address.to_string(),
            state: if self.is_proven() { State::Verified } else { State::Sent },
            expires_at: self.began + CODE_LIFE,
            resend_at: (sends_left > 0 && !self.is_proven() && self.wrong < TRIES).then(|| self.last_sent + BETWEEN),
            sends_left,
            handle,
        }
    }

    /// Why the code is of no use any more, as the page and the log have it.
    fn expired(&self, now: Time) -> Option<&'static str> {
        if self.wrong >= TRIES {
            return Some("tries");
        }
        (now >= self.began + CODE_LIFE).then_some("time")
    }
}

fn gone(message: &'static str) -> Refusal {
    Refusal::new(StatusCode::GONE, "code_expired", message)
}

/// Eight digits.
fn new_code() -> String {
    let mut bytes = [0; 8];
    // The system's own source, whose failure leaves nothing that could be done safely.
    rand::fill(&mut bytes).expect("the system gives random bytes");
    format!("{:08}", u64::from_be_bytes(bytes) % 100_000_000)
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: Time = Time(1_798_099_200_000);

    fn challenge(purpose: Purpose, is_known: bool) -> Challenge {
        let whose = is_known.then(|| Whose { person: "1".into(), handle: "anna".into() });
        let wants = match purpose {
            Purpose::NewPassword => Wants::NewPassword(whose),
            Purpose::Address => Wants::Address(whose.unwrap()),
            Purpose::SignUp => Wants::Account { invite: None, gets: if is_known { Gets::Word } else { Gets::Code } },
        };
        Challenge::new(Claim { wants, address: EmailAddress::read("anna@example.org").unwrap(), language: Language::En }, NOW)
    }

    fn code_of(challenge: &Challenge) -> String {
        match challenge.mail() {
            Some(Mail::Code { code, .. }) => code.to_owned(),
            _ => "12345678".to_owned(),
        }
    }

    #[test]
    fn eight_digits_prove_it_however_they_are_typed() {
        for typed in [|code: &str| code.to_owned(), |code: &str| format!(" {} {}-{}\n", &code[..2], &code[2..4], &code[4..])] {
            let mut challenge = challenge(Purpose::NewPassword, true);
            let code = code_of(&challenge);
            assert!(code.len() == 8 && code.bytes().all(|b| b.is_ascii_digit()));
            assert_eq!((challenge.shown().state, challenge.shown().handle), (State::Sent, None));
            assert_eq!(challenge.is_typed(&typed(&code), NOW + MINUTE), Ok(()));
            assert_eq!((challenge.shown().state, challenge.shown().handle.as_deref()), (State::Verified, Some("anna")));
            assert_eq!(challenge.ends(), NOW + MINUTE + PROOF_LIFE);
            assert_eq!(challenge.may_be_typed(NOW + MINUTE).unwrap_err().code(), "already_verified");
            assert_eq!(challenge.may_be_sent(NOW + MINUTE).unwrap_err().code(), "already_verified");
        }
    }

    #[test]
    fn the_fifth_wrong_one_ends_it_and_so_do_ten_minutes() {
        let mut tried = challenge(Purpose::Address, true);
        let code = code_of(&tried);
        for left in [4, 3, 2, 1, 0] {
            assert!(tried.may_be_typed(NOW).is_ok());
            assert_eq!(tried.is_typed("", NOW), Err(left));
        }
        let old = challenge(Purpose::Address, true);
        assert!(old.may_be_typed(NOW + CODE_LIFE - Duration::from_millis(1)).is_ok());
        for (challenge, at) in [(&tried, NOW), (&old, NOW + CODE_LIFE)] {
            assert_eq!((challenge.may_be_typed(at).unwrap_err().code(), challenge.may_be_sent(at).unwrap_err().code()), ("code_expired", "code_expired"));
            assert_eq!(challenge.shown().state, State::Sent);
        }
        assert_eq!(code_of(&tried), code);
    }

    #[test]
    fn nothing_is_the_code_where_there_is_none() {
        let mut nobodys = challenge(Purpose::NewPassword, false);
        assert!(nobodys.mail().is_none());
        for (typed, left) in [("", 4), ("no code", 3), ("no-code", 2)] {
            assert_eq!(nobodys.is_typed(typed, NOW), Err(left));
        }
        assert_eq!(nobodys.shown().handle, None);
    }

    #[test]
    fn it_is_sent_three_times_with_half_a_minute_between() {
        let mut challenge = challenge(Purpose::Address, true);
        assert_eq!((challenge.shown().resend_at, challenge.shown().sends_left), (Some(NOW + BETWEEN), 2));
        assert_eq!(challenge.may_be_sent(NOW + BETWEEN - Duration::from_millis(1)).unwrap_err().code(), "too_soon");
        for (sent, left) in [(1, 1), (2, 0)] {
            let now = NOW + BETWEEN * sent;
            assert!(challenge.may_be_sent(now).is_ok());
            challenge.was_sent(now);
            assert_eq!((challenge.shown().resend_at, challenge.shown().sends_left), ((left > 0).then(|| now + BETWEEN), left));
        }
        assert_eq!(challenge.may_be_sent(NOW + MINUTE * 5).unwrap_err().code(), "too_many_codes");
    }
}
