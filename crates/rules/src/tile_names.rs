//! What things of a board may be called: tiles, somebody else's tiles, and what a tile's `widget.json`
//! names. Such a name stands in paths, addresses and commands, so every part of Tilee holds to these rules
//! before it uses one.

/// Whether a text is a tile's name, `widgets/<name>/` in a workspace; also a folder's key, a site's name and
/// that of a source that publishes: small letters, digits and `-`, not first a `-`, at most 40.
pub fn is_tile(name: &str) -> bool {
    word(name, 40, |c| letter(c) || digit(c), |c| c == b'-')
}

/// Somebody else's tile, as `board.json` names it: `@<owner>/<tile>`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Reference<'a> {
    /// A handle, with the server behind it for somebody on another one (`alex@tilee.example.org`).
    pub owner: &'a str,
    pub tile: &'a str,
}

impl<'a> Reference<'a> {
    pub fn read(text: &'a str) -> Option<Self> {
        let (owner, tile) = text.strip_prefix('@')?.split_once('/')?;
        (is_owner(owner) && is_tile(tile)).then_some(Self { owner, tile })
    }
}

/// Whether a text names a tile's owner in a reference: a handle, and `@` with a server and its port when it is
/// not on this one.
pub fn is_owner(text: &str) -> bool {
    let (handle, server) = text.split_once('@').map_or((text, None), |(handle, server)| (handle, Some(server)));
    word(handle, 40, |c| letter(c) || digit(c), |c| matches!(c, b'_' | b'-')) && server.is_none_or(is_server)
}

fn is_server(text: &str) -> bool {
    let (host, port) = text.split_once(':').map_or((text, None), |(host, port)| (host, Some(port)));
    let host_char = |c| letter(c) || digit(c) || matches!(c, b'_' | b'.' | b'-');
    word(host, 253, host_char, |_| false) && port.is_none_or(|port| word(port, 5, digit, |_| false) && !port.starts_with('0'))
}

/// Whether a text is the name of a connector of an account, which `runsAt` names.
pub fn is_connector(name: &str) -> bool {
    word(name, 40, letter, |c| digit(c) || c == b'-')
}

/// Whether a text is a job's name in `jobs`.
pub fn is_job(name: &str) -> bool {
    is_connector(name)
}

/// Whether a text is a query's name in `queries`.
pub fn is_query(name: &str) -> bool {
    word(name, 40, letter, |c| digit(c) || c == b'_')
}

/// Whether a text is the name of a place in `reaches`.
pub fn is_reach(name: &str) -> bool {
    word(name, 24, letter, |c| digit(c) || c == b'_')
}

/// Whether a text is the id of a step in `setup`.
pub fn is_step(id: &str) -> bool {
    word(id, 24, letter, |c| digit(c) || c == b'-')
}

/// `<base>-<n>` for the n-th tile of a name, cut so that it is a tile's name still; the first has the name
/// itself.
pub fn numbered(base: &str, n: u32) -> Option<String> {
    if n == 1 {
        return Some(base.to_owned());
    }
    let suffix = format!("-{n}");
    let base = base.get(..40 - suffix.len()).unwrap_or(base).trim_end_matches('-');
    Some(format!("{base}{suffix}")).filter(|name| is_tile(name))
}

fn letter(c: u8) -> bool {
    c.is_ascii_lowercase()
}

fn digit(c: u8) -> bool {
    c.is_ascii_digit()
}

/// Whether a text is one word of at most `max` characters: `start` is what it may start with, and `more` what
/// may come after that besides.
fn word(text: &str, max: usize, start: impl Fn(u8) -> bool, more: impl Fn(u8) -> bool) -> bool {
    text.len() <= max && text.bytes().next().is_some_and(&start) && text.bytes().all(|c| start(c) || more(c))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tile_has_a_plain_name() {
        let longest = "a".repeat(40);
        for name in ["a", "7", "to-do", "0-", &longest] {
            assert!(is_tile(name), "{name}");
        }
        let too_long = "a".repeat(41);
        for name in ["", "-a", "A", "to_do", "to do", "tö", "a/b", "..", "a\n", &too_long] {
            assert!(!is_tile(name), "{name:?}");
        }
    }

    #[test]
    fn names_in_a_manifest_start_with_a_letter() {
        assert!(is_connector("home-2") && is_job("home-2") && is_query("by_week") && is_reach("plug_1") && is_step("sign-in"));
        assert!(!is_connector("2home") && !is_job("a_b") && !is_query("a-b") && !is_reach("_a") && !is_step("Sign"));
        assert!(!is_reach(&"a".repeat(25)) && !is_step(&"a".repeat(25)));
    }

    #[test]
    fn a_reference_names_whose_tile_it_is() {
        let read = |text| Reference::read(text).map(|found| (found.owner, found.tile));
        assert_eq!(read("@alex/shopping"), Some(("alex", "shopping")));
        assert_eq!(read("@alex_2@tilee.example.org:8443/shopping"), Some(("alex_2@tilee.example.org:8443", "shopping")));
        for text in [
            "alex/shopping",
            "@alex",
            "@/shopping",
            "@alex/",
            "@alex/a/b",
            "@Alex/a",
            "@alex@/a",
            "@alex@host:/a",
            "@alex@host:0/a",
            "@alex@host:123456/a",
            "@alex@a@b/a",
            "@_alex/a",
        ] {
            assert_eq!(read(text), None, "{text}");
        }
    }

    #[test]
    fn the_next_of_a_name_is_a_name_too() {
        assert_eq!(numbered("todo", 1).unwrap(), "todo");
        assert_eq!(numbered("todo", 2).unwrap(), "todo-2");
        assert_eq!(numbered(&"a".repeat(40), 12).unwrap(), format!("{}-12", "a".repeat(37)));
        assert_eq!(numbered(&format!("{}--a", "a".repeat(37)), 2).unwrap(), format!("{}-2", "a".repeat(37)));
        assert_eq!(numbered("Ä", 2), None);
    }
}
