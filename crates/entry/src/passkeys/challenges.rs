//! The random text that a device signs, so that what it signed is good for this once.
//!
//! One to sign in with travels in a cookie of its browser, signed by the server, which keeps nothing of it: whoever asks
//! for a million of them takes no room that a person needs. It is remembered only once it signed somebody in, until it
//! ends. One to add a passkey with is kept here for its session, as only a person who gave their password gets one.

use std::collections::{BTreeSet, HashMap};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tilee_kit::secrets::{Key, ServerSecret, is_same, random_secret};
use tilee_storage::Time;

/// How long a person has to answer the device.
pub(super) const LIFE: Duration = Duration::from_secs(5 * 60);
/// A browser that asks again gets the one it has while that has longer than this. So two of its tabs do not end each
/// other's.
const LEFT: Duration = Duration::from_secs(60);

pub(super) struct Challenges {
    key: Key,
    kept: Mutex<Kept>,
}

struct Kept {
    /// Those that signed somebody in, by their ends.
    used: BTreeSet<(Time, String)>,
    /// By session.
    adding: HashMap<String, (Time, String)>,
    most_used: usize,
    most_adding: usize,
}

/// One to sign in with.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Challenge {
    pub text: String,
    /// A whole second.
    pub ends: Time,
}

impl Challenges {
    pub fn new(secret: &ServerSecret) -> Self {
        let kept = Kept { used: BTreeSet::new(), adding: HashMap::new(), most_used: 100_000, most_adding: 10_000 };
        Self { key: secret.key("passkey sign-in challenges v1"), kept: Mutex::new(kept) }
    }

    /// The one that the browser has, or a new one.
    pub fn to_sign_in(&self, cookie: Option<&str>, now: Time) -> Challenge {
        let carried = cookie.and_then(|cookie| self.read(cookie, now)).filter(|carried| carried.ends > now + LEFT);
        carried.unwrap_or_else(|| {
            let ends = now + LIFE;
            Challenge { text: random_secret(), ends: Time(ends.0 - ends.0.rem_euclid(1000)) }
        })
    }

    /// `hs256.<its end in seconds>.<itself>.<signature>`.
    pub fn cookie(&self, Challenge { text, ends }: &Challenge) -> String {
        let end = ends.0 / 1000;
        format!("hs256.{end}.{text}.{}", self.sign(end, text))
    }

    /// The one in a cookie, if this server made it, it has not ended and it signed nobody in.
    pub fn read(&self, cookie: &str, now: Time) -> Option<Challenge> {
        let mut parts = cookie.strip_prefix("hs256.")?.splitn(3, '.');
        let (end, text, signature) = (parts.next()?.parse().ok()?, parts.next()?, parts.next()?);
        if !is_same(signature, &self.sign(end, text)) {
            return None;
        }
        let challenge = Challenge { text: text.to_owned(), ends: Time(end.checked_mul(1000)?) };
        let is_open = challenge.ends > now && !self.kept().used.contains(&(challenge.ends, challenge.text.clone()));
        is_open.then_some(challenge)
    }

    /// Lets it sign somebody in. False if it already did.
    pub fn use_up(&self, Challenge { text, ends }: &Challenge, now: Time) -> bool {
        let mut kept = self.kept();
        while kept.used.first().is_some_and(|(ends, _)| *ends <= now) || kept.used.len() >= kept.most_used {
            kept.used.pop_first();
        }
        kept.used.insert((*ends, text.clone()))
    }

    /// One to add a passkey with, in place of any that the session had. `None` when too many people are adding some.
    pub fn to_add(&self, session: &str, now: Time) -> Option<String> {
        let mut kept = self.kept();
        kept.adding.retain(|of, (ends, _)| *ends > now && of != session);
        if kept.adding.len() >= kept.most_adding {
            return None;
        }
        let text = random_secret();
        kept.adding.insert(session.to_owned(), (now + LIFE, text.clone()));
        Some(text)
    }

    /// The session's, which it then has no more.
    pub fn take(&self, session: &str, now: Time) -> Option<String> {
        self.kept().adding.remove(session).filter(|(ends, _)| *ends > now).map(|(_, text)| text)
    }

    fn sign(&self, end: i64, text: &str) -> String {
        self.key.sign_text(&format!("passkey sign-in\n{end}\n{text}"))
    }

    fn kept(&self) -> MutexGuard<'_, Kept> {
        self.kept.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: Time = Time(1_798_099_200_123);
    const MINUTE: Duration = Duration::from_secs(60);

    fn challenges() -> Challenges {
        Challenges::new(&ServerSecret::of(&[7; 32]))
    }

