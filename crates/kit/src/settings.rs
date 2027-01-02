//! What the operator set. The hub does not start with a setting that is wrong, and says which one it is.

use std::collections::HashMap;
use std::fmt;
use std::path::{Path, PathBuf, absolute};
use std::str::FromStr;
use std::time::Duration;

use tilee_rules::hash::Sha256;
use url::{Host, Url};

/// The settings as the environment has them. An area reads its own ones where it is made, and [`Settings`] are those that
/// more than one area needs.
#[derive(Clone, Debug, Default)]
pub struct Env(HashMap<String, String>);

/// Why the hub does not start.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct Wrong(pub String);

impl<K: Into<String>, V: Into<String>> FromIterator<(K, V)> for Env {
    fn from_iter<I: IntoIterator<Item = (K, V)>>(settings: I) -> Self {
        Self(settings.into_iter().map(|(name, value)| (name.into(), value.into())).collect())
    }
}

impl Env {
    /// This process's own.
    #[must_use]
    pub fn of_process() -> Self {
        std::env::vars_os().filter_map(|(name, value)| Some((name.into_string().ok()?, value.into_string().ok()?))).collect()
    }

    /// A setting without the spaces around it; `None` when it is not set, or empty.
    #[must_use]
    pub fn get(&self, name: &str) -> Option<&str> {
        self.0.get(name).map(|value| value.trim()).filter(|value| !value.is_empty())
    }

    /// `on` or `off`.
    pub fn switch(&self, name: &str, otherwise: bool) -> Result<bool, Wrong> {
        let Some(value) = self.get(name) else { return Ok(otherwise) };
        match value.to_ascii_lowercase().as_str() {
            "on" | "1" | "true" => Ok(true),
            "off" | "0" | "false" => Ok(false),
            _ => Err(Wrong(format!("{name} must be \"on\" or \"off\", got \"{value}\""))),
        }
    }

    /// One of these words, in whatever case, or the first of them when it is not set.
    pub fn one_of<T: Copy>(&self, name: &str, words: &[(&str, T)]) -> Result<T, Wrong> {
        let given = self.get(name);
        let found = words.iter().find(|(word, _)| given.is_none_or(|given| given.eq_ignore_ascii_case(word)));
        found.map(|(_, one)| *one).ok_or_else(|| {
            let mut words: Vec<_> = words.iter().map(|(word, _)| format!("\"{word}\"")).collect();
            let last = words.pop().unwrap_or_default();
            Wrong(format!("{name} must be {} or {last}, got \"{}\"", words.join(", "), given.unwrap_or_default()))
        })
    }

    /// A whole number between these two.
    pub fn count(&self, name: &str, least: u64, most: u64, otherwise: u64) -> Result<u64, Wrong> {
        self.whole(name, "a whole number", least, most).map(|count| count.unwrap_or(otherwise))
    }

    /// Megabytes, as bytes.
    pub fn megabytes(&self, name: &str, otherwise: u64) -> Result<u64, Wrong> {
        self.whole(name, "a whole number of megabytes", 1, 1_000_000).map(|megabytes| megabytes.unwrap_or(otherwise) * 1024 * 1024)
    }

    /// Minutes, a week at most.
    pub fn minutes(&self, name: &str, least: u64, otherwise: u64) -> Result<Duration, Wrong> {
        self.whole(name, "a whole number of minutes", least, 10_080).map(|minutes| Duration::from_secs(minutes.unwrap_or(otherwise) * 60))
    }

    fn whole(&self, name: &str, what: &str, least: u64, most: u64) -> Result<Option<u64>, Wrong> {
        let Some(value) = self.get(name) else { return Ok(None) };
        match value.parse() {
            Ok(count) if (least..=most).contains(&count) => Ok(Some(count)),
            _ => Err(Wrong(format!("{name} must be {what} from {least} to {most}, got \"{value}\""))),
        }
    }

    /// A port; 0 is any that is free.
    pub fn port(&self, name: &str, otherwise: u16) -> Result<u16, Wrong> {
        let Some(value) = self.get(name) else { return Ok(otherwise) };
        value.parse().map_err(|_| Wrong(format!("{name} must be a port number, got \"{value}\"")))
    }

    /// Where a server is found by browsers.
    pub fn origin(&self, name: &str) -> Result<Option<Origin>, Wrong> {
        self.get(name).map(|value| value.parse().map_err(|why| Wrong(format!("{name} must {why}, got \"{value}\"")))).transpose()
    }

