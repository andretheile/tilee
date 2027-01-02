//! How people get to the server, as its settings say.

use std::net::Ipv4Addr;

use tilee_setup::Way;

use crate::settings::Settings;

/// The part of Tilee that an optional compose file brings: `proxy` for `compose/proxy.yaml`, and for `compose.proxy.yaml`, as
/// it was called until 0.7.1. None for any other file.
pub fn part(file: &str) -> Option<&str> {
    file.strip_prefix("compose/").or_else(|| file.strip_prefix("compose."))?.strip_suffix(".yaml")
}

/// The way that is set up: the compose files say which.
pub fn way(settings: &Settings) -> Way {
    let files = settings.get("COMPOSE_FILE");
    let has = |one| files.split(':').any(|file| part(file) == Some(one));
    if has("tailscale") {
        Way::Tailscale
    } else if has("own-authority") {
        Way::HomeEncrypted
    } else if has("address") {
        Way::Address
    } else if has("proxy") {
        Way::Name
    } else {
        Way::Home
    }
}

/// Where people open it. Where each device has to trust it first, it is not encrypted there, and a page shows how
/// (docker/own-authority/page.html).
pub fn url(settings: &Settings) -> String {
    if way(settings) == Way::HomeEncrypted { format!("http://{}", settings.get("BOARD_HOST")) } else { origin(settings) }
}

/// The origin of the page itself.
pub fn origin(settings: &Settings) -> String {
    if way(settings) == Way::Home { settings.get("PUBLIC_ORIGIN") } else { format!("https://{}", settings.get("BOARD_HOST")) }
}

/// The origin of the tiles.
pub fn tiles_url(settings: &Settings) -> String {
    if way(settings) == Way::Home { settings.get("WIDGET_ORIGIN") } else { format!("https://{}", settings.get("WIDGET_HOST")) }
}

/// The settings that cannot be switched on with this way: other programs and browsers want a name for them, and a certificate
/// that everybody trusts.
pub fn cannot(settings: &Settings) -> Vec<String> {
    let way = way(settings);
    // A browser takes the computer itself for safe.
    let is_at_home = way == Way::Home && !url(settings).starts_with("http://localhost:");
    let is_encrypted_at_home = way == Way::HomeEncrypted;
    let has_no_name = way == Way::Address || is_encrypted_at_home && settings.get("BOARD_HOST").parse::<Ipv4Addr>().is_ok();
    let cannot = [("PASSKEYS", has_no_name || is_at_home), ("MCP", is_at_home || is_encrypted_at_home), ("SERVERS", matches!(way, Way::Address | Way::Home | Way::HomeEncrypted))];
    cannot.into_iter().filter(|(_, cannot)| *cannot).map(|(name, _)| name.to_owned()).collect()
}

/// A name as people type it, without `https://` and what follows it.
pub fn clean_name(typed: &str) -> String {
    let typed = typed.to_lowercase();
    let name = ["https://", "http://"].iter().find_map(|scheme| typed.strip_prefix(scheme)).unwrap_or(&typed);
    let name = name.split(['/', ':']).next().unwrap_or_default();
    name.strip_suffix('.').unwrap_or(name).to_owned()
}

/// Whether it is a name on the internet.
pub fn is_name(text: &str) -> bool {
    let is_label = |label: &str| {
        (1..=63).contains(&label.len())
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
    };
    let last = text.rsplit_once('.').map(|(_, last)| last);
    text.len() <= 253 && text.split('.').all(is_label) && last.is_some_and(|last| last.len() > 1 && last.starts_with(|c: char| c.is_ascii_lowercase()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_is_taken_from_what_people_type() {
        for (typed, name) in [("https://Abc.MyFritz.example/", "abc.myfritz.example"), ("tilee.example.org:8443/x", "tilee.example.org"), ("a.example.org.", "a.example.org")] {
            assert_eq!(clean_name(typed), name);
            assert!(is_name(name), "{name}");
        }
        for no in ["", "tilee", "no name", "a..org", "-a.example.org", "a.b-", "192.168.1.20", "a.b", "ä.example.org", &format!("{}.org", "a".repeat(64))] {
            assert!(!is_name(no), "{no}");
        }
    }

    #[test]
    fn the_compose_files_say_which_way_it_is_and_what_that_cannot() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join(".env");
        let read = |text: &str| {
            std::fs::write(&file, text).unwrap();
            let settings = Settings::read(&file);
            (way(&settings), url(&settings), tiles_url(&settings), cannot(&settings).join(" "))
        };
        let of = |way, url: &str, tiles: &str, cannot: &str| (way, url.to_owned(), tiles.to_owned(), cannot.to_owned());
        let names = "BOARD_HOST=a.example.org\nWIDGET_HOST=a.example.org:8443\n";
        let (url, tiles) = ("https://a.example.org", "https://a.example.org:8443");
        assert_eq!(read(&format!("COMPOSE_FILE=compose.yaml:compose/tailscale.yaml\n{names}")), of(Way::Tailscale, url, tiles, ""));
        assert_eq!(read(&format!("COMPOSE_FILE=compose.yaml:compose/proxy.yaml:compose/one-name.yaml:extra.yaml\n{names}")), of(Way::Name, url, tiles, ""));
        assert_eq!(read(&format!("COMPOSE_FILE=compose.yaml:compose/proxy.yaml:compose/address.yaml\n{names}")), of(Way::Address, url, tiles, "PASSKEYS SERVERS"));
        // As it was called until 0.7.1.
        assert_eq!(read(&format!("COMPOSE_FILE=compose.yaml:compose.tailscale.yaml:compose.mail.yaml\n{names}")), of(Way::Tailscale, url, tiles, ""));
        let encrypted =
            |host| format!("COMPOSE_FILE=compose.yaml:compose/proxy.yaml:compose/one-name.yaml:compose/own-authority.yaml\nBOARD_HOST={host}\nWIDGET_HOST={host}:8443\n");
        assert_eq!(read(&encrypted("pc.fritz.box")), of(Way::HomeEncrypted, "http://pc.fritz.box", "https://pc.fritz.box:8443", "MCP SERVERS"));
        assert_eq!(read(&encrypted("192.168.1.20")), of(Way::HomeEncrypted, "http://192.168.1.20", "https://192.168.1.20:8443", "PASSKEYS MCP SERVERS"));
        let home = |host| format!("PUBLIC_ORIGIN=http://{host}:4400\nWIDGET_ORIGIN=http://{host}:4401\n");
        assert_eq!(read(&home("192.168.1.20")), of(Way::Home, "http://192.168.1.20:4400", "http://192.168.1.20:4401", "PASSKEYS MCP SERVERS"));
        assert_eq!(read(&home("localhost")), of(Way::Home, "http://localhost:4400", "http://localhost:4401", "SERVERS"));
    }
}
