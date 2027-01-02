//! The computer that the server is on: its memory, its address and its ports, and the networks that it is in already.

use std::net::Ipv4Addr;
use std::str::FromStr;

use tilee_setup::Room;

use crate::program::Program;
use crate::server::{CADDY, Server};
use crate::way::is_name;

/// Where a Linux within a Windows has its drives, each as a folder: Docker Desktop's own, and any other.
pub const DRIVES_OF_DESKTOP: &str = "/run/desktop/mnt/host";
pub const DRIVES: &str = "/mnt";

/// The program with the window starts this one, and tells what Docker cannot know there.
pub struct Computer {
    /// In the network at home.
    address: Option<Ipv4Addr>,
    /// What the router there calls it, if it does.
    pub name: Option<String>,
    /// What the person is called on it.
    pub person: String,
    /// Docker starts with it.
    pub starts_docker: bool,
    /// Docker is in the small Linux that that program made for Tilee on a Windows.
    pub has_own_linux: bool,
}

impl Computer {
    pub fn from_env() -> Self {
        let given = |name: &str| std::env::var(name).unwrap_or_default();
        Self {
            address: given("TILEE_ADDRESS").parse().ok(),
            name: Some(given("TILEE_NAME")).filter(|name| is_name(name)),
            person: given("TILEE_PERSON"),
            starts_docker: !given("TILEE_DOCKER_STARTS").is_empty(),
            has_own_linux: !given("TILEE_OWN_LINUX").is_empty(),
        }
    }

    /// Docker runs in a small machine within this one, whose addresses and ports say nothing.
    pub async fn is_within(&self) -> bool {
        self.has_own_linux || Program::docker(&["info", "--format", "{{.OperatingSystem}}"]).says().await.is_ok_and(|system| system == "Docker Desktop")
    }

    /// Its address in its own network, or on the internet.
    pub async fn address(&self) -> Option<Ipv4Addr> {
        if self.address.is_some() || self.is_within().await {
            return self.address;
        }
        let route = Program::new("ip", &["-4", "route", "get", "1.1.1.1"]).says().await.ok()?;
        route.split_whitespace().skip_while(|word| *word != "src").nth(1)?.parse().ok()
    }

    /// Those of these ports that another program has.
    pub async fn ports_taken(&self, server: &Server, ports: &[u16]) -> Vec<String> {
        let mut taken = vec![];
        if !self.is_within().await && !server.container(CADDY).await.is_some_and(|caddy| caddy.runs()) {
            for port in ports {
                let listens = Program::new("ss", &["--no-header", "--listening", "--tcp", "--numeric", &format!("sport = :{port}")]).says().await;
                if listens.is_ok_and(|listens| !listens.is_empty()) {
                    taken.push(port.to_string());
                }
            }
        }
        taken
    }

    /// A folder of this computer by the path that Docker has for it.
    pub async fn path_for_docker(&self, path: &str) -> String {
        let on_windows = path.split_once(':').filter(|(drive, rest)| drive.len() == 1 && drive.starts_with(|c: char| c.is_ascii_alphabetic()) && rest.starts_with(['/', '\\']));
        match on_windows {
            Some((drive, rest)) if self.is_within().await => {
                let drives = if self.has_own_linux { DRIVES } else { DRIVES_OF_DESKTOP };
                format!("{drives}/{}{}", drive.to_ascii_lowercase(), rest.replace('\\', "/"))
            }
            _ => path.to_owned(),
        }
    }
}

/// Its memory in MB. What is free is said in steps of 100, as it is never the same for long.
pub fn memory() -> Room {
    let all = std::fs::read_to_string("/proc/meminfo").unwrap_or_default();
    let megabytes = |name: &str| all.lines().find_map(|line| line.strip_prefix(name)?.trim().strip_suffix(" kB")?.parse::<u64>().ok()).unwrap_or_default() / 1024;
    Room { free: megabytes("MemAvailable:") / 100 * 100, size: megabytes("MemTotal:") }
}

/// The addresses that a name leads to.
pub async fn addresses_of(name: &str) -> Vec<Ipv4Addr> {
    let found = Program::new("getent", &["ahostsv4", name]).says().await.unwrap_or_default();
    let mut addresses: Vec<_> = found.lines().filter_map(|line| line.split_whitespace().next()?.parse().ok()).collect();
    addresses.sort_unstable();
    addresses.dedup();
    addresses
}

