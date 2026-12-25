//! How a person and a tile are named, on their own server and from another one.
//!
//! On its own server a person is `anna`, and a tile that somebody else shares is `@anna/budget`. Any server may know
//! them as `anna@tilee.example` and `@anna@tilee.example/budget`. An address that names the server it is read on is
//! the short one, so that one person or tile never has two names in what is stored: whoever reads an address says
//! which server is `here`, and gets no server for that one.
//!
//! An address says where somebody is found today. Who they are is their account's number, which stays when the handle
//! changes and is given to nobody else. What one server grants to a person of another is kept by the server's name and
//! that number, never by the handle.
//!
//! The page reads addresses as well (`shell/src/rules/addresses.ts`); `docs/test-vectors/addresses.json` has the cases for both.
//! Nothing here is an e-mail address, though one looks alike.

use std::fmt;

use serde::{Deserialize, Serialize};
use url::{Host, Url};

use crate::checked::{Not, checked_text};
use crate::names::TileName;
use crate::text;

checked_text! {
    /// What a person or a page account is called on their server: 1 to 40 characters of `a-z`, `0-9`, `_` and `-`,
    /// the first a letter or a digit. It is safe as the name of a folder, of a container and in a path.
    Handle, check_handle, Not
}

checked_text! {
    /// An account's lasting number: 15 decimal digits, the first not 0. It is a text everywhere, also in JSON. It is
    /// drawn at random, so it tells nothing of when somebody came or how many there are. It is no secret either, and
    /// knowing one is no right to anything.
    AccountNumber, check_number, Not
}

checked_text! {
    /// A server's name: the host of its public address as a URL has it, in lower case and with umlauts in their `xn--`
    /// form, and `:port` unless that is 443. Two servers are the same if and only if their names are.
    ///
    /// Whether a server of this name can be reached, and what vouches for it, `tilee_servers::ServerName` says.
    Server, check_server, Not
}

checked_text! {
    /// The server of a mailbox that a person connects for their assistant: a host's name in lower case with a letter
    /// at the beginning of its last part. No address of a machine, no wildcard, and no port, which is always 993.
    MailServer, check_mail_server, Not
}

checked_text! {
    /// The host of a web address, in lower case, with `:port` where it has one that is not the usual. It can stand in a
    /// page's policy as it is.
    WebHost, check_web_host, Not
}

/// A person: their handle, and the server they are on unless it is this one. Written as `anna@tilee.example`.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Person {
    pub handle: Handle,
    pub server: Option<Server>,
}

/// A tile that somebody shares: whose it is, and what they call it. Written as `@anna@tilee.example/budget`.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Tile {
    pub owner: Person,
    pub name: TileName,
}

/// The handles that nobody can take, besides those shorter than three characters: the server has something of its own
/// at such an address, or it is what a part of it is called. An account that has one keeps it, without a page.
/// `docs/test-vectors/handles.json` has them too.
pub const RESERVED_HANDLES: &[&str] = &[
    "a",
    "about",
    "admin",
    "api",
    "assets",
    "board",
    "embed",
    "explore",
    "favicon.ico",
    "forgot",
    "gallery",
    "help",
    "hilfe",
    "hub",
    "impressum",
    "imprint",
    "invite",
    "library",
    "lists",
    "local",
    "login",
    "logout",
    "nutzungsbedingungen",
    "p",
    "privacy",
    "provisioner",
    "reset",
    "robots.txt",
    "s",
    "settings",
    "shared",
    "signup",
    "static",
    "terms",
    "traefik",
    "w",
    "welcome",
    "widget",
    "workspace",
];

/// The handles that pass for the server, whoever runs it, or the product. An account that has one keeps it.
const SERVERS_OWN: &[&str] = &[
    "administrator",
    "root",
    "support",
    "security",
    "abuse",
    "info",
    "postmaster",
    "hostmaster",
    "webmaster",
    "tilee",
    "www",
    "app",
    "status",
    "team",
    "staff",
    "official",
    "register",
    "join",
    "mail",
    "noreply",
    "no-reply",
    "contact",
    "legal",
    "system",
    "operator",
    "moderator",
    // The addresses of the apps with access begin with these.
    "oauth",
    "mcp",
];

impl Handle {
    const MAX: usize = 40;

    /// Whether the address with this handle belongs to the server itself: it leads to no page, and no workspace is
    /// made for it.
    pub fn is_reserved(&self) -> bool {
        self.len() < 3 || RESERVED_HANDLES.contains(&&**self)
    }

