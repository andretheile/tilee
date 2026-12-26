use std::net::{Ipv4Addr, Ipv6Addr};

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// Where a tile's script may go in the home network: one address, or a network such as `192.168.1.0/24`, that lies
/// wholly in the ranges of home networks. Never a name, as whoever answers for it could lead the script anywhere.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(transparent)]
pub struct HomeAddress(String);

#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
#[error(
    "an address of the home network is one IPv4 or IPv6 address, or a network such as 192.168.1.0/24, inside 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16, fc00::/7 or fe80::/10"
)]
pub struct NotAtHome;

/// Private and link-local addresses, each with the length of its prefix.
const V4: [(Ipv4Addr, u32); 4] = [(Ipv4Addr::new(10, 0, 0, 0), 8), (Ipv4Addr::new(172, 16, 0, 0), 12), (Ipv4Addr::new(192, 168, 0, 0), 16), (Ipv4Addr::new(169, 254, 0, 0), 16)];
/// Unique local and link-local ones.
const V6: [(Ipv6Addr, u32); 2] = [(Ipv6Addr::new(0xfc00, 0, 0, 0, 0, 0, 0, 0), 7), (Ipv6Addr::new(0xfe80, 0, 0, 0, 0, 0, 0, 0), 10)];

impl HomeAddress {
    pub fn read(text: &str) -> Result<Self, NotAtHome> {
        let text = text.trim().to_ascii_lowercase();
        let (address, prefix) = match text.split_once('/') {
            Some((address, prefix)) => (address, Some(length(prefix).ok_or(NotAtHome)?)),
            None => (text.as_str(), None),
        };
        let is_at_home = if let Ok(address) = address.parse::<Ipv4Addr>() {
            let prefix = prefix.unwrap_or(32);
            prefix <= 32 && V4.iter().any(|(net, of)| prefix >= *of && (address.to_bits() ^ net.to_bits()) >> (32 - of) == 0)
        } else if let Some(address) = address.parse::<Ipv6Addr>().ok().filter(|_| !address.contains('.')) {
            let prefix = prefix.unwrap_or(128);
            prefix <= 128 && V6.iter().any(|(net, of)| prefix >= *of && (address.to_bits() ^ net.to_bits()) >> (128 - of) == 0)
        } else {
            false
        };
        if is_at_home { Ok(Self(text)) } else { Err(NotAtHome) }
    }
}

/// As people write it, without a sign or a zero in front.
fn length(text: &str) -> Option<u32> {
    let is_plain = text.bytes().all(|byte| byte.is_ascii_digit()) && (text == "0" || !text.starts_with('0'));
    text.parse().ok().filter(|_| is_plain)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_lies_wholly_in_a_home_network() {
        let at_home = "192.168.178.59 10.0.0.1 172.16.4.2 172.31.255.255 169.254.1.1 192.168.0.0/16 10.1.0.0/24 fd00::1 fe80::1 fd12:3456::/64 192.168.1.7/24";
        for text in at_home.split(' ') {
            assert_eq!(HomeAddress::read(text), Ok(HomeAddress(text.to_owned())));
        }
        assert_eq!(HomeAddress::read(" FD00::A "), Ok(HomeAddress("fd00::a".to_owned())));
        let elsewhere = "8.8.8.8 172.32.0.1 192.168.0.0/15 0.0.0.0/0 127.0.0.1 ::1 2001:db8::1 fc00::/6 plug.local example.org 192.168.1.300 10.0.0.1/33 10.0.0.1/08 10.0.0.1/+8 10.0.0.1/ 10.0.0.1/8/8 010.0.0.1 fe80::10.0.0.1 fe80::1/129 fe80::1%eth0 10.0.0";
        for text in elsewhere.split(' ').chain([""]) {
            assert_eq!(HomeAddress::read(text), Err(NotAtHome), "{text}");
        }
    }
}
