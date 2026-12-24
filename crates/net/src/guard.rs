//! Which addresses may be reached for somebody else's sake: never this machine, and never a private,
//! shared, link-local, unique-local, multicast, reserved or documentation range, nor one of these mapped
//! into IPv6. The runner's proxy holds to the same ranges.

use std::fmt;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::sync::Arc;

/// The ranges of IPv4 that are not public (RFC 6890 and its kin).
const CLOSED_V4: [(Ipv4Addr, u32); 15] = [
    (Ipv4Addr::new(0, 0, 0, 0), 8),
    (Ipv4Addr::new(10, 0, 0, 0), 8),
    (Ipv4Addr::new(100, 64, 0, 0), 10),
    (Ipv4Addr::new(127, 0, 0, 0), 8),
    (Ipv4Addr::new(169, 254, 0, 0), 16),
    (Ipv4Addr::new(172, 16, 0, 0), 12),
    (Ipv4Addr::new(192, 0, 0, 0), 24),
    (Ipv4Addr::new(192, 0, 2, 0), 24),
    (Ipv4Addr::new(192, 88, 99, 0), 24),
    (Ipv4Addr::new(192, 168, 0, 0), 16),
    (Ipv4Addr::new(198, 18, 0, 0), 15),
    (Ipv4Addr::new(198, 51, 100, 0), 24),
    (Ipv4Addr::new(203, 0, 113, 0), 24),
    (Ipv4Addr::new(224, 0, 0, 0), 4),
    (Ipv4Addr::new(240, 0, 0, 0), 4),
];

/// Of IPv6 only this can be public. Outside it lie the unspecified address, loopback, NAT64, discard,
/// unique-local, link-local, site-local and multicast.
const GLOBAL_UNICAST: (Ipv6Addr, u32) = (Ipv6Addr::new(0x2000, 0, 0, 0, 0, 0, 0, 0), 3);

/// And of that not these: the protocol assignments (Teredo among them), documentation, and 6to4, which
/// carries an IPv4 address of anyone's choosing.
const CLOSED_V6: [(Ipv6Addr, u32); 4] = [
    (Ipv6Addr::new(0x2001, 0, 0, 0, 0, 0, 0, 0), 23),
    (Ipv6Addr::new(0x2001, 0xdb8, 0, 0, 0, 0, 0, 0), 32),
    (Ipv6Addr::new(0x2002, 0, 0, 0, 0, 0, 0, 0), 16),
    (Ipv6Addr::new(0x3fff, 0, 0, 0, 0, 0, 0, 0), 20),
];

fn within_v4(address: Ipv4Addr, (range, bits): (Ipv4Addr, u32)) -> bool {
    (address.to_bits() ^ range.to_bits()) >> (32 - bits) == 0
}

fn within_v6(address: Ipv6Addr, (range, bits): (Ipv6Addr, u32)) -> bool {
    (address.to_bits() ^ range.to_bits()) >> (128 - bits) == 0
}

/// Whether an address is public and none of `own`, this machine's. An IPv4 address mapped into IPv6 is
/// judged as the one it holds.
pub fn is_public(address: IpAddr, own: &[IpAddr]) -> bool {
    let address = address.to_canonical();
    if own.iter().any(|own| own.to_canonical() == address) {
        return false;
    }
    match address {
        IpAddr::V4(address) => !CLOSED_V4.into_iter().any(|range| within_v4(address, range)),
        IpAddr::V6(address) => within_v6(address, GLOBAL_UNICAST) && !CLOSED_V6.into_iter().any(|range| within_v6(address, range)),
    }
}

/// Whether every one of a host's addresses may be connected to.
type Judge = dyn Fn(&[IpAddr]) -> bool + Send + Sync;

/// Which addresses [`Net::ask`](crate::Net::ask) may connect to.
#[derive(Clone)]
pub struct Reach(Arc<Judge>);