    /// Whether a new account may have it at all: it is not reserved, does not pass for the server or whoever runs it,
    /// and does not read as an account's number.
    pub fn is_for_accounts(&self) -> bool {
        !self.is_reserved() && !SERVERS_OWN.contains(&&**self) && check_number(self).is_err()
    }
}

impl Server {
    /// The longest name of a host.
    const HOST_MAX: usize = 253;
    const HTTPS_PORT: u16 = 443;
    const MAX: usize = Self::HOST_MAX + ":65535".len();

    /// The server whose public address is `origin`, such as `https://tilee.example`.
    pub fn at(origin: &str) -> Result<Self, Not> {
        let url = Url::parse(origin).map_err(|_| NO_SERVER)?;
        let host = url.host_str().ok_or(NO_SERVER)?;
        match url.port_or_known_default() {
            Some(port) if port != Self::HTTPS_PORT => format!("{host}:{port}").try_into(),
            _ => host.try_into(),
        }
    }

    /// The server that somebody typed or sent the name of, in any case and with umlauts as they are. None when it is
    /// none, or one that a URL would read as another host than it says: `1.1` is 1.0.0.1 for a URL.
    pub fn read(typed: &str) -> Option<Self> {
        let typed = typed.to_lowercase();
        let (host, port) = match typed.rsplit_once(':') {
            // Inside the brackets of an address of IPv6, a colon begins no port.
            Some((host, port)) if !port.contains(']') => (host, Some(read_port(port)?)),
            _ => (&*typed, None),
        };
        // What a URL would take and read as something else, `%41` as an `a` and some white space as nothing.
        if host.contains(|c| c == '%' || text::is_space(c)) {
            return None;
        }
        let name = Host::parse(host).ok()?.to_string();
        let as_typed = name == host || !host.bytes().all(|b| b.is_ascii_graphic());
        if !as_typed || !is_host(&name) {
            return None;
        }
        Some(Self(match port {
            Some(port) if port != Self::HTTPS_PORT => format!("{name}:{port}"),
            _ => name,
        }))
    }
}

impl Person {
    /// The longest address of a person: a handle, `@` and a server.
    pub const MAX: usize = Handle::MAX + 1 + Server::MAX;

    /// The person whom somebody named on the server `here`: `anna` or `anna@tilee.example`, either with the `@` in
    /// front that people write before a handle, in any case and with spaces around it.
    pub fn read(typed: &str, here: &Server) -> Option<Self> {
        let typed = text::trim(typed);
        let typed = typed.strip_prefix('@').unwrap_or(typed);
        let (handle, server) = match typed.split_once('@') {
            Some((handle, server)) => (handle, Some(Server::read(server)?).filter(|server| server != here)),
            None => (typed, None),
        };
        Some(Self { handle: handle.to_lowercase().try_into().ok()?, server })
    }
}

impl fmt::Display for Person {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match &self.server {
            Some(server) => write!(f, "{}@{server}", self.handle),
            None => write!(f, "{}", self.handle),
        }
    }
}

impl Tile {
    /// The longest address of a tile: an `@`, a person's address, `/` and a tile's name.
    pub const MAX: usize = 1 + Person::MAX + 1 + TileName::MAX;

    /// The tile that somebody named on the server `here`: `@anna/budget` or `@anna@tilee.example/budget`. The bare name
    /// of a tile of one's own is no address.
    pub fn read(typed: &str, here: &Server) -> Option<Self> {
        let (owner, name) = text::trim(typed).rsplit_once('/')?;
        Some(Self { owner: Person::read(owner.strip_prefix('@').map(|_| owner)?, here)?, name: name.try_into().ok()? })
    }

    /// Whether a text has the form in which a board keeps the address of a tile. More have it than are an address (an
    /// empty part in the server's name, a port that is none), and a board that has one stays what it is: it is a tile that
    /// nobody shares.
    pub fn is_written(text: &str) -> bool {
        let Some((owner, name)) = text.strip_prefix('@').and_then(|address| address.split_once('/')) else { return false };
        let (handle, server) = owner.split_once('@').map_or((owner, None), |(handle, server)| (handle, Some(server)));
        let is_server = |server: &str| {
            let (host, port) = server.split_once(':').map_or((server, None), |(host, port)| (host, Some(port)));
            let is_port = |port: &str| (1..=5).contains(&port.len()) && !port.starts_with('0') && port.bytes().all(|b| b.is_ascii_digit());
            (1..=Server::HOST_MAX).contains(&host.len()) && host.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"_.-".contains(&b)) && port.is_none_or(is_port)
        };
        check_handle(handle).is_ok() && server.is_none_or(is_server) && TileName::try_from(name).is_ok()
    }
}

impl fmt::Display for Tile {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "@{}/{}", self.owner, self.name)
    }
}

