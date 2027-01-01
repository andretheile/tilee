//! Which user reaches what, as rules of the kernel's packet filter.
//!
//! Each concern has a table of its own, so that Docker's, with its rules for name lookups, stays as it is. After
//! the start nobody in the container may change one. The database is a Unix socket, which no packet passes.

use std::io::Write as _;
use std::net::IpAddr;
use std::process::{Command, Stdio};

use super::home_rules::{HOME_RANGES, HomeRules, HomeUser, Range};
use super::say;
use super::services::{ACTIONS, FENCED, MAIL, PROJECTS};
use crate::agents::{CLIS, OPENCODE};
use crate::ids::Account;
use crate::refusal::{About as _, Refusal, Result};

const NFT: &str = "/usr/sbin/nft";
/// A project's port at the runner's proxy is this and its number, and that of an action's user is the other and its
/// number. They lie below the range that the kernel gives out for connections that go away from here.
pub const PROXY_FOR_PROJECTS: u16 = 4600;
pub const PROXY_FOR_ACTIONS: u16 = 4610;
/// What is no public address, which the runner checks as well before it hands one to the mail helper.
const CLOSED_V4: &str = "0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.0.0.0/24, 192.0.2.0/24, 192.88.99.0/24, \
     192.168.0.0/16, 198.18.0.0/15, 198.51.100.0/24, 203.0.113.0/24, 224.0.0.0/4, 240.0.0.0/4";
const CLOSED_V6: &str = "::/128, ::1/128, ::ffff:0:0/96, 64:ff9b::/96, 64:ff9b:1::/48, 100::/64, 2001::/23, 2001:db8::/32, 2002::/16, fc00::/7, fe80::/10, \
     fec0::/10, ff00::/8";
/// Where a cloud answers its own servers, with their keys among other things. Most of it is link-local; the others are
/// Azure's and Alibaba's, then Amazon's, Google's and Scaleway's.
const CLOUD_V4: &str = "169.254.0.0/16, 168.63.129.16, 100.100.100.200";
const CLOUD_V6: &str = "fe80::/10, fd00:ec2::/32, fd20:ce::/64, fd00:42::42";
/// What providers and private networks between computers (Tailscale) use. The hub may be there.
const SHARED_V4: &str = "100.64.0.0/10";

