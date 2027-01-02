//! What the runner is told by its environment.

use std::collections::{BTreeMap, HashMap};
use std::ffi::OsString;
use std::net::{Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};

use tilee_net::{Lookup, Net, NotAnAuthority, Parts, Url};
use tilee_rules::projects::Host;
use tilee_workspace::projects::Kind;

/// Where the image has what a new workspace starts from.
const TEMPLATE: &str = "/opt/board/workspace-template";
/// What stands in for a host out there is found at this address of the network's own, in [`StandIns::net`].
const OUT_THERE: Ipv4Addr = Ipv4Addr::new(93, 184, 216, 34);
/// The hosts from which an environment is installed.
const PYPI: [&str; 2] = ["pypi.org", "files.pythonhosted.org"];
const NPM: [&str; 2] = ["registry.npmjs.org", "registry.yarnpkg.com"];
/// What is for the runner alone. Nothing that it starts gets these.
const OWN: [&str; 8] = ["BOARD_TOKEN", "BOARD_ALLOWANCE", "BOARD_HUB_PLAIN_HTTP_HOST", TOGETHER, FOR_PROJECTS, FOR_MAIL, FOR_PROGRAMS, FOR_INTERNET];
const FOR_PROJECTS: &str = "BOARD_PROJECTS_TEST_";
const FOR_MAIL: &str = "BOARD_MAIL_TEST_";
const FOR_PROGRAMS: &str = "BOARD_PROGRAMS_TEST_";
const FOR_INTERNET: &str = "BOARD_INTERNET_TEST_";
/// Set by the tests from outside alone: the runner starts everything as itself. No image, compose file or command that is
/// published sets it.
pub const TOGETHER: &str = "BOARD_UNSEPARATED_FOR_TESTS";

/// It has no `Debug`, as the token is among them.
pub struct Settings {
    /// The hub's address, without a slash at its end.
    pub hub: String,
    /// The token of the workspace. It never leaves this process but for the hub.
    pub token: String,
    /// The workspace's repository.
    pub repository: PathBuf,
    /// What a new workspace's repository starts from.
    pub template: PathBuf,
    /// The room that its files and its database may take together, as the administrator wrote it.
    pub allowance: Option<String>,
    /// The runner's own home, which nobody else can enter.
    pub home: PathBuf,
    pub projects: StandIns,
    pub mail: StandIns,
    pub programs: StandIns,
    pub internet: StandIns,
    /// What the programs that it starts get of its environment.
    pub passed_on: BTreeMap<String, String>,
}

/// What stands in for the hosts that projects reach, for mail servers, for where the programs of agents come from, or for the
/// places by which the runner sees that there is an internet, in the tests from outside. Only whoever starts the container can set it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct StandIns {
    /// Hosts, and where each is found.
    hosts: BTreeMap<String, SocketAddr>,
    /// The file with the certificate of whoever signed theirs.
    pub authority: Option<String>,
    /// The address of the index of Python's packages.
    pub index: Option<String>,
}

impl StandIns {
    /// Those in the settings whose names begin so.
    fn read(env: &Env, names: &str) -> Self {
        let text = |name: &str| env.get(&format!("{names}{name}")).map(str::to_owned);
        let hosts = text("HOSTS").unwrap_or_default();
        let hosts = hosts.split(',').filter_map(|entry| {
            let (host, at) = entry.trim().split_once('=')?;
            Some((host.to_owned(), at.parse().ok()?))
        });
        Self { hosts: hosts.collect(), authority: text("CA"), index: text("PYPI") }
    }

    #[cfg(test)]
    pub fn of(host: &str, at: SocketAddr) -> Self {
        Self { hosts: [(host.to_owned(), at)].into(), ..Self::default() }
    }

    pub fn are_any(&self) -> bool {
        *self != Self::default()
    }

    /// The way out, on which they are found.
    pub fn net(&self) -> Result<Net, NotAnAuthority> {
        self.net_that_trusts(Vec::new())
    }

    /// The same for whoever speaks TLS with them itself.
    pub fn net_over_tls(&self) -> Result<Net, NotAnAuthority> {
        self.net_that_trusts(self.authority.iter().map(|file| std::fs::read(file).unwrap_or_default()).collect())
    }

