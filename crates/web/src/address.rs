//! Whose address a request comes from, where proxies stand before the hub.

use std::fmt;
use std::net::IpAddr;

use axum::http::{HeaderMap, HeaderName};
use tilee_kit::clients::Client;
use tilee_kit::settings::{Env, Wrong};

/// The proxies whose word is taken for who asked them. Workspaces reach the hub without one, so what a request says of
/// itself must never decide it: only the address of its connection does, or what one of these says.
#[derive(Clone, Debug, Default)]
pub(crate) struct Proxies {
    trusted: Vec<Range>,
    /// Where the one in front says the visitor's own address, for a chain in which `X-Forwarded-For` lacks it (behind
    /// Cloudflare it is `CF-Connecting-IP`).
    header: Option<HeaderName>,
}

/// The addresses that begin with the same bits.
#[derive(Clone, Copy, Debug)]
struct Range {
    first: IpAddr,
    bits: u8,
}

impl fmt::Display for Range {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let one = if self.first.is_ipv4() { 32 } else { 128 };
        if self.bits == one { write!(f, "{}", self.first) } else { write!(f, "{}/{}", self.first, self.bits) }
    }
}

impl Range {
    fn read(text: &str) -> Option<Self> {
        let (address, bits) = text.split_once('/').map_or((text, None), |(address, bits)| (address, Some(bits)));
        let first: IpAddr = address.parse().ok()?;
        let most = if first.is_ipv4() { 32 } else { 128 };
        let bits = match bits {
            Some(bits) => bits.parse().ok().filter(|bits| *bits <= most)?,
            None => most,
        };
        Some(Self { first, bits })
    }

    fn has(&self, address: IpAddr) -> bool {
        // Shifting all bits away leaves nothing to compare.
        match (self.first, address) {
            (IpAddr::V4(first), IpAddr::V4(address)) => (first.to_bits() ^ address.to_bits()).checked_shr(32 - u32::from(self.bits)).unwrap_or(0) == 0,
            (IpAddr::V6(first), IpAddr::V6(address)) => (first.to_bits() ^ address.to_bits()).checked_shr(128 - u32::from(self.bits)).unwrap_or(0) == 0,
            _ => false,
        }
    }
}

impl Proxies {
    pub fn read(env: &Env) -> Result<Self, Wrong> {
        let range = |text: &str| {
            Range::read(text)
                .ok_or_else(|| Wrong(format!("TRUSTED_PROXIES entries are IP addresses, such as the proxy's own address 192.168.240.250, or CIDR ranges; got \"{text}\"")))
        };
        let trusted = env.list("TRUSTED_PROXIES").map(range).collect::<Result<Vec<_>, _>>()?;
        let Some(header) = env.get("CLIENT_ADDRESS_HEADER") else { return Ok(Self { trusted, header: None }) };
        let header = header
            .parse()
            .map_err(|_| Wrong(format!("CLIENT_ADDRESS_HEADER must be an HTTP header name such as CF-Connecting-IP (letters, digits and !#$%&'*+.^_`|~-), got \"{header}\"")))?;
        if trusted.is_empty() {
            return Err(Wrong("CLIENT_ADDRESS_HEADER is believed only from TRUSTED_PROXIES; set TRUSTED_PROXIES to the address of the proxy that passes it on".into()));
        }
        Ok(Self { trusted, header: Some(header) })
    }

    pub fn settings(&self) -> Vec<(&'static str, String)> {
        let trusted: Vec<_> = self.trusted.iter().map(Range::to_string).collect();
        let proxies = (!trusted.is_empty()).then(|| ("Proxies", trusted.join(", ")));
        let header = self.header.as_ref().map(|header| ("Client", format!("address from {header}, from those proxies only")));
        proxies.into_iter().chain(header).collect()
    }

    /// Whom a request is counted under that came over a connection from `peer`.
    pub fn client(&self, peer: IpAddr, headers: &HeaderMap) -> Client {
        let peer = peer.to_canonical();
        if !self.trusts(peer) {
            return peer.into();
        }
        // It has the address alone. Anything else is none that this network has set.
        if let Some(said) = self.header.as_ref().and_then(|header| only(headers, header)).and_then(|said| said.trim().parse::<IpAddr>().ok()) {
            return said.to_canonical().into();
        }
        // Each proxy adds at the end whom it was asked by. So the first from the right that is none of ours is the one
        // that nobody could make up.
        let hops: Vec<&str> = headers.get_all("x-forwarded-for").iter().filter_map(|value| value.to_str().ok()).flat_map(|value| value.split(',')).map(str::trim).collect();
        let mut hops = hops.into_iter().filter(|hop| !hop.is_empty()).map(address).rev().peekable();
        while let Some(hop) = hops.next() {
            if hops.peek().is_none() || !hop.is_some_and(|hop| self.trusts(hop)) {
                return hop.map_or(Client::Unknown, Into::into);
            }
        }
        peer.into()
    }

    /// Whether a connection from `peer` came past all of them.
    pub(crate) fn are_past(&self, peer: IpAddr) -> bool {
        !self.trusted.is_empty() && !self.trusts(peer.to_canonical())
    }

    fn trusts(&self, address: IpAddr) -> bool {
        self.trusted.iter().any(|range| range.has(address))
    }
}

/// The value of a header that a request has once.
fn only<'a>(headers: &'a HeaderMap, name: &HeaderName) -> Option<&'a str> {
    let mut values = headers.get_all(name).iter();
    let value = values.next()?.to_str().ok()?;
    values.next().is_none().then_some(value)
}

