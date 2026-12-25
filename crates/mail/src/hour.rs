use std::collections::VecDeque;

use tilee_kit::Time;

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

    pub fn has_room(&mut self, now: Time, share: Share) -> bool {
        while self.asked.front().is_some_and(|(at, _)| at.0 <= now.0 - HOUR) {
            self.asked.pop_front();
        }
        let of_share = || self.asked.iter().filter(|(_, other)| *other == share).count();
        self.asked.len() < self.most && (share == Share::Rest || of_share() < (self.most / 4).max(1))
    }

    pub fn count(&mut self, now: Time, share: Share) {
        self.asked.push_back((now, share));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn taken(hour: &mut Hour, now: i64, share: Share) -> usize {
        (0..100)
            .take_while(|_| {
                let room = hour.has_room(Time(now), share);
                if room {
                    hour.count(Time(now), share);
                }
                room
            })
            .count()
    }

    #[test]
    fn a_quarter_is_left_for_the_rest() {
        let mut hour = Hour::new(20);
        let shares = [Share::NewPassword, Share::OpenSignUp, Share::Told, Share::Rest];
        assert_eq!(shares.map(|share| taken(&mut hour, 0, share)), [5, 5, 5, 5]);
        assert!(!hour.has_room(Time(HOUR - 1), Share::Rest));
        assert!(hour.has_room(Time(HOUR), Share::Rest));
        // Nobody else's share limits the rest.
        assert_eq!([Share::Rest, Share::Told].map(|share| taken(&mut hour, HOUR, share)), [20, 0]);
        assert_eq!([Share::Told, Share::Told].map(|share| taken(&mut Hour::new(1), 0, share)), [1, 1]);
    }
}
