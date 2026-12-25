//! What each tile of a connector may reach at home: the file that the runner writes and the start program reads,
//! before it sets the packet filter that holds it.

use std::collections::BTreeMap;
use std::fmt;
use std::net::IpAddr;
use std::str::FromStr;

use serde::{Deserialize, Serialize};
use tilee_rules::names::TileName;

use crate::refusal::{Refusal, Result};

/// The ranges of a home's network. The hub takes no address outside them either.
pub(super) const HOME_RANGES: [Range; 6] =
    [Range::v4([10, 0, 0, 0], 8), Range::v4([172, 16, 0, 0], 12), Range::v4([192, 168, 0, 0], 16), Range::v4([169, 254, 0, 0], 16), Range::v6(0xfc00, 7), Range::v6(0xfe80, 10)];
const MAX_REACHES: usize = 8;

/// The users of the image as which a connector runs its tiles, each as one of its own.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HomeUser {
    Home1,
    Home2,
    Home3,
    Home4,
}

impl HomeUser {
    pub const ALL: [Self; 4] = [Self::Home1, Self::Home2, Self::Home3, Self::Home4];

    pub const fn name(self) -> &'static str {
        match self {
            Self::Home1 => "home1",
            Self::Home2 => "home2",
            Self::Home3 => "home3",
            Self::Home4 => "home4",
        }
    }
}

/// The tiles that run, no two of them as one user.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "File", into = "File")]
pub struct HomeRules(BTreeMap<TileName, HomeTile>);

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HomeTile {
    pub user: HomeUser,
    pub reaches: Places,
}

/// The places at home that a tile reaches, by their names.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "BTreeMap<String, String>", into = "BTreeMap<String, String>")]
pub struct Places(BTreeMap<String, Place>);

#[derive(Clone, Debug, PartialEq, Eq)]
struct Place {
    /// As the person wrote it, and as the tile's script gets it.
    address: String,
    range: Range,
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
    user: HomeUser,
    reaches: Places,
}

impl HomeRules {
    pub(super) fn read(text: &[u8]) -> Result<Self> {
        serde_json::from_slice(text).map_err(|error| Refusal::new("EINVAL", format!("it is not {{\"version\": 1, \"tiles\": [...]}}: {error}")))
    }

    /// Those for the tiles that are to run now, with what each reaches. A tile keeps the user that it has, and a new one
    /// gets one that is free; while there is none, it is not among them.
    #[must_use]
    pub fn renewed(&self, tiles: BTreeMap<TileName, Places>) -> Self {
        let mut free: Vec<_> = HomeUser::ALL.into_iter().filter(|user| !self.0.iter().any(|(tile, has)| has.user == *user && tiles.contains_key(tile))).rev().collect();
        let user = |tile: &TileName, free: &mut Vec<HomeUser>| self.of(tile).map(|has| has.user).or_else(|| free.pop());
        Self(tiles.into_iter().filter_map(|(tile, reaches)| Some((tile.clone(), HomeTile { user: user(&tile, &mut free)?, reaches }))).collect())
    }

    /// How a tile runs.
    pub fn of(&self, tile: &TileName) -> Option<&HomeTile> {
        self.0.get(tile)
    }

    pub(super) fn tiles(&self) -> impl Iterator<Item = &HomeTile> {
        self.0.values()
    }
}

/// `lamps:home1,meter:home2`, for the log.
impl fmt::Display for HomeRules {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let tiles: Vec<_> = self.0.iter().map(|(tile, HomeTile { user, .. })| format!("{tile}:{}", user.name())).collect();
        f.write_str(if tiles.is_empty() { "none".to_owned() } else { tiles.join(",") }.as_str())
    }
}

impl TryFrom<File> for HomeRules {
    type Error = String;

    fn try_from(File { version, tiles }: File) -> Result<Self, String> {
        if version != 1 {
            return Err(format!("nobody here knows its version {version}"));
        }
        let mut rules = BTreeMap::<_, HomeTile>::new();
        for Tile { widget, user, reaches } in tiles {
            if rules.values().any(|other| other.user == user) {
                return Err("each tile has a user of its own".to_owned());
            }
            if rules.contains_key(&widget) {
                return Err(format!("{widget} is there twice"));
            }
            rules.insert(widget, HomeTile { user, reaches });
        }
        Ok(Self(rules))
    }
}

