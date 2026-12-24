//! Whom a request is counted under when nobody is signed in: the address it comes from.

use std::convert::Infallible;
use std::fmt;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

use axum::extract::FromRequestParts;
use axum::http::request::Parts;

/// A client as limits count it: an IPv4 address, or all of an IPv6 address's /64, as one client usually has the whole
/// of it and could take another address for every try.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Client {
    V4(Ipv4Addr),
    /// The first four groups.
    V6([u16; 4]),
    /// Without an address, or with something else in its place. All of these are one client.
    Unknown,
}

/// A network that a client is in, as whoever has many addresses usually has them from one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Network {
    /// The first two or three numbers of an IPv4 address.
    V4([u8; 2], Option<u8>),
    /// The first two or three groups of an IPv6 address.
    V6([u16; 2], Option<u16>),
}

impl From<IpAddr> for Client {
    fn from(address: IpAddr) -> Self {
        // A socket that takes both kinds writes an IPv4 address as `::ffff:192.0.2.7`.
        match address.to_canonical() {
            IpAddr::V4(address) => Self::V4(address),
            IpAddr::V6(address) => {
                let [a, b, c, d, ..] = address.segments();
                Self::V6([a, b, c, d])
            }
        }
    }
}

impl From<Ipv4Addr> for Client {
    fn from(address: Ipv4Addr) -> Self {
        Self::V4(address)
    }
}

impl From<Ipv6Addr> for Client {
    fn from(address: Ipv6Addr) -> Self {
        IpAddr::V6(address).into()
    }
}

/// Beside a request that came without passing the proxies that the operator named, which stand before every browser. Mostly
/// a workspace sent it, as those reach the hub directly. The web's part puts it there.
#[derive(Clone, Copy, Debug)]
pub struct PastProxies;

/// The one that the web's part found the request to come from.
impl<S: Sync> FromRequestParts<S> for Client {
    type Rejection = Infallible;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self, Infallible> {
        Ok(parts.extensions.get().copied().unwrap_or(Self::Unknown))
    }
}

impl Client {
    /// The two networks around it, the narrow one first: a /48, which one site or customer is usually given, and a
    /// /32, which a provider usually has; of an IPv4 address its /24 and its /16.
    #[must_use]
    pub fn networks(self) -> Option<[Network; 2]> {
        match self {
            Self::V4(address) => {
                let [a, b, c, _] = address.octets();
                Some([Network::V4([a, b], Some(c)), Network::V4([a, b], None)])
            }
            Self::V6([a, b, c, _]) => Some([Network::V6([a, b], Some(c)), Network::V6([a, b], None)]),
            Self::Unknown => None,
        }
    }
}

/// The form in which the hub's database has it, inside of an HMAC. So it never changes.
impl fmt::Display for Client {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::V4(address) => address.fmt(f),
            Self::V6([a, b, c, d]) => write!(f, "{a:x}:{b:x}:{c:x}:{d:x}::/64"),
            Self::Unknown => f.write_str("unknown"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn client(address: &str) -> Client {
        address.parse::<IpAddr>().unwrap().into()
    }

    #[test]
    fn an_ipv6_client_is_its_64_and_an_ipv4_client_its_address() {
        for (address, counted) in [
            ("2001:db8:1:2::a", "2001:db8:1:2::/64"),
            ("2001:DB8:0001:0002:ffff:ffff:ffff:ffff", "2001:db8:1:2::/64"),
            ("2001:db8:1:3::a", "2001:db8:1:3::/64"),
            ("::1", "0:0:0:0::/64"),
            ("64:ff9b::198.51.100.7", "64:ff9b:0:0::/64"),
            ("198.51.100.7", "198.51.100.7"),
            ("::ffff:198.51.100.7", "198.51.100.7"),
            ("::ffff:c633:6407", "198.51.100.7"),
        ] {
            assert_eq!(client(address).to_string(), counted);
        }
        assert_eq!(client("::ffff:198.51.100.7"), client("198.51.100.7"));
    }

    #[test]
    fn has_a_narrow_and_a_wide_network() {
        let [[near, wide], [other, same]] = ["2001:db8:7:1::1", "2001:db8:8:1::1"].map(|address| client(address).networks().unwrap());
        assert!(near != other && wide == same);
        let [[near, wide], [other, same]] = ["192.0.2.1", "192.0.3.1"].map(|address| client(address).networks().unwrap());
        assert!(near != other && wide == same);
        assert_eq!(Client::Unknown.networks(), None);
    }
}