impl Reach {
    /// Public ones alone, which is what every server has. This machine's own are read each time, because an
    /// interface can come and go; where they cannot be read, nothing counts as public.
    pub fn public() -> Self {
        Self(Arc::new(|addresses| {
            let own = if_addrs::get_if_addrs().map(|all| all.iter().map(if_addrs::Interface::ip).collect::<Vec<_>>());
            own.is_ok_and(|own| addresses.iter().all(|address| is_public(*address, &own)))
        }))
    }

    /// Those that `allows` says yes to. Only a test has one of these: no setting leads here.
    pub fn only(allows: impl Fn(IpAddr) -> bool + Send + Sync + 'static) -> Self {
        Self(Arc::new(move |addresses| addresses.iter().all(|address| allows(*address))))
    }

    /// Whether all addresses of a host may be connected to. One that also points inside is refused whole.
    pub(crate) fn allows(&self, addresses: &[IpAddr]) -> bool {
        (self.0)(addresses)
    }
}

impl fmt::Debug for Reach {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Reach")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn public(address: &str) -> bool {
        is_public(address.parse().unwrap(), &[])
    }

    #[test]
    fn every_range_of_ipv4_that_is_not_public_is_closed() {
        for address in [
            "0.0.0.0",
            "0.1.2.3",
            "10.0.0.1",
            "10.255.255.255",
            "100.64.0.1",
            "100.127.255.254",
            "127.0.0.1",
            "127.8.9.10",
            "169.254.169.254",
            "172.16.0.1",
            "172.31.255.255",
            "192.0.0.8",
            "192.0.2.1",
            "192.88.99.1",
            "192.168.1.1",
            "198.18.0.1",
            "198.19.255.255",
            "198.51.100.7",
            "203.0.113.9",
            "224.0.0.1",
            "239.255.255.250",
            "240.0.0.1",
            "255.255.255.255",
        ] {
            assert!(!public(address), "{address}");
        }
        for address in ["8.8.8.8", "1.1.1.1", "100.63.255.255", "100.128.0.1", "172.15.255.255", "172.32.0.1", "192.169.0.1", "198.20.0.1"] {
            assert!(public(address), "{address}");
        }
    }

    #[test]
    fn every_range_of_ipv6_that_is_not_public_is_closed_and_a_mapped_address_is_the_one_it_holds() {
        for address in [
            "::",
            "::1",
            "0:0:0:0:0:0:0:1",
            "::ffff:127.0.0.1",
            "::ffff:7f00:1",
            "0:0:0:0:0:ffff:7f00:1",
            "::FFFF:10.0.0.1",
            "::ffff:a9fe:a9fe",
            "::127.0.0.1",
            "::7f00:1",
            "64:ff9b::7f00:1",
            "64:ff9b::808:808",
            "64:ff9b:1::1",
            "100::1",
            "2001::1",
            "2001:0:4136:e378::1",
            "2001:db8::1",
            "2002:7f00:1::1",
            "2002:808:808::1",
            "3fff::1",
            "fc00::1",
            "fd12:3456::1",
            "fe80::1",
            "febf::1",
            "fec0::1",
            "ff02::1",
            "ff0e::1",
        ] {
            assert!(!public(address), "{address}");
        }
        for address in ["2606:4700:4700::1111", "2a00:1450:4001::200e", "::ffff:8.8.8.8", "2606:4700::1"] {
            assert!(public(address), "{address}");
        }
    }

    #[test]
    fn this_machines_own_addresses_are_closed_whatever_their_range() {
        let own = ["8.8.8.8".parse().unwrap()];
        assert!(!is_public("8.8.8.8".parse().unwrap(), &own));
        assert!(!is_public("::ffff:8.8.8.8".parse().unwrap(), &own));
        assert!(is_public("8.8.4.4".parse().unwrap(), &own));
        assert!(!Reach::public().allows(&["127.0.0.1".parse().unwrap()]));
    }

    #[test]
    fn a_host_that_also_points_inside_is_refused_whole() {
        let [out, inside] = ["8.8.8.8", "10.0.0.5"].map(|address| address.parse().unwrap());
        assert!(Reach::public().allows(&[out]));
        assert!(!Reach::public().allows(&[out, inside]));
    }
}