    /// A folder; one that is not named from the root is in the one the hub was started in.
    pub fn folder(&self, name: &str, otherwise: &str) -> Result<PathBuf, Wrong> {
        let value = Path::new(self.get(name).unwrap_or(otherwise));
        absolute(value).map_err(|error| Wrong(format!("{name} must be a folder, got \"{}\" ({error})", value.display())))
    }

    /// The address of a service that runs beside the hub, without a path, such as `example`. None when there is no such
    /// service.
    pub fn service(&self, name: &str, example: &str) -> Result<Option<Url>, Wrong> {
        let Some(value) = self.get(name) else { return Ok(None) };
        let is_plain = |url: &Url| {
            matches!(url.scheme(), "http" | "https")
                && url.path() == "/"
                && url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none()
        };
        let at = Url::parse(value).ok().filter(is_plain);
        at.map(Some).ok_or_else(|| Wrong(format!("{name} must be an http address without a path, such as {example}; got \"{value}\"")))
    }

    /// The words between the commas.
    pub fn list(&self, name: &str) -> impl Iterator<Item = &str> {
        self.get(name).unwrap_or_default().split(',').map(str::trim).filter(|word| !word.is_empty())
    }
}

/// Where a server is found by browsers, such as `https://tilee.example`: without a path, and without the port when it is
/// the usual one.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Origin(Url);

impl FromStr for Origin {
    type Err = &'static str;

    fn from_str(text: &str) -> Result<Self, Self::Err> {
        let mut url = Url::parse(text).map_err(|_| "be an origin such as http://localhost:4400")?;
        if !matches!(url.scheme(), "http" | "https") {
            return Err("use http or https");
        }
        url.set_path("");
        url.set_query(None);
        url.set_fragment(None);
        url.set_username("").and_then(|()| url.set_password(None)).map_err(|()| "be an origin such as http://localhost:4400")?;
        Ok(Self(url))
    }
}

impl Origin {
    /// This machine, for a hub nobody gave an address.
    fn of_this_machine(port: u16) -> Self {
        format!("http://localhost:{port}").parse().expect("this is an origin")
    }

    #[must_use]
    pub fn as_str(&self) -> &str {
        self.0.as_str().trim_end_matches('/')
    }

    #[must_use]
    pub fn is_https(&self) -> bool {
        self.0.scheme() == "https"
    }

    /// As a request names it: the name, and the port when it is not the usual one.
    #[must_use]
    pub fn host(&self) -> &str {
        self.0.authority()
    }

    /// Its name alone, if it has one and not only an address.
    #[must_use]
    pub fn name(&self) -> Option<&str> {
        match self.0.host() {
            Some(Host::Domain(name)) => Some(name),
            _ => None,
        }
    }

    /// Whether a browser gives a page what it gives to safe ones only: https, or on this machine.
    #[must_use]
    pub fn is_secure(&self) -> bool {
        self.is_https()
            || match self.0.host() {
                Some(Host::Domain(name)) => name == "localhost" || name.ends_with(".localhost"),
                Some(Host::Ipv4(address)) => address.is_loopback(),
                Some(Host::Ipv6(address)) => address.is_loopback(),
                None => false,
            }
    }
}

