use std::collections::VecDeque;

use tilee_kit::Time;
use tilee_kit::limits::Wait;

const HOUR: i64 = 60 * 60_000;

/// What a mail is for. Anybody can ask for the first two, and a workspace for the third, so each of these has a
/// quarter of the hour at most: however much one of them is used, a quarter is left for the rest.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Share {
    NewPassword,
    OpenSignUp,
    Told,
    Rest,
}

impl Share {
    /// What the log calls it.
    pub fn word(self) -> &'static str {
        match self {
            Self::NewPassword => "new-passwords",
            Self::OpenSignUp => "sign-ups",
            Self::Told => "told",
            Self::Rest => "rest",
        }
    }
}

/// The mails that were asked for within the last hour. What goes to nobody counts too: if it did not, the limit would
/// say which addresses have an account.
pub struct Hour {
    most: usize,
    asked: VecDeque<(Time, Share)>,
}

impl Hour {
    pub fn new(most: usize) -> Self {
        Self { most, asked: VecDeque::new() }
    }

    pub fn most(&self) -> usize {
        self.most
    }

    /// Whether one more may go now, or else when.
    pub fn check(&mut self, now: Time, share: Share) -> Result<(), Wait> {
        while self.asked.front().is_some_and(|(at, _)| at.0 <= now.0 - HOUR) {
            self.asked.pop_front();
        }
        let of_all = self.has_to_go(self.most, |_| true);
        let of_share = if share == Share::Rest { None } else { self.has_to_go((self.most / 4).max(1), |other| other == share) };
        of_all.max(of_share).map_or(Ok(()), |last| Err(Wait::until(Time(last.0 + HOUR), now)))
    }

    /// The last that has to be older than an hour before there are fewer than `most` of these.
    fn has_to_go(&self, most: usize, is_one: impl Fn(Share) -> bool) -> Option<Time> {
        self.asked.iter().rev().filter(|(_, share)| is_one(*share)).nth(most - 1).map(|(at, _)| *at)
    }

    pub fn count(&mut self, now: Time, share: Share) {
        self.asked.push_back((now, share));
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    fn taken(hour: &mut Hour, now: i64, share: Share) -> usize {
        (0..100)
            .take_while(|_| {
                let has_room = hour.check(Time(now), share).is_ok();
                if has_room {
                    hour.count(Time(now), share);
                }
                has_room
            })
            .count()
    }

    #[test]
    fn a_quarter_is_left_for_the_rest() {
        let mut hour = Hour::new(20);
        let shares = [Share::NewPassword, Share::OpenSignUp, Share::Told, Share::Rest];
        assert_eq!(shares.map(|share| taken(&mut hour, 0, share)), [5, 5, 5, 5]);
        assert_eq!(hour.check(Time(HOUR - 1), Share::Rest), Err(Wait(Duration::from_millis(1))));
        assert_eq!(hour.check(Time(HOUR), Share::Rest), Ok(()));
        // Nobody else's share limits the rest.
        assert_eq!([Share::Rest, Share::Told].map(|share| taken(&mut hour, HOUR, share)), [20, 0]);
        assert_eq!([Share::Told, Share::Told].map(|share| taken(&mut Hour::new(1), 0, share)), [1, 1]);
    }

    #[test]
    fn whoever_has_to_wait_learns_how_long() {
        const MINUTE: i64 = 60_000;
        let minutes = |of: u64| Err(Wait(Duration::from_secs(of * 60)));
        let mut hour = Hour::new(8);
        for at in [0, 10] {
            hour.count(Time(at * MINUTE), Share::OpenSignUp);
        }
        assert_eq!(hour.check(Time(20 * MINUTE), Share::OpenSignUp), minutes(40));
        assert_eq!(hour.check(Time(20 * MINUTE), Share::Rest), Ok(()));
        // What has to be said goes out in any case, so there can be more than the most: then it takes longer than the share.
        for at in 11..19 {
            hour.count(Time(at * MINUTE), Share::Rest);
        }
        assert_eq!([Share::OpenSignUp, Share::Rest].map(|share| hour.check(Time(20 * MINUTE), share)), [minutes(51), minutes(51)]);
        assert_eq!(hour.check(Time(70 * MINUTE), Share::OpenSignUp), minutes(1));
        assert_eq!(hour.check(Time(71 * MINUTE), Share::OpenSignUp), Ok(()));
    }
}