    fn net_that_trusts(&self, authorities: Vec<Vec<u8>>) -> Result<Net, NotAnAuthority> {
        if self.hosts.is_empty() {
            return Net::new(Parts { authorities, ..Parts::default() });
        }
        // Each host has an address there that nobody asks for, for which the stand-in answers.
        let numbered = || self.hosts.iter().zip(1..).map(|((host, at), port)| (host.clone(), SocketAddr::from((OUT_THERE, port)), *at));
        let found: HashMap<_, _> = numbered().map(|(host, there, _)| (host, there)).collect();
        let lookup = Lookup::new(move |host, port| {
            let there = found.get(&host).copied();
            async move {
                match there {
                    Some(there) => Ok(vec![there]),
                    None => Ok(tokio::net::lookup_host((host, port)).await?.collect()),
                }
            }
        });
        Net::new(Parts { lookup, stands: numbered().map(|(_, there, at)| (there, at)).collect(), authorities, ..Parts::default() })
    }

    /// The hosts from which an environment of this kind is installed.
    pub fn index_hosts(&self, kind: Kind) -> Vec<Host> {
        let own = self.index.as_deref().filter(|_| kind == Kind::Python).and_then(|index| Url::parse(index).ok()?.host_str().map(str::to_owned));
        let hosts = own.map_or_else(|| if kind == Kind::Python { PYPI } else { NPM }.map(str::to_owned).to_vec(), |own| vec![own]);
        hosts.into_iter().filter_map(|host| Host::try_from(host).ok()).collect()
    }
}

/// Why the runner does not start, for whoever set it up.
#[derive(Debug, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct Wrong(String);

/// The names and values of an environment that are text.
pub struct Env(HashMap<String, String>);

impl Env {
    pub fn of(variables: impl IntoIterator<Item = (OsString, OsString)>) -> Self {
        Self(variables.into_iter().filter_map(|(name, value)| Some((name.into_string().ok()?, value.into_string().ok()?))).collect())
    }

    /// A setting without the spaces around it; `None` when it is not set, or empty.
    pub fn get(&self, name: &str) -> Option<&str> {
        self.0.get(name).map(|value| value.trim()).filter(|value| !value.is_empty())
    }

    /// All but what is the runner's own, and what holds the token under whatever name.
    fn passed_on(&self, token: &str) -> BTreeMap<String, String> {
        let is_own = |name: &str, value: &str| OWN.iter().any(|own| name.starts_with(own)) || value.contains(token);
        self.0.iter().filter(|(name, value)| !is_own(name, value)).map(|(name, value)| (name.clone(), value.clone())).collect()
    }
}

impl Settings {
    /// `token`: the file that the token is in. Without one, as in tests, the environment has it.
    pub fn read(env: &Env, token: Option<&Path>) -> Result<Self, Wrong> {
        let hub = env.get("BOARD_HUB_URL").ok_or_else(|| wrong("BOARD_HUB_URL is not set; it is the hub address as seen from this container, such as http://hub:4400"))?;
        check_address(hub, env.get("BOARD_HUB_PLAIN_HTTP_HOST"))?;
        let token = match token {
            Some(file) => {
                let shown = file.display();
                let text =
                    std::fs::read_to_string(file).map_err(|error| wrong(format!("the workspace token cannot be read from {shown} ({error}); scripts/add-workspace writes it")))?;
                Some(text.trim().to_owned()).filter(|token| !token.is_empty()).ok_or_else(|| wrong(format!("{shown} holds no workspace token; scripts/add-workspace writes it")))?
            }
            None => env.get("BOARD_TOKEN").ok_or_else(|| wrong("BOARD_TOKEN is not set; scripts/add-workspace passes the workspace token to the container"))?.to_owned(),
        };
        let folder = |name, otherwise: &str| {
            let given = PathBuf::from(env.get(name).unwrap_or(otherwise));
            std::path::absolute(&given).unwrap_or(given)
        };
        Ok(Self {
            hub: hub.trim_end_matches('/').to_owned(),
            projects: StandIns::read(env, FOR_PROJECTS),
            mail: StandIns::read(env, FOR_MAIL),
            programs: StandIns::read(env, FOR_PROGRAMS),
            internet: StandIns::read(env, FOR_INTERNET),
            passed_on: env.passed_on(&token),
            allowance: env.get("BOARD_ALLOWANCE").map(str::to_owned),
            token,
            repository: folder("WORKSPACE_DIR", tilee_workspace::repo::REPO),
            template: folder("BOARD_TEMPLATE_DIR", TEMPLATE),
            home: folder("HOME", "/home/runner"),
        })
    }
}

fn wrong(what: impl Into<String>) -> Wrong {
    Wrong(what.into())
}