impl fmt::Display for Origin {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// What more than one area needs to know.
#[derive(Clone, Debug)]
pub struct Settings {
    /// What this Tilee is called.
    pub name: String,
    /// Where its page is.
    pub origin: Origin,
    /// Where its tiles are, which never have the page's origin.
    pub tiles: Origin,
    pub data_dir: PathBuf,
    pub kind: HubKind,
    /// People have boards, and not only the plain chat with the server's own AI.
    pub boards: bool,
    /// People may have pages.
    pub pages: bool,
    /// People may connect a mailbox for their assistant.
    pub mailboxes: bool,
    /// Tiles can be shared with people on other servers.
    pub other_servers: bool,
    /// What the tiles of one account may hold altogether, in bytes.
    pub data_limit: u64,
    /// The handles of those who run the server.
    pub admins: Vec<String>,
    /// The file with the authority of a server at home that signs its own certificates. No device trusts that one by itself.
    pub own_authority: Option<Sha256>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum HubKind {
    /// On a person's own computer: no accounts, and the board is what this folder has.
    Local { workspace: PathBuf },
    /// With accounts, whose workspaces send their boards.
    Server,
}

impl Settings {
    pub fn read(env: &Env) -> Result<Self, Wrong> {
        let place = |name, port_name, port| Ok(env.origin(name)?.unwrap_or(Origin::of_this_machine(env.port(port_name, port)?)));
        let (origin, tiles) = (place("PUBLIC_ORIGIN", "PORT", 4400)?, place("WIDGET_ORIGIN", "WIDGET_PORT", 4401)?);
        if origin == tiles {
            return Err(Wrong("WIDGET_ORIGIN must differ from PUBLIC_ORIGIN: widgets never run on the shell origin".into()));
        }
        let is_server = env.one_of("MODE", &[("local", false), ("server", true)])?;
        let other_servers = is_server && env.switch("SERVERS", false)?;
        // They find this one at its address, and believe it because of that address's certificate.
        if other_servers && !origin.is_https() {
            return Err(Wrong(format!("SERVERS=on needs an https PUBLIC_ORIGIN, which other servers can check; it is {origin}")));
        }
        if other_servers && origin.name().is_none() {
            return Err(Wrong(format!("SERVERS=on needs a PUBLIC_ORIGIN with a name, by which other servers know this one; it is {origin}")));
        }
        Ok(Self {
            name: env.get("APP_NAME").unwrap_or("Tilee").to_owned(),
            origin,
            tiles,
            data_dir: env.folder("DATA_DIR", "data")?,
            kind: if is_server { HubKind::Server } else { HubKind::Local { workspace: env.folder("WORKSPACE_DIR", "dev-workspace")? } },
            boards: !is_server || env.switch("BOARDS", true)?,
            pages: is_server && env.switch("PAGES", false)?,
            mailboxes: is_server && env.switch("MAILBOXES", false)?,
            other_servers,
            data_limit: env.megabytes("DATA_LIMIT_MB", 200)?,
            admins: admins(env)?,
            own_authority: env.get("OWN_AUTHORITY_FILE").map(of_authority).transpose()?,
        })
    }

    /// Where somebody opens this path who comes for the first time, perhaps with a new device. With an authority of its own that
    /// is the page which has the device trust it and leads on (docker/own-authority/page.html). What comes behind the `#` no
    /// browser sends on that way, which is not encrypted.
    #[must_use]
    pub fn first_link(&self, path: &str) -> String {
        if self.own_authority.is_some() { format!("http://{}/#{path}", self.origin.host()) } else { format!("{}{path}", self.origin) }
    }

    #[must_use]
    pub fn is_local(&self) -> bool {
        self.kind != HubKind::Server
    }