impl From<HomeRules> for File {
    fn from(HomeRules(tiles): HomeRules) -> Self {
        Self { version: 1, tiles: tiles.into_iter().map(|(widget, HomeTile { user, reaches })| Tile { widget, user, reaches }).collect() }
    }
}

impl TryFrom<BTreeMap<String, String>> for Places {
    type Error = String;

    fn try_from(places: BTreeMap<String, String>) -> Result<Self, String> {
        if places.len() > MAX_REACHES || !places.keys().all(|name| is_place(name)) {
            return Err(format!("a tile reaches at most {MAX_REACHES} places by name"));
        }
        let place = |(name, address): (String, String)| {
            let range: Range = address.parse().map_err(|error| format!("{name}: {error}"))?;
            if !HOME_RANGES.iter().any(|home| home.holds(&range)) {
                return Err(format!("{name}: {range} is not inside the ranges of a home network ({})", HOME_RANGES.map(|range| range.to_string()).join(", ")));
            }
            Ok((name, Place { address, range }))
        };
        places.into_iter().map(place).collect::<Result<_, _>>().map(Self)
    }
}

impl From<Places> for BTreeMap<String, String> {
    fn from(Places(places): Places) -> Self {
        places.into_iter().map(|(name, Place { address, .. })| (name, address)).collect()
    }
}

impl Places {
    /// The name of each with its address, as the person wrote it.
    pub fn addresses(&self) -> impl Iterator<Item = (&str, &str)> {
        self.0.iter().map(|(name, Place { address, .. })| (&**name, &**address))
    }

    pub(super) fn ranges(&self) -> impl Iterator<Item = Range> {
        self.0.values().map(|place| place.range)
    }
}

/// `bridge`, `solar_roof`: at most 24 of `a-z`, `0-9` and `_`, a letter first.
fn is_place(name: &str) -> bool {
    name.len() <= 24 && name.starts_with(|c: char| c.is_ascii_lowercase()) && name.bytes().all(|c| matches!(c, b'a'..=b'z' | b'0'..=b'9' | b'_'))
}

/// An address, or all those that begin with the same bits.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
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
        let good = tile("lamps", "home1", r#"{"bridge":"192.168.1.20/24"}"#);
        let rules = read(file(std::slice::from_ref(&good))).unwrap();
        assert_eq!((rules.to_string(), serde_json::to_string(&rules).unwrap()), ("lamps:home1".into(), file(std::slice::from_ref(&good))));
        assert_eq!(read(file(&[])).unwrap(), HomeRules::default());
        let many = (0..9).map(|n| format!(r#""p{n}":"10.0.0.{n}""#)).collect::<Vec<_>>().join(",");
        for (text, problem) in [
            ("no".to_owned(), "it is not"),
            (r#"{"version":2,"tiles":[]}"#.to_owned(), "version 2"),
            (r#"{"version":1,"tiles":[],"more":1}"#.to_owned(), "unknown field"),
            (file(&[good.clone(), tile("other", "home1", "{}")]), "a user of its own"),
            (file(&[tile("other", "work", "{}")]), "unknown variant `work`"),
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

    #[test]
    fn a_tile_keeps_its_user_as_long_as_it_runs() {
        let renewed = |rules: &HomeRules, tiles: &[&str]| rules.renewed(tiles.iter().map(|tile| ((*tile).try_into().unwrap(), Places::default())).collect());
        let two = renewed(&HomeRules::default(), &["plug", "nas"]);
        assert_eq!(two.to_string(), "nas:home1,plug:home2");
        assert_eq!(renewed(&two, &["nas", "plug"]), two);
        assert_eq!(renewed(&two, &["a", "nas", "plug"]).to_string(), "a:home3,nas:home1,plug:home2");
        assert_eq!(renewed(&two, &["a", "plug"]).to_string(), "a:home1,plug:home2");
        assert_eq!(renewed(&two, &["a", "b", "c", "nas", "plug"]).to_string(), "a:home3,b:home4,nas:home1,plug:home2");
        assert_eq!(renewed(&two, &[]).to_string(), "none");
    }
}