const NO_SERVER: Not = Not("the name of a server");

fn check_handle(text: &str) -> Result<(), Not> {
    let is_first = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit();
    let is = text.len() <= Handle::MAX && text.bytes().next().is_some_and(is_first) && text.bytes().all(|b| is_first(b) || b == b'_' || b == b'-');
    if is { Ok(()) } else { Err(Not("a handle")) }
}

fn check_number(text: &str) -> Result<(), Not> {
    let is = text.len() == 15 && !text.starts_with('0') && text.bytes().all(|b| b.is_ascii_digit());
    if is { Ok(()) } else { Err(Not("the number of an account")) }
}

fn check_server(text: &str) -> Result<(), Not> {
    if Server::read(text).is_some_and(|server| *server == *text) { Ok(()) } else { Err(NO_SERVER) }
}

fn check_mail_server(text: &str) -> Result<(), Not> {
    let top = text.rsplit_once('.').map(|(_, top)| top);
    let is = text.len() <= Server::HOST_MAX && text.split('.').all(is_host_label) && top.is_some_and(|top| top.starts_with(|c: char| c.is_ascii_lowercase()));
    if is { Ok(()) } else { Err(Not("the name of a mail server")) }
}

/// Whether a text is one part of a host's name as it is registered: 1 to 63 small letters, digits and hyphens, with no
/// hyphen at either end.
pub(crate) fn is_host_label(text: &str) -> bool {
    let is_part = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-';
    (1..=63).contains(&text.len()) && text.bytes().all(is_part) && !text.starts_with('-') && !text.ends_with('-')
}

fn check_web_host(host: &str) -> Result<(), Not> {
    let (name, port) = host.split_once(':').map_or((host, None), |(name, port)| (name, Some(port)));
    let is_port = |port: &str| (1..=5).contains(&port.len()) && port.bytes().all(|b| b.is_ascii_digit());
    let is_host = name.len() <= Server::HOST_MAX && name.split('.').all(is_host_label) && port.is_none_or(is_port);
    is_host.then_some(()).ok_or(Not("the host of a web address"))
}

/// A port as it is written: from 1 on, with no zeros in front.
fn read_port(text: &str) -> Option<u16> {
    text.starts_with(|c: char| matches!(c, '1'..='9')).then(|| text.parse().ok())?
}