    #[test]
    fn one_of_the_old_server_holds() {
        // Made by `PasskeyChallenges` of hub/src/passkeys.ts with the same secret, to end at 1798099500.
        let cookie = "hs256.1798099500.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.qnjsfMjIPYojYpbaFoMi4JeWrfsyvV0OwR0_e8Ctg_0";
        let challenge = Challenge { text: "A".repeat(43), ends: Time(1_798_099_500_000) };
        assert_eq!(challenges().read(cookie, NOW), Some(challenge.clone()));
        assert_eq!(challenges().cookie(&challenge), cookie);
    }

    #[test]
    fn one_holds_only_as_it_was_made_and_until_it_ends() {
        let challenges = challenges();
        let challenge = challenges.to_sign_in(None, NOW);
        assert_eq!(challenge.ends, Time(1_798_099_500_000));
        let cookie = challenges.cookie(&challenge);
        assert_eq!(challenges.read(&cookie, Time(challenge.ends.0 - 1)).as_ref(), Some(&challenge));
        assert_eq!(challenges.read(&cookie, challenge.ends), None);
        let signature = cookie.rsplit('.').next().unwrap();
        for other in [
            String::new(),
            "hs256.".into(),
            "hs256...".into(),
            cookie.replace("hs256", "none"),
            cookie.replace("1798099500", "1798099501"),
            cookie.replace("1798099500", "99999999999999999999"),
            cookie.replace("1798099500", "9223372036854775807"),
            cookie.replace(&challenge.text, &"A".repeat(43)),
            cookie.replace(signature, &"A".repeat(43)),
            cookie.replace(signature, ""),
            format!("{cookie}A"),
            format!("{cookie}."),
        ] {
            assert_eq!(challenges.read(&other, NOW), None, "{other}");
        }
        assert_eq!(Challenges::new(&ServerSecret::of(&[8; 32])).read(&cookie, NOW), None);
    }

    #[test]
    fn a_browser_keeps_its_own_while_there_is_time_left() {
        let challenges = challenges();
        let first = challenges.to_sign_in(None, NOW);
        let cookie = challenges.cookie(&first);
        assert_eq!(challenges.to_sign_in(Some(&cookie), NOW + 3 * MINUTE), first);
        assert_ne!(challenges.to_sign_in(Some(&cookie), NOW + 4 * MINUTE), first);
        assert_ne!(challenges.to_sign_in(Some("something else"), NOW), first);
        assert!(challenges.use_up(&first, NOW));
        assert_ne!(challenges.to_sign_in(Some(&cookie), NOW), first);
    }

    #[test]
    fn one_signs_in_once() {
        let challenges = challenges();
        let challenge = challenges.to_sign_in(None, NOW);
        assert!(challenges.use_up(&challenge, NOW));
        assert!(!challenges.use_up(&challenge, NOW));
        assert_eq!(challenges.read(&challenges.cookie(&challenge), NOW), None);
    }

    #[test]
    fn those_that_signed_somebody_in_are_forgotten_when_they_end_or_take_too_much_room() {
        let challenges = challenges();
        challenges.kept().most_used = 3;
        let used = |now| challenges.use_up(&challenges.to_sign_in(None, now), now);
        assert!((0..3).all(|minute| used(NOW + minute * MINUTE)));
        let first = challenges.kept().used.first().cloned();
        assert!(used(NOW + 3 * MINUTE));
        assert_eq!(challenges.kept().used.len(), 3);
        assert_ne!(challenges.kept().used.first().cloned(), first);
        assert!(used(NOW + 10 * MINUTE));
        assert_eq!(challenges.kept().used.len(), 1);
    }

    #[test]
    fn a_session_adds_with_its_latest_and_only_once() {
        let challenges = challenges();
        let first = challenges.to_add("a", NOW);
        let second = challenges.to_add("a", NOW).unwrap();
        assert_ne!(first.as_ref(), Some(&second));
        assert_eq!(challenges.take("b", NOW), None);
        assert_eq!(challenges.take("a", NOW), Some(second));
        assert_eq!(challenges.take("a", NOW), None);
        challenges.to_add("a", NOW);
        assert_eq!(challenges.take("a", NOW + LIFE), None);
    }

    #[test]
    fn whoever_is_adding_one_is_not_pushed_out_by_others() {
        let challenges = challenges();
        challenges.kept().most_adding = 2;
        let first = challenges.to_add("a", NOW);
        challenges.to_add("b", NOW + MINUTE).unwrap();
        assert_eq!(challenges.to_add("c", NOW + MINUTE), None);
        assert!(challenges.to_add("b", NOW + MINUTE).is_some());
        assert_eq!(challenges.take("a", NOW + MINUTE), first);
        assert!(challenges.to_add("c", NOW + MINUTE).is_some());
    }
}