    /// Whether the person with this handle is one of those who run the server. A page account never is.
    #[must_use]
    pub fn is_run_by(&self, handle: &str) -> bool {
        self.admins.iter().any(|admin| admin == handle)
    }
}

fn of_authority(file: &str) -> Result<Sha256, Wrong> {
    let read = std::fs::read(file).map_err(|error| Wrong(format!("OWN_AUTHORITY_FILE cannot be read: {file} ({error})")))?;
    Ok(Sha256::of(read))
}

fn admins(env: &Env) -> Result<Vec<String>, Wrong> {
    let is_letter = |byte: u8| byte.is_ascii_lowercase() || byte.is_ascii_digit();
    let is_handle = |text: &str| text.len() <= 40 && text.bytes().next().is_some_and(is_letter) && text.bytes().all(|byte| is_letter(byte) || matches!(byte, b'_' | b'-'));
    let mut admins = Vec::new();
    for name in env.list("ADMINS") {
        let handle = name.to_lowercase();
        if !is_handle(&handle) {
            return Err(Wrong(format!("ADMINS names handles separated by commas, such as ADMINS=ann; \"{name}\" is not a handle")));
        }
        if !admins.contains(&handle) {
            admins.push(handle);
        }
    }
    Ok(admins)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(settings: &[(&str, &str)]) -> Result<Settings, String> {
        Settings::read(&settings.iter().copied().collect()).map_err(|Wrong(why)| why)
    }

    #[test]
    fn a_hub_without_settings_is_a_persons_own() {
        let hub = read(&[]).unwrap();
        assert_eq!((hub.origin.as_str(), hub.tiles.as_str(), hub.name.as_str()), ("http://localhost:4400", "http://localhost:4401", "Tilee"));
        assert!(hub.is_local() && hub.data_dir.is_absolute() && hub.admins.is_empty() && hub.boards);
        let hub = read(&[("MODE", " Server "), ("PORT", "80"), ("PAGES", "on"), ("ADMINS", "ann, Bob,,ann"), ("APP_NAME", "")]).unwrap();
        assert_eq!((hub.origin.as_str(), hub.origin.host(), hub.kind, hub.pages, hub.name.as_str()), ("http://localhost", "localhost", HubKind::Server, true, "Tilee"));
        assert_eq!(hub.admins, ["ann", "bob"]);
        assert!(hub.boards && !read(&[("MODE", "server"), ("BOARDS", "off")]).unwrap().boards && read(&[("BOARDS", "off")]).unwrap().boards);
    }

    #[test]
    fn says_what_is_wrong() {
        for (name, value, why) in [
            ("MODE", "cloud", "MODE must be \"local\" or \"server\", got \"cloud\""),
            ("PORT", "70000", "PORT must be a port number, got \"70000\""),
            ("PUBLIC_ORIGIN", "tilee.example", "PUBLIC_ORIGIN must be an origin such as http://localhost:4400, got \"tilee.example\""),
            ("PUBLIC_ORIGIN", "ftp://tilee.example", "PUBLIC_ORIGIN must use http or https, got \"ftp://tilee.example\""),
            ("PUBLIC_ORIGIN", "http://localhost:4401/", "WIDGET_ORIGIN must differ from PUBLIC_ORIGIN: widgets never run on the shell origin"),
            ("ADMINS", "ann, Ö", "ADMINS names handles separated by commas, such as ADMINS=ann; \"Ö\" is not a handle"),
        ] {
            assert_eq!(read(&[(name, value)]).unwrap_err(), why);
        }
        let env: Env = [("A", "maybe"), ("B", "1.5"), ("C", "0"), ("D", "10081")].into_iter().collect();
        assert_eq!(env.switch("A", false).unwrap_err().0, "A must be \"on\" or \"off\", got \"maybe\"");
        assert_eq!(env.count("B", 0, 1000, 5).unwrap_err().0, "B must be a whole number from 0 to 1000, got \"1.5\"");
        assert_eq!(env.megabytes("C", 5).unwrap_err().0, "C must be a whole number of megabytes from 1 to 1000000, got \"0\"");
        assert_eq!(env.minutes("D", 0, 30).unwrap_err().0, "D must be a whole number of minutes from 0 to 10080, got \"10081\"");
        assert_eq!((env.megabytes("E", 5), env.minutes("E", 0, 30)), (Ok(5 * 1024 * 1024), Ok(Duration::from_secs(1800))));
    }

    #[test]
    fn a_server_that_signs_for_itself_leads_new_devices_past_the_page_for_them() {
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(&file, "its file").unwrap();
        let hub = |more: &[(&str, &str)]| read(&[&[("MODE", "server"), ("PUBLIC_ORIGIN", "https://pc.fritz.box")], more].concat()).unwrap();
        let path = file.path().to_str().unwrap();
        assert_eq!(hub(&[]).first_link("/invite/a"), "https://pc.fritz.box/invite/a");
        let own = hub(&[("OWN_AUTHORITY_FILE", path)]);
        assert_eq!((own.first_link("/invite/a"), own.own_authority), ("http://pc.fritz.box/#/invite/a".to_owned(), Some(Sha256::of("its file"))));
        assert!(read(&[("OWN_AUTHORITY_FILE", "/nowhere")]).unwrap_err().starts_with("OWN_AUTHORITY_FILE cannot be read: /nowhere "));
    }

    #[test]
    fn other_servers_need_a_name_and_a_certificate() {
        let read = |origin| read(&[("MODE", "server"), ("SERVERS", "on"), ("PUBLIC_ORIGIN", origin)]).map(|settings| settings.other_servers);
        assert_eq!(read("https://tilee.example"), Ok(true));
        assert_eq!(read("http://tilee.example").unwrap_err(), "SERVERS=on needs an https PUBLIC_ORIGIN, which other servers can check; it is http://tilee.example");
        assert_eq!(read("https://192.0.2.1").unwrap_err(), "SERVERS=on needs a PUBLIC_ORIGIN with a name, by which other servers know this one; it is https://192.0.2.1");
    }

    #[test]
    fn an_origin_is_a_place_without_a_path() {
        let origin = |text: &str| text.parse::<Origin>().unwrap();
        assert_eq!(origin("HTTPS://Tilee.Example:443/board?x#y").as_str(), "https://tilee.example");
        assert_eq!(origin("https://a:b@tilee.example:8443").host(), "tilee.example:8443");
        let of = |text| (origin(text).name().map(str::to_owned), origin(text).is_secure());
        assert_eq!(of("https://tilee.example"), (Some("tilee.example".into()), true));
        assert_eq!(of("http://tilee.example"), (Some("tilee.example".into()), false));
        assert_eq!(of("http://a.localhost:1"), (Some("a.localhost".into()), true));
        assert_eq!((of("http://127.0.0.1"), of("http://[::1]:4400"), of("http://192.0.2.1")), ((None, true), (None, true), (None, false)));
    }
}