/// Whether a host that a URL has could be a server's: a URL takes a few more, such as `a..b`.
fn is_host(host: &str) -> bool {
    let is_label = |label: &str| (1..=63).contains(&label.len()) && label.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-');
    host.starts_with('[') || host.len() <= Server::HOST_MAX && host.split('.').all(is_label)
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;

    use super::*;

    #[derive(Deserialize)]
    struct Cases {
        own: Server,
        origins: Vec<(String, String)>,
        servers: Vec<(String, Option<String>)>,
        persons: Vec<(String, Option<Named>)>,
        tiles: Vec<(String, Option<NamedTile>)>,
        numbers: Vec<(String, bool)>,
    }

    #[derive(Deserialize)]
    struct Named {
        handle: String,
        server: Option<String>,
    }

    #[derive(Deserialize)]
    struct NamedTile {
        owner: String,
        server: Option<String>,
        widget: String,
    }

    fn cases() -> Cases {
        serde_json::from_str(include_str!("../../../docs/test-vectors/addresses.json")).unwrap()
    }

    #[test]
    fn a_server_has_one_name_however_it_is_typed() {
        for (typed, name) in cases().servers {
            assert_eq!(Server::read(&typed).map(String::from), name, "{typed}");
            assert_eq!(Server::try_from(&*typed).is_ok(), name.as_ref() == Some(&typed), "{typed}");
        }
        for (origin, name) in cases().origins {
            assert_eq!(Server::at(&origin).map(String::from), Ok(name), "{origin}");
        }
        for none in ["", "tilee.example", "https://", "mailto:anna@tilee.example", "https://a..b"] {
            assert_eq!(Server::at(none), Err(NO_SERVER), "{none}");
        }
    }

    #[test]
    fn a_person_of_this_server_has_the_short_address() {
        let Cases { own, persons, .. } = cases();
        for (typed, named) in persons {
            let person = Person::read(&typed, &own);
            let read = person.clone().map(|person| (String::from(person.handle), person.server.map(String::from)));
            assert_eq!(read, named.map(|named| (named.handle, named.server)), "{typed}");
            assert_eq!(person.as_ref().and_then(|person| Person::read(&person.to_string(), &own)), person, "{typed}");
        }
        assert_eq!(Person::read("@Anna@Example.org:4400", &own).unwrap().to_string(), "anna@example.org:4400");
        assert_eq!(Person::read("@Anna@tilee.example", &own).unwrap().to_string(), "anna");
    }

    #[test]
    fn a_tile_is_named_by_its_owner_and_its_name() {
        let Cases { own, tiles, .. } = cases();
        for (typed, named) in tiles {
            let tile = Tile::read(&typed, &own);
            let read = tile.clone().map(|tile| (String::from(tile.owner.handle), tile.owner.server.map(String::from), String::from(tile.name)));
            assert_eq!(read, named.map(|named| (named.owner, named.server, named.widget)), "{typed}");
            if let Some(tile) = tile {
                assert!(Tile::is_written(&tile.to_string()), "{tile}");
                assert_eq!(Tile::read(&tile.to_string(), &own), Some(tile));
            }
        }
        assert_eq!(Tile::read("@Anna@example.org/budget", &own).unwrap().to_string(), "@anna@example.org/budget");
    }

    /// What boards have today stays what it is, though nobody could type it.
    #[test]
    fn a_board_keeps_more_than_is_an_address() {
        for kept in ["@anna/budget", "@a_b-c@tilee.example:443/x", "@anna@_a..b.:99999/budget", "@anna@1.1/0"] {
            assert!(Tile::is_written(kept), "{kept}");
        }
        for not in [
            "budget",
            "@anna",
            "anna/budget",
            " @anna/budget",
            "@Anna/budget",
            "@anna@/budget",
            "@anna@a:/x",
            "@anna@a:0/x",
            "@anna@a:123456/x",
            "@anna@[::1]/x",
            "@anna@a@b/x",
            "@anna/a/b",
            "@anna/a_b",
        ] {
            assert!(!Tile::is_written(not), "{not}");
        }
    }

    #[test]
    fn a_host_of_the_web_can_stand_in_a_policy() {
        let label = "a".repeat(63);
        for host in ["notes.example.org", "example.org:8443", "localhost", "192.0.2.1:80", "a:00080", &format!("{label}.example")] {
            assert_eq!(&*WebHost::try_from(host).unwrap(), host);
        }
        let long = ["a"; 128].join(".");
        for host in [
            "",
            "Notes.example",
            "a..b",
            "-a.example",
            "a-.example",
            "a_b",
            "a:",
            "a:123456",
            "a:b",
            "a:1:2",
            "[::1]",
            "a b",
            "a;b",
            "*.example",
            "example.org.",
            &long,
            &format!("a{label}"),
        ] {
            assert!(WebHost::try_from(host).is_err(), "{host}");
        }
    }

    #[test]
    fn a_mail_server_is_a_registered_name() {
        for good in ["imap.example.org", "a.b1", "mail.xn--p1ai"] {
            assert!(MailServer::try_from(good).is_ok(), "{good}");
        }
        for bad in ["", "localhost", "imap.example.org:993", "*.example.org", "Imap.example.org", "192.168.1.5", "a..org", "a-.org", "a.1b", "imap.example.org."] {
            assert!(MailServer::try_from(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn an_accounts_number_is_15_digits() {
        for (text, is) in cases().numbers {
            assert_eq!(AccountNumber::try_from(text.clone()).is_ok(), is, "{text:?}");
        }
        assert!(serde_json::from_str::<AccountNumber>("482177305591043").is_err());
        assert!(serde_json::from_str::<AccountNumber>(r#""482177305591043""#).is_ok());
    }

    #[test]
    fn a_handle_begins_with_a_letter_or_digit() {
        for handle in ["a", "anna", "0anna", "an-na_1", &"a".repeat(40)] {
            assert!(Handle::try_from(handle).is_ok(), "{handle}");
        }
        for handle in ["", "-anna", "_anna", "Anna", "änna", "an na", "an.na", "anna\n", &"a".repeat(41)] {
            assert_eq!(Handle::try_from(handle).unwrap_err().to_string(), "not a handle", "{handle}");
        }
    }

    #[test]
    fn some_handles_are_the_servers_own() {
        let handles: serde_json::Value = serde_json::from_str(include_str!("../../../docs/test-vectors/handles.json")).unwrap();
        assert_eq!(serde_json::json!(RESERVED_HANDLES), handles["reserved"]);
        let handle = |text: &str| Handle::try_from(text).unwrap();
        for (text, reserved, for_accounts) in
            [("anna", false, true), ("an", true, false), ("admin", true, false), ("support", false, false), ("482177305591043", false, false), ("48217730559104", false, true)]
        {
            assert_eq!((handle(text).is_reserved(), handle(text).is_for_accounts()), (reserved, for_accounts), "{text}");
        }
    }
}