/// Whether anybody on the internet can call it. A provider that has too few addresses gives its customers one of 100.64/10.
pub fn is_public(address: Ipv4Addr) -> bool {
    let is_shared = matches!(address.octets(), [100, 64..=127, ..]);
    let is_for_something_else = address.is_loopback() || address.is_link_local() || address.is_documentation() || address.octets()[0] == 0 || address.octets()[0] >= 224;
    !(is_shared || address.is_private() || is_for_something_else)
}

/// A range of addresses, such as 10.84.0.0/16.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Range {
    first: u32,
    last: u32,
}

impl Range {
    fn new(address: Ipv4Addr, prefix: u32) -> Option<Self> {
        let hosts = u32::MAX.checked_shr(prefix).unwrap_or(0);
        (prefix <= 32).then(|| Self { first: address.to_bits() & !hosts, last: address.to_bits() | hosts })
    }

    fn overlaps(self, other: Self) -> bool {
        self.first <= other.last && other.first <= self.last
    }
}

impl FromStr for Range {
    type Err = ();

    fn from_str(text: &str) -> Result<Self, ()> {
        let (address, prefix) = text.split_once('/').unwrap_or((text, "32"));
        Self::new(address.parse().map_err(drop)?, prefix.parse().map_err(drop)?).ok_or(())
    }
}

/// The first block with this prefix, in the first of these ranges that has one free: this machine's own routes and Docker's
/// other networks have the rest.
pub async fn free_block(prefix: u32, ranges: [&str; 3]) -> Ipv4Addr {
    let ids = Program::docker(&["network", "ls", "--quiet", "--no-trunc"]).says().await.unwrap_or_default();
    let ids: Vec<&str> = ids.lines().collect();
    let networks = Program::docker(&[&["network", "inspect", "-f", "{{range .IPAM.Config}}{{println .Subnet}}{{end}}"], &*ids].concat()).says_all().await;
    let routes = Program::new("ip", &["-4", "route", "show"]).says().await.unwrap_or_default();
    // One that went meanwhile is complained of, which holds no range. A route begins with where it leads, or with a word for its kind before that.
    let taken: Vec<Range> = networks.lines().chain(routes.lines()).filter_map(|line| line.split_whitespace().take(2).find_map(|word| word.parse().ok())).collect();
    first_free(prefix, ranges.map(|range| range.parse().expect("it is one")), &taken)
}

fn first_free(prefix: u32, ranges: [Range; 3], taken: &[Range]) -> Ipv4Addr {
    let blocks = ranges.iter().flat_map(|range| (range.first..=range.last).step_by(1 << (32 - prefix))).filter_map(|first| Range::new(Ipv4Addr::from_bits(first), prefix));
    let free = blocks.into_iter().find(|block| !taken.iter().any(|one| one.overlaps(*block)));
    Ipv4Addr::from_bits(free.unwrap_or(ranges[0]).first)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn this_machine_has_memory() {
        let room = memory();
        assert!(room.size > 0 && room.free <= room.size, "{room:?}");
    }

    #[test]
    fn only_what_the_internet_can_call_is_public() {
        let public = |address: &str| is_public(address.parse().unwrap());
        for address in ["8.8.8.8", "100.63.0.1", "172.32.0.1", "223.255.255.1"] {
            assert!(public(address), "{address}");
        }
        for address in ["0.0.0.0", "10.0.0.7", "100.64.0.1", "127.0.0.1", "169.254.1.1", "172.28.0.1", "192.168.1.20", "203.0.113.10", "255.255.255.255"] {
            assert!(!public(address), "{address}");
        }
    }

    #[test]
    fn a_block_is_free_where_nothing_else_is() {
        let free = |taken: &[&str]| {
            let taken: Vec<Range> = taken.iter().map(|one| one.parse().unwrap()).collect();
            first_free(24, ["10.1.0.0/23", "10.2.0.0/24", "10.3.0.0/16"].map(|range| range.parse().unwrap()), &taken).to_string()
        };
        assert_eq!(free(&[]), "10.1.0.0");
        assert_eq!(free(&["10.1.0.7"]), "10.1.1.0");
        assert_eq!(free(&["10.0.0.0/14", "10.1.0.0/16"]), "10.1.0.0", "all is taken");
        assert_eq!(free(&["10.1.0.0/16", "10.2.0.128/25", "10.3.1.0/24", "10.3.0.0/24"]), "10.3.2.0");
        for no in ["10.1.0.0/33", "fe80::/10", "default", "10.1.0/24"] {
            assert!(no.parse::<Range>().is_err(), "{no}");
        }
        assert_eq!("0.0.0.0/0".parse::<Range>().unwrap(), Range { first: 0, last: u32::MAX });
    }
}