struct Table {
    name: &'static str,
    /// What it keeps, for the refusal of a start that could not set it.
    keeps: &'static str,
    chains: Vec<(&'static str, Vec<String>)>,
}

/// The name of the chain that every packet passes that leaves a process here.
const OUT: &str = "output";

/// Sets the filter of a workspace.
pub fn for_a_workspace() -> Result<()> {
    let uids = |names: &[&str]| names.iter().map(|name| Ok(Account::of(name)?.uid)).collect::<Result<Vec<_>>>();
    let runner = Account::of("runner")?.uid;
    let nothing = |uids: Vec<u32>| uids.into_iter().map(|uid| format!("meta skuid {uid} counter reject")).collect::<Vec<_>>();

    // An assistant's commands reach nothing, name lookups included.
    set(Table { name: "board-quiet", keeps: "quiet from the network", chains: vec![(OUT, nothing(uids(&["quiet"])?))] })?;
    set(own_sockets(&uids(&CLIS.map(|cli| cli.user))?))?;

    // Each of these reaches its own port of the runner's proxy, which looks names up for it, and nobody else can stand
    // there in the proxy's place.
    let to_the_proxy = |uids: Vec<u32>, above: u16| {
        let ports: Vec<u16> = (above + 1..).take(uids.len()).collect();
        let mut rules: Vec<String> = uids.iter().zip(&ports).map(|(uid, port)| format!("meta skuid {uid} ip daddr 127.0.0.1 tcp dport {port} accept")).collect();
        rules.extend(nothing(uids));
        rules.push(format!("tcp sport {} ct direction reply meta skuid != {runner} counter drop", one_of(&ports)));
        vec![(OUT, rules)]
    };
    set(Table { name: "board-projects", keeps: "the projects' users to the proxy", chains: to_the_proxy(uids(&PROJECTS)?, PROXY_FOR_PROJECTS) })?;
    set(Table { name: "board-actions", keeps: "the users of actions to the proxy", chains: to_the_proxy(uids(&ACTIONS)?, PROXY_FOR_ACTIONS) })?;

    // The runner looks the name of a mail server up and hands the helper the address that it checked.
    let mail = Account::of(MAIL)?.uid;
    let rules = vec![
        format!("meta skuid {mail} ip daddr != {{ {CLOSED_V4} }} tcp dport 993 accept"),
        format!("meta skuid {mail} ip6 daddr != {{ {CLOSED_V6} }} tcp dport 993 accept"),
        format!("meta skuid {mail} counter reject"),
    ];
    set(Table { name: "board-imap", keeps: "the mail helper to port 993 of public addresses", chains: vec![(OUT, rules)] })?;
    set(Table { name: "board-commands", keeps: "the projects' command users, intake and browser from the network", chains: vec![(OUT, nothing(uids(&FENCED)?))] })?;
    // OpenCode asks the hub itself for the server's own AI.
    let with_the_hub = [runner, Account::of(OPENCODE.user)?.uid];
    set(internal(&with_the_hub, &name_servers()))
}

/// Nobody reaches the services that a cloud has for its servers, whatever the computer's own firewall lets through.
/// A name server may be one of them: then it answers for names alone.
///
/// Root is left out, which no process is after the start: Docker asks the computer's name servers from in here, as root.
fn internal(with_the_hub: &[u32], name_servers: &[IpAddr]) -> Table {
    let mut rules = to_name_servers("!= 0", name_servers);
    rules.push(format!("meta skuid != 0 ip daddr {{ {CLOUD_V4} }} counter reject"));
    rules.push(format!("meta skuid != 0 ip6 daddr {{ {CLOUD_V6} }} counter reject"));
    rules.push(format!("meta skuid != {} ip daddr {SHARED_V4} counter reject", one_of(&[&[0], with_the_hub].concat())));
    Table { name: "board-internal", keeps: "everybody from the computer's internal services", chains: vec![(OUT, rules)] }
}

/// The rules by which a user (as the filter names one) may look names up at these.
fn to_name_servers(user: &str, servers: &[IpAddr]) -> Vec<String> {
    let of = |family: &str, is_v6: bool| {
        let servers: Vec<_> = servers.iter().filter(|server| server.is_ipv6() == is_v6).collect();
        (!servers.is_empty()).then(|| format!("meta skuid {user} {family} daddr {} meta l4proto {{ tcp, udp }} th dport 53 accept", one_of(&servers)))
    };
    [of("ip", false), of("ip6", true)].into_iter().flatten().collect()
}

/// A socket of a CLI's user answers that user alone, such as the server that some CLIs run for themselves.
///
/// The first packet of a connection from in here is marked with the user who opened it, and what a CLI's socket
/// answers on a connection with another mark, or with none (from outside), is dropped. That needs no port, and
/// holds for every address of the container.
///
/// `meta skuid` knows only packets that leave with the file of a socket. A kernel whose queue for a listener is
/// full answers with a cookie from no socket at all, by which anybody could complete a connection. So such an
/// answer is dropped, whoever listens; the listener then takes nobody new until its queue has room.
fn own_sockets(clis: &[u32]) -> Table {
    let mut rules = vec!["meta l4proto tcp ct state new ct direction original ct mark set meta skuid".to_owned()];
    rules.extend(clis.iter().map(|uid| format!("meta l4proto tcp ct direction reply meta skuid {uid} ct mark != {uid} counter drop")));
    rules.push("tcp flags & (syn | ack) == syn | ack jump socketless".to_owned());
    let socketless = vec!["meta skuid >= 0 return".to_owned(), "counter drop".to_owned()];
    Table { name: "board-cli", keeps: "the CLIs' own sockets to themselves", chains: vec![("socketless", socketless), (OUT, rules)] }
}

/// Sets the filter of a connector: a tile's user reaches exactly the addresses of its places, and no name lookup;
/// also a user that has no tile now. `work` fetches packages for the tiles: it reaches what the computer does,
/// but nothing in the home, and the name servers wherever they are.
pub fn for_a_connector(rules: &HomeRules) -> Result<()> {
    let homes = HomeUser::ALL.iter().map(|user| Ok(Account::of(user.name())?.uid)).collect::<Result<Vec<_>>>()?;
    set(home(rules, &homes, Account::of("work")?.uid, &name_servers()))?;
    say("home-rules", &[("tiles", &rules)]);
    Ok(())
}

fn home(rules: &HomeRules, homes: &[u32], work: u32, name_servers: &[IpAddr]) -> Table {
    let families = [("ip", false), ("ip6", true)];
    let mut lines = Vec::new();
    for tile in rules.tiles() {
        for (family, is_v6) in families {
            let reached = Range::without_inner(tile.reaches.ranges().filter(|range| range.is_v6() == is_v6));
            if !reached.is_empty() {
                lines.push(format!("meta skuid {} {family} daddr {} accept", homes[tile.user as usize], one_of(&reached)));
            }
        }
    }
    lines.push(format!("meta skuid {} counter reject", one_of(homes)));
    lines.extend(to_name_servers(&work.to_string(), name_servers));
    for (family, is_v6) in families {
        let ranges: Vec<_> = HOME_RANGES.iter().filter(|range| range.is_v6() == is_v6).collect();
        lines.push(format!("meta skuid {work} {family} daddr {} counter reject", one_of(&ranges)));
    }
    Table { name: "board-home", keeps: "each tile to its own places at home", chains: vec![(OUT, lines)] }
}

fn name_servers() -> Vec<IpAddr> {
    let text = std::fs::read_to_string("/etc/resolv.conf").unwrap_or_default();
    let mut servers: Vec<IpAddr> = text.lines().filter_map(|line| line.trim().strip_prefix("nameserver")?.split_whitespace().next()?.split('%').next()?.parse().ok()).collect();
    servers.sort_unstable();
    servers.dedup();
    servers
}

/// A set of the filter's.
fn one_of(items: &[impl ToString]) -> String {
    format!("{{ {} }}", items.iter().map(ToString::to_string).collect::<Vec<_>>().join(", "))
}

impl Table {
    fn text(&self) -> String {
        let name = self.name;
        // Adding it first makes the flush right whether it is there or not.
        let mut text = format!("add table inet {name}\nflush table inet {name}\ntable inet {name} {{\n");
        for (chain, rules) in &self.chains {
            text += &format!("  chain {chain} {{\n");
            if *chain == OUT {
                text += "    type filter hook output priority filter; policy accept;\n";
            }
            rules.iter().for_each(|rule| text += &format!("    {rule}\n"));
            text += "  }\n";
        }
        text + "}\n"
    }
}

/// Puts a table in its place, and looks that the kernel has it.
fn set(table: Table) -> Result<()> {
    let (name, keeps) = (table.name, table.keeps);
    let text = table.text();
    nft(&["-f", "-"], &text).map_err(|refusal| {
        let needs = "the container needs NET_ADMIN, and the computer's kernel nf_tables, nf_conntrack, nft_ct, nft_reject and nft_reject_inet";
        Refusal::new("EPERM", format!("could not set the packet filter that keeps {keeps} ({refusal}); {needs}."))
    })?;
    let listed = nft(&["--numeric", "list", "table", "inet", name], "")?;
    if tally(&listed) != tally(&text) {
        return Err(Refusal::new("EPERM", format!("the packet filter that keeps {keeps} is not in place.")));
    }
    say("packet-filter", &[("table", &name)]);
    Ok(())
}

/// How often a filter's text names each user and says each thing that is done with a packet. The kernel's own
/// text has the same rules with other spaces, and with what it has counted.
fn tally(text: &str) -> Vec<&str> {
    let words: Vec<&str> = text.split(|c: char| c.is_whitespace() || matches!(c, ';' | ',')).filter(|word| !word.is_empty()).collect();
    let mut tally: Vec<&str> = words.iter().copied().filter(|word| ["accept", "reject", "drop", "jump", "return", "daddr", "mark"].contains(word)).collect();
    tally.extend(words.windows(2).filter(|pair| pair[0] == "skuid").map(|pair| pair[1]));
    tally.sort_unstable();
    tally
}

fn nft(args: &[&str], input: &str) -> Result<String> {
    let mut child = Command::new(NFT).args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().about(NFT)?;
    if let Some(mut stdin) = child.stdin.take() {
        // What it did not read it complains about itself.
        let _ = stdin.write_all(input.as_bytes());
    }
    let done = child.wait_with_output()?;
    if !done.status.success() {
        return Err(Refusal::new("EIO", String::from_utf8_lossy(&done.stderr).trim().chars().take(300).collect::<String>()));
    }
    Ok(String::from_utf8_lossy(&done.stdout).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tile_at_home_reaches_its_places_and_work_none() {
        let rules = br#"{"version":1,"tiles":[{"widget":"lamps","user":"home2","reaches":{"bridge":"192.168.1.20","all":"192.168.1.0/24","six":"fd00::1"}},{"widget":"empty","user":"home1","reaches":{}}]}"#;
        let table = home(&HomeRules::read(rules).unwrap(), &[1401, 1402, 1403, 1404], 1006, &["127.0.0.11".parse().unwrap()]);
        assert_eq!(
            table.chains[0].1,
            [
                "meta skuid 1402 ip daddr { 192.168.1.0/24 } accept",
                "meta skuid 1402 ip6 daddr { fd00::1 } accept",
                "meta skuid { 1401, 1402, 1403, 1404 } counter reject",
                "meta skuid 1006 ip daddr { 127.0.0.11 } meta l4proto { tcp, udp } th dport 53 accept",
                "meta skuid 1006 ip daddr { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16 } counter reject",
                "meta skuid 1006 ip6 daddr { fc00::/7, fe80::/10 } counter reject",
            ]
        );
    }

    #[test]
    fn a_clouds_own_services_answer_nobody_but_for_names() {
        let servers = ["169.254.169.254".parse().unwrap(), "fd00:ec2::253".parse().unwrap()];
        assert_eq!(
            internal(&[1001, 1012], &servers).chains[0].1,
            [
                "meta skuid != 0 ip daddr { 169.254.169.254 } meta l4proto { tcp, udp } th dport 53 accept",
                "meta skuid != 0 ip6 daddr { fd00:ec2::253 } meta l4proto { tcp, udp } th dport 53 accept",
                "meta skuid != 0 ip daddr { 169.254.0.0/16, 168.63.129.16, 100.100.100.200 } counter reject",
                "meta skuid != 0 ip6 daddr { fe80::/10, fd00:ec2::/32, fd20:ce::/64, fd00:42::42 } counter reject",
                "meta skuid != { 0, 1001, 1012 } ip daddr 100.64.0.0/10 counter reject",
            ]
        );
    }

    #[test]
    fn a_filter_that_lacks_a_rule_is_not_the_one_that_was_set() {
        let text = own_sockets(&[1002, 1003]).text();
        let listed = "table inet board-cli {\n\tchain socketless {\n\t\tmeta skuid >= 0 return\n\t\tcounter packets 0 bytes 0 drop\n\t}\n\n\tchain output {\n\t\ttype filter hook output priority filter; policy accept;\n\t\t\
             meta l4proto 6 ct state 0x8 ct direction original ct mark set meta skuid\n\t\tmeta l4proto 6 ct direction reply meta skuid 1002 ct mark != 0x000003ea counter packets 3 bytes 9 drop\n\t\t\
             meta l4proto 6 ct direction reply meta skuid 1003 ct mark != 0x000003eb counter packets 0 bytes 0 drop\n\t\ttcp flags & (syn | ack) == syn | ack jump socketless\n\t}\n}\n";
        assert_eq!(tally(listed), tally(&text));
        assert_ne!(tally(&listed.replace("1003", "1004")), tally(&text));
        assert_ne!(tally(&listed.replace("jump socketless", "")), tally(&text));
        assert_ne!(tally(&listed.replace("9 drop", "9 accept")), tally(&text));
    }
}