/// The hub's address. The token goes there with every request, so it is HTTPS but for this computer itself and the
/// one host that the server's scripts name as the hub on a workspace's network.
fn check_address(address: &str, named: Option<&str>) -> Result<(), Wrong> {
    let url = Url::parse(address).map_err(|_| wrong(format!("BOARD_HUB_URL is not a URL: \"{address}\"")))?;
    match (url.scheme(), url.host_str()) {
        ("https", Some(_)) => Ok(()),
        ("http", Some(host)) if is_plain_allowed(host, named) => Ok(()),
        ("http", Some(host)) => Err(wrong(format!(
            "BOARD_HUB_URL must use https for {host}: the workspace token would go over the network unencrypted. http:// is only for this computer itself \
             (localhost, 127.0.0.1, ::1, host.docker.internal) and for the hub's name that the server's scripts declare (BOARD_HUB_PLAIN_HTTP_HOST, which \
             scripts/add-workspace sets)"
        ))),
        _ => Err(wrong(format!("BOARD_HUB_URL must use http or https: \"{address}\""))),
    }
}

/// Nothing is guessed from the form of a name: one without a dot may lead to any machine of the home's network.
fn is_plain_allowed(host: &str, named: Option<&str>) -> bool {
    let plain = |host: &str| host.strip_suffix('.').unwrap_or(host).to_ascii_lowercase();
    let host = plain(host);
    let is_this_computer = host.trim_matches(['[', ']']).parse().is_ok_and(|address: std::net::IpAddr| address.is_loopback());
    is_this_computer || matches!(host.as_str(), "localhost" | "host.docker.internal") || named.is_some_and(|named| plain(named) == host)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(settings: &[(&str, &str)]) -> Env {
        Env::of(settings.iter().map(|(name, value)| (name.into(), value.into())))
    }

    #[test]
    fn plain_http_is_for_this_computer_and_the_named_host() {
        for address in
            ["http://localhost:4400", "http://127.0.0.1", "http://127.9.0.1:1/", "http://[::1]:4400", "http://host.docker.internal", "http://LOCALHOST.", "https://board.example"]
        {
            assert_eq!(check_address(address, None), Ok(()), "{address}");
        }
        assert_eq!(check_address("http://hub:4400", Some(" Hub.".trim())), Ok(()));
        for address in ["http://hub:4400", "http://board.example", "http://10.0.0.1", "http://localhost.example", "http://[::2]"] {
            assert!(check_address(address, Some("other")).unwrap_err().0.starts_with("BOARD_HUB_URL must use https for "), "{address}");
        }
        for address in ["ftp://x", "hub:4400", "file:///x"] {
            assert!(check_address(address, None).is_err(), "{address}");
        }
        assert_eq!(check_address("hub", None).unwrap_err().0, "BOARD_HUB_URL is not a URL: \"hub\"");
    }

    #[test]
    fn the_token_is_in_its_file_or_in_the_environment() {
        let there = env(&[("BOARD_HUB_URL", " http://localhost:4400// "), ("BOARD_TOKEN", " bw_1 "), ("WORKSPACE_DIR", "/w/"), ("HOME", "/h")]);
        let read = Settings::read(&there, None).unwrap();
        assert_eq!((read.hub.as_str(), read.token.as_str(), read.repository.as_path(), read.home.as_path()), ("http://localhost:4400", "bw_1", Path::new("/w"), Path::new("/h")));
        assert_eq!(read.template, Path::new(TEMPLATE));
        assert_eq!(read.passed_on.keys().collect::<Vec<_>>(), ["BOARD_HUB_URL", "HOME", "WORKSPACE_DIR"]);

        let file = tempfile::NamedTempFile::new().unwrap();
        assert!(Settings::read(&there, Some(file.path())).err().unwrap().0.contains("holds no workspace token"));
        std::fs::write(file.path(), "bw_2\n").unwrap();
        assert_eq!(Settings::read(&there, Some(file.path())).unwrap().token, "bw_2");
        assert!(Settings::read(&there, Some(Path::new("/nothing/here"))).err().unwrap().0.starts_with("the workspace token cannot be read from /nothing/here"));

        assert!(Settings::read(&env(&[]), None).err().unwrap().0.starts_with("BOARD_HUB_URL is not set"));
        assert!(Settings::read(&env(&[("BOARD_HUB_URL", "http://localhost"), ("BOARD_TOKEN", " ")]), None).err().unwrap().0.starts_with("BOARD_TOKEN is not set"));
    }
}