/// An address as proxies write it: some add the port, and some the zone of an IPv6 address.
fn address(text: &str) -> Option<IpAddr> {
    let text = text.trim();
    let bare = match text.strip_prefix('[') {
        Some(inside) => inside.split_once(']').map(|(address, _)| address)?,
        // With one colon it is an IPv4 address and a port, as an IPv6 address has two at least.
        None => text.split_once(':').filter(|(_, port)| !port.contains(':')).map_or(text, |(address, _)| address),
    };
    let bare = bare.split_once('%').map_or(bare, |(address, _)| address);
    bare.parse::<IpAddr>().ok().map(|address| address.to_canonical())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn proxies(trusted: &str, header: &str) -> Result<Proxies, String> {
        Proxies::read(&[("TRUSTED_PROXIES", trusted), ("CLIENT_ADDRESS_HEADER", header)].into_iter().collect()).map_err(|Wrong(why)| why)
    }

    fn client(proxies: &Proxies, peer: &str, headers: &[(&'static str, &str)]) -> Client {
        let mut given = HeaderMap::new();
        for (name, value) in headers {
            given.append(*name, value.parse().unwrap());
        }
        proxies.client(peer.parse().unwrap(), &given)
    }

    fn at(address: &str) -> Client {
        address.parse::<IpAddr>().unwrap().into()
    }

    #[test]
    fn a_header_counts_only_from_a_trusted_proxy() {
        let proxies = proxies("192.0.2.1, 10.1.0.0/16,2001:db8::/32", "").unwrap();
        let forwarded = [("x-forwarded-for", "198.51.100.7")];
        for peer in ["192.0.2.1", "10.1.255.3", "2001:db8:5::1", "::ffff:192.0.2.1"] {
            assert_eq!(client(&proxies, peer, &forwarded), at("198.51.100.7"), "{peer}");
        }
        for peer in ["192.0.2.2", "10.2.0.1", "2001:db9::1", "::ffff:192.0.2.2"] {
            assert_eq!(client(&proxies, peer, &forwarded), at(peer), "{peer}");
        }
        assert_eq!(client(&Proxies::default(), "192.0.2.1", &forwarded), at("192.0.2.1"));
    }

    #[test]
    fn the_last_hop_that_is_no_proxy_of_ours_is_the_client() {
        let proxies = proxies("192.0.2.0/24", "").unwrap();
        for (hops, wanted) in [
            // The first one is what the visitor wrote there.
            ("203.0.113.9, 198.51.100.7, 192.0.2.8", at("198.51.100.7")),
            ("192.0.2.8, 192.0.2.9", at("192.0.2.8")),
            ("198.51.100.7:4711", at("198.51.100.7")),
            ("[2001:db8:1:2::5]:443", at("2001:db8:1:2::")),
            ("fe80::1%eth0", at("fe80::")),
            ("::ffff:198.51.100.7,", at("198.51.100.7")),
            ("198.51.100.7, unknown", Client::Unknown),
            ("", at("192.0.2.1")),
        ] {
            assert_eq!(client(&proxies, "192.0.2.1", &[("x-forwarded-for", hops)]), wanted, "{hops}");
        }
        let two = [("x-forwarded-for", "203.0.113.9"), ("x-forwarded-for", "198.51.100.7, 192.0.2.8")];
        assert_eq!(client(&proxies, "192.0.2.1", &two), at("198.51.100.7"));
    }

    #[test]
    fn the_operators_header_counts_when_it_holds_one_address() {
        let proxies = proxies("192.0.2.1", "CF-Connecting-IP").unwrap();
        let ask = |said: &[(&'static str, &str)]| client(&proxies, "192.0.2.1", &[&[("x-forwarded-for", "203.0.113.9")], said].concat());
        assert_eq!(ask(&[("cf-connecting-ip", " 198.51.100.7 ")]), at("198.51.100.7"));
        for said in [
            &[("cf-connecting-ip", "198.51.100.7, 198.51.100.8")][..],
            &[("cf-connecting-ip", "198.51.100.7:443")],
            &[("cf-connecting-ip", "me")],
            &[("cf-connecting-ip", "198.51.100.7"), ("cf-connecting-ip", "198.51.100.8")],
            &[],
        ] {
            assert_eq!(ask(said), at("203.0.113.9"), "{said:?}");
        }
        assert_eq!(client(&proxies, "192.0.2.2", &[("cf-connecting-ip", "198.51.100.7")]), at("192.0.2.2"));
    }

    #[test]
    fn a_setting_that_says_nothing_is_wrong() {
        for wrong in ["proxy", "192.0.2.1/33", "::1/129", "192.0.2.0/", "192.0.2.0/2/4"] {
            assert!(proxies(wrong, "").unwrap_err().ends_with(&format!("got \"{wrong}\"")), "{wrong}");
        }
        assert!(proxies("::1", "CF Connecting").unwrap_err().starts_with("CLIENT_ADDRESS_HEADER must be an HTTP header name"));
        assert!(proxies("", "CF-Connecting-IP").unwrap_err().starts_with("CLIENT_ADDRESS_HEADER is believed only from TRUSTED_PROXIES"));
        assert!(proxies("0.0.0.0/0", "").unwrap().trusts("203.0.113.9".parse().unwrap()));
    }
}
