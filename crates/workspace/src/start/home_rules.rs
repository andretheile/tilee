//! What each tile of a connector may reach at home: the file that the runner writes and the start program reads,
//! before it sets the packet filter that holds it.

use std::collections::BTreeMap;
use std::fmt;
use std::net::IpAddr;
use std::str::FromStr;

use serde::{Deserialize, Serialize};
use tilee_rules::names::TileName;

use super::services::HOMES;
use crate::refusal::{Refusal, Result};

/// The ranges of a home's network. The hub takes no address outside them either.
pub const HOME_RANGES: [Range; 6] =
    [Range::v4([10, 0, 0, 0], 8), Range::v4([172, 16, 0, 0], 12), Range::v4([192, 168, 0, 0], 16), Range::v4([169, 254, 0, 0], 16), Range::v6(0xfc00, 7), Range::v6(0xfe80, 10)];
const MAX_REACHES: usize = 8;

/// At most one tile for each user, and each tile once.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct HomeRules {
    pub tiles: Vec<HomeTile>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HomeTile {
    pub widget: TileName,
    /// Which of [`HOMES`] it runs as.
    pub user: usize,
    /// Its places by their names.
    pub reaches: BTreeMap<String, Range>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct File {
    version: u32,
    tiles: Vec<Tile>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Tile {
    widget: TileName,
    user: String,
    reaches: BTreeMap<String, Range>,
}

impl HomeRules {
    pub fn read(text: &[u8]) -> Result<Self> {
        let no = |problem: String| Err(Refusal::new("EINVAL", problem));
        let file: File = serde_json::from_slice(text).map_err(|error| Refusal::new("EINVAL", format!("it is not {{\"version\": 1, \"tiles\": [...]}}: {error}")))?;
        if file.version != 1 {
            return no(format!("nobody here knows its version {}", file.version));
        }
        let mut tiles: Vec<HomeTile> = Vec::new();
        for Tile { widget, user, reaches } in file.tiles {
            let Some(user) = HOMES.iter().position(|home| *home == user).filter(|user| tiles.iter().all(|other| other.user != *user)) else {
                return no(format!("each tile has a user of its own among {}", HOMES.join(", ")));
            };
            if tiles.iter().any(|other| other.widget == widget) {
                return no(format!("{} is there twice", &*widget));
            }
            if reaches.len() > MAX_REACHES || !reaches.keys().all(|name| is_place(name)) {
                return no(format!("{}: \"reaches\" is at most {MAX_REACHES} places by name", &*widget));
            }
            if let Some((place, range)) = reaches.iter().find(|(_, range)| !HOME_RANGES.iter().any(|home| home.holds(range))) {
                return no(format!("{}, {place}: {range} is not inside the ranges of a home network ({})", &*widget, HOME_RANGES.map(|range| range.to_string()).join(", ")));
            }
            tiles.push(HomeTile { widget, user, reaches });
        }
        Ok(Self { tiles })
    }
}

/// `bridge`, `solar_roof`: at most 24 of `a-z`, `0-9` and `_`, a letter first.
fn is_place(name: &str) -> bool {
    name.len() <= 24 && name.starts_with(|c: char| c.is_ascii_lowercase()) && name.bytes().all(|c| matches!(c, b'a'..=b'z' | b'0'..=b'9' | b'_'))
}

/// An address, or all those that begin with the same bits.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct Range {
    /// Its first address.
    first: IpAddr,
    bits: u32,
}

impl Range {
    const fn v4(first: [u8; 4], bits: u32) -> Self {
        Self { first: IpAddr::V4(std::net::Ipv4Addr::new(first[0], first[1], first[2], first[3])), bits }
    }

    const fn v6(first: u16, bits: u32) -> Self {
        Self { first: IpAddr::V6(std::net::Ipv6Addr::new(first, 0, 0, 0, 0, 0, 0, 0)), bits }
    }

    pub fn is_v6(&self) -> bool {
        self.first.is_ipv6()
    }

    /// The address without the bits after the first ones, moved up to the top of a number.
    fn start(address: IpAddr, bits: u32) -> u128 {
        let number = match address {
            IpAddr::V4(address) => u128::from(address.to_bits()) << 96,
            IpAddr::V6(address) => address.to_bits(),
        };
        number & u128::MAX.checked_shl(128 - bits).unwrap_or(0)
    }

    /// Whether the other lies in this one.
    pub fn holds(&self, other: &Self) -> bool {
        self.is_v6() == other.is_v6() && self.bits <= other.bits && Self::start(other.first, self.bits) == Self::start(self.first, self.bits)
    }

    /// The ranges, less those that lie in another: the filter takes no set that names an address twice.
    pub fn without_inner(ranges: impl Iterator<Item = Self>) -> Vec<Self> {
        let mut all: Vec<Self> = ranges.collect();
        all.sort_unstable_by_key(|range| (range.bits, range.first));
        let mut outer: Vec<Self> = Vec::new();
        for range in all {
            if !outer.iter().any(|other| other.holds(&range)) {
                outer.push(range);
            }
        }
        outer.sort_unstable();
        outer
    }
}

impl FromStr for Range {
    type Err = String;

    /// `192.168.1.20`, or a range such as `192.168.1.0/24`, which may be given by any address in it. A name is
    /// neither.
    fn from_str(text: &str) -> Result<Self, String> {
        let read = || {
            let (address, bits) = text.split_once('/').map_or((text, None), |(address, bits)| (address, Some(bits)));
            let address: IpAddr = address.parse().ok()?;
            let all = if address.is_ipv4() { 32 } else { 128 };
            let bits = match bits {
                None => all,
                Some(bits) if bits.bytes().all(|c| c.is_ascii_digit()) => bits.parse().ok().filter(|bits| *bits <= all)?,
                Some(_) => return None,
            };
            let start = Self::start(address, bits);
            let first = if address.is_ipv4() { IpAddr::V4(u32::try_from(start >> 96).ok()?.into()) } else { IpAddr::V6(start.into()) };
            Some(Self { first, bits })
        };
        read().ok_or_else(|| format!("{:?} is no IP address or range (CIDR); names are not taken", text.chars().take(64).collect::<String>()))
    }
}

impl TryFrom<String> for Range {
    type Error = String;

    fn try_from(text: String) -> Result<Self, String> {
        text.parse()
    }
}

impl From<Range> for String {
    fn from(range: Range) -> Self {
        range.to_string()
    }
}

impl fmt::Display for Range {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.first)?;
        if self.bits == if self.is_v6() { 128 } else { 32 } { Ok(()) } else { write!(f, "/{}", self.bits) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn range(text: &str) -> Range {
        text.parse().unwrap()
    }

    #[test]
    fn a_range_is_what_its_first_bits_say() {
        for (text, shown) in [
            ("192.168.1.20/24", "192.168.1.0/24"),
            ("192.168.1.20", "192.168.1.20"),
            ("192.168.1.20/32", "192.168.1.20"),
            ("0.0.0.0/0", "0.0.0.0/0"),
            ("fd00:0:0::5/64", "fd00::/64"),
            ("::1", "::1"),
        ] {
            assert_eq!(range(text).to_string(), shown);
        }
        for text in ["", "lamp.local", "192.168.1", "192.168.1.1/33", "192.168.1.1/", "192.168.1.1/+8", "1.1.1.1/8/8", "fd00::/129", "192.168.001.1", " 10.0.0.1"] {
            assert!(text.parse::<Range>().is_err(), "{text}");
        }
        assert!(range("10.0.0.0/8").holds(&range("10.255.0.0/16")) && !range("10.0.0.0/16").holds(&range("10.0.0.0/8")));
        assert!(!range("0.0.0.0/0").holds(&range("::/0")) && !range("::/0").holds(&range("10.0.0.1")));
        let all = ["10.0.0.0/8", "10.1.0.0/16", "10.0.0.0/8", "192.168.1.2", "192.168.1.1"].map(range);
        assert_eq!(Range::without_inner(all.into_iter()), ["10.0.0.0/8", "192.168.1.1", "192.168.1.2"].map(range));
    }

    #[test]
    fn a_file_that_is_not_right_in_every_part_is_refused() {
        let tile = |widget: &str, user: &str, reaches: &str| format!(r#"{{"widget":"{widget}","user":"{user}","reaches":{reaches}}}"#);
        let file = |tiles: &[String]| format!(r#"{{"version":1,"tiles":[{}]}}"#, tiles.join(","));
        let read = |text: String| HomeRules::read(text.as_bytes());
        let good = tile("lamps", "home1", r#"{"bridge":"192.168.1.20"}"#);
        assert_eq!(read(file(std::slice::from_ref(&good))).unwrap().tiles[0].user, 0);
        assert_eq!(read(file(&[])).unwrap(), HomeRules::default());
        let many = (0..9).map(|n| format!(r#""p{n}":"10.0.0.{n}""#)).collect::<Vec<_>>().join(",");
        for (text, problem) in [
            ("no".to_owned(), "it is not"),
            (r#"{"version":2,"tiles":[]}"#.to_owned(), "version 2"),
            (r#"{"version":1,"tiles":[],"more":1}"#.to_owned(), "unknown field"),
            (file(&[good.clone(), tile("other", "home1", "{}")]), "a user of its own"),
            (file(&[tile("other", "work", "{}")]), "a user of its own"),
            (file(&[good, tile("lamps", "home2", "{}")]), "there twice"),
            (file(&[tile("Lamps", "home2", "{}")]), "it is not"),
            (file(&[tile("a", "home2", r#"{"Bridge":"10.0.0.1"}"#)]), "places by name"),
            (file(&[tile("a", "home2", &format!("{{{many}}}"))]), "places by name"),
            (file(&[tile("a", "home2", r#"{"p":"8.8.8.8"}"#)]), "not inside the ranges"),
            (file(&[tile("a", "home2", r#"{"p":"10.0.0.0/7"}"#)]), "not inside the ranges"),
            (file(&[tile("a", "home2", r#"{"p":"lamp.local"}"#)]), "names are not taken"),
        ] {
            let refusal = read(text.clone()).unwrap_err();
            assert!(refusal.message.contains(problem), "{text}: {refusal}");
        }
    }
}
