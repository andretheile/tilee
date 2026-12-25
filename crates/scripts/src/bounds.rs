//! How much the hub fetches and keeps, for one account and in all.

use std::time::Duration;

const MB: i64 = 1024 * 1024;

/// Whose names have a script fetched: an account's own tiles, or others' tiles that it was shown.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Whose {
    Own,
    Shown,
}

/// So many scripts, and what they weigh.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Amount {
    pub scripts: i64,
    pub bytes: i64,
}

/// What there is and what is fetched in a day (UTC), as a bound or as used.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Stock {
    pub kept: Amount,
    pub today: Amount,
}

/// The bounds of one hub.
#[derive(Clone, Copy, Debug)]
pub struct Bounds {
    /// What an account's own tiles may reach, a script that two accounts name counting for both, and what may be
    /// fetched for them.
    pub own: Stock,
    /// The same for the tiles of others that an account is shown, which never count as its own.
    pub shown: Stock,
    /// All accounts together.
    pub hub: Stock,
    /// One script's bytes.
    pub script: usize,
    /// Scripts that one view of a board may name, and that are remembered of what an account was shown.
    pub names: usize,
    pub shown_names: u32,
    /// Scripts that wait to be fetched.
    pub waiting: usize,
    /// Requests that wait for a script which is being fetched.
    pub readers: usize,
    /// Names of parts that are read to say what a board's pages are missing, of all its scripts together.
    pub parts_read: usize,
}

impl Default for Bounds {
    fn default() -> Self {
        Self {
            own: Stock { kept: Amount { scripts: 1000, bytes: 64 * MB }, today: Amount { scripts: 400, bytes: 128 * MB } },
            shown: Stock { kept: Amount { scripts: 250, bytes: 16 * MB }, today: Amount { scripts: 100, bytes: 32 * MB } },
            hub: Stock { kept: Amount { scripts: 20_000, bytes: 2048 * MB }, today: Amount { scripts: 5000, bytes: 1024 * MB } },
            script: 10 * MB as usize,
            names: 128,
            shown_names: 64,
            waiting: 2000,
            readers: 512,
            parts_read: 2000,
        }
    }
}

/// The bound that keeps a script from being fetched.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Bound {
    /// The account's: what it may reach, and what may be fetched for it in a day.
    Kept,
    Today,
    /// The hub's.
    HubKept,
    HubToday,
}

impl Bounds {
    pub fn of(&self, whose: Whose) -> Stock {
        match whose {
            Whose::Own => self.own,
            Whose::Shown => self.shown,
        }
    }

    /// What holds the next fetch, when an account and the hub have used so much; `None` when it may go.
    ///
    /// The last fifth of each of the hub's bounds is open only to an account's own tiles, and only while the account
    /// has used less than an eighth of its own bound of the same kind. So a few who use much leave something for the many
    /// who use little.
    pub fn hold(&self, whose: Whose, account: Stock, hub: Stock) -> Option<Bound> {
        let its = self.of(whose);
        let used_up = |used: Amount, most: Amount| used.scripts >= most.scripts || used.bytes >= most.bytes;
        let is_open = |all: i64, most: i64, mine: i64, my_most: i64| all * 5 < most * 4 || (whose == Whose::Own && all < most && mine * 8 < my_most);
        let is_shut = |all: Amount, most: Amount, mine: Amount, my_most: Amount| {
            !(is_open(all.scripts, most.scripts, mine.scripts, my_most.scripts) && is_open(all.bytes, most.bytes, mine.bytes, my_most.bytes))
        };
        if used_up(account.kept, its.kept) {
            Some(Bound::Kept)
        } else if used_up(account.today, its.today) {
            Some(Bound::Today)
        } else if is_shut(hub.today, self.hub.today, account.today, its.today) {
            Some(Bound::HubToday)
        } else if is_shut(hub.kept, self.hub.kept, account.kept, its.kept) {
            Some(Bound::HubKept)
        } else {
            None
        }
    }
}

impl Stock {
    /// Counts one more script that is sent for. What it weighs shows once it is there.
    pub fn count(&mut self) {
        self.kept.scripts += 1;
        self.today.scripts += 1;
    }

    /// Without the scripts, for one that was counted when it was sent for.
    pub(crate) fn bytes_alone(self) -> Self {
        let bytes = |amount: Amount| Amount { scripts: 0, ..amount };
        Self { kept: bytes(self.kept), today: bytes(self.today) }
    }
}

/// How long the names of what an account was shown are kept after it was shown last.
pub(crate) const SHOWN_FOR: Duration = Duration::from_secs(7 * 24 * 60 * 60);

#[cfg(test)]
mod tests {
    use super::*;

    fn amount(scripts: i64, bytes: i64) -> Amount {
        Amount { scripts, bytes }
    }

    fn bounds() -> Bounds {
        let all = |scripts, bytes| Stock { kept: amount(scripts, bytes), today: amount(scripts, bytes) };
        Bounds { own: all(80, 800), shown: all(20, 200), hub: all(100, 1000), ..Bounds::default() }
    }

    #[test]
    fn an_account_is_held_at_its_own_bounds() {
        let none = Stock::default();
        for (used, held) in [
            (none, None),
            (Stock { kept: amount(79, 799), today: amount(79, 799) }, None),
            (Stock { kept: amount(80, 0), ..none }, Some(Bound::Kept)),
            (Stock { kept: amount(0, 800), ..none }, Some(Bound::Kept)),
            (Stock { today: amount(80, 0), ..none }, Some(Bound::Today)),
            (Stock { today: amount(0, 800), ..none }, Some(Bound::Today)),
        ] {
            assert_eq!(bounds().hold(Whose::Own, used, none), held, "{used:?}");
        }
        assert_eq!(bounds().hold(Whose::Shown, Stock { kept: amount(20, 0), ..none }, none), Some(Bound::Kept));
    }

    #[test]
    fn the_last_fifth_of_the_hub_is_for_the_own_tiles_of_those_who_use_little() {
        let hold =
            |whose, mine: i64, hub: i64| bounds().hold(whose, Stock { kept: amount(mine, 0), today: Amount::default() }, Stock { kept: amount(hub, 0), today: Amount::default() });
        assert_eq!((hold(Whose::Own, 10, 79), hold(Whose::Shown, 0, 79)), (None, None));
        assert_eq!((hold(Whose::Own, 9, 80), hold(Whose::Own, 10, 80), hold(Whose::Shown, 0, 80)), (None, Some(Bound::HubKept), Some(Bound::HubKept)));
        assert_eq!((hold(Whose::Own, 0, 99), hold(Whose::Own, 0, 100)), (None, Some(Bound::HubKept)));

        let today = |mine: i64, hub: i64| bounds().hold(Whose::Own, Stock { today: amount(0, mine), ..Stock::default() }, Stock { today: amount(0, hub), ..Stock::default() });
        assert_eq!((today(99, 800), today(100, 800), today(100, 799)), (None, Some(Bound::HubToday), None));
    }
}
