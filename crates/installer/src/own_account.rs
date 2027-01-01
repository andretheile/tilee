//! The page answers the account that it is for and no other one of this computer.
//!
//! Its address holds the key to it, and on Linux every account can read what a program was started with: also the browser
//! with that address. So there the system is asked whose connection it is. On Windows nobody else reads that, and on a Mac
//! the page is in a window of its own.

use std::net::SocketAddr;

use tokio::net::{TcpListener, TcpStream};

pub struct OwnAccount(pub TcpListener);

impl axum::serve::Listener for OwnAccount {
    type Io = TcpStream;
    type Addr = SocketAddr;

    async fn accept(&mut self) -> (TcpStream, SocketAddr) {
        loop {
            let (stream, from) = axum::serve::Listener::accept(&mut self.0).await;
            if !cfg!(target_os = "linux") || stream.local_addr().is_ok_and(|to| linux::is_own(from, to)) {
                return (stream, from);
            }
        }
    }

    fn local_addr(&self) -> std::io::Result<SocketAddr> {
        self.0.local_addr()
    }
}

mod linux {
    use std::net::{IpAddr, SocketAddr};

    /// Whether this person, or the one who became root for this program, has the other end of this connection.
    pub fn is_own(from: SocketAddr, to: SocketAddr) -> bool {
        // The system may leave one out of its list while others come and go.
        let whose = || ["/proc/net/tcp", "/proc/net/tcp6"].iter().find_map(|list| whose(&std::fs::read_to_string(list).ok()?, from, to));
        let Some(whose) = (0..3).find_map(|_| whose()) else { return false };
        let this = account();
        whose == 0 || Some(whose) == this || this == Some(0) && std::env::var("SUDO_UID").is_ok_and(|id| id.parse() == Ok(whose))
    }

    #[cfg(target_os = "linux")]
    fn account() -> Option<u32> {
        std::fs::metadata("/proc/self").ok().map(|this| std::os::unix::fs::MetadataExt::uid(&this))
    }
    #[cfg(not(target_os = "linux"))]
    fn account() -> Option<u32> {
        None
    }

    /// The account that has the end at `from` of its connection to `to`, by the system's list of connections.
    pub fn whose(list: &str, from: SocketAddr, to: SocketAddr) -> Option<u32> {
        let ends = [[from, to].map(as_listed), [from, to].map(as_listed_v6)];
        list.lines().skip(1).find_map(|line| {
            let words: Vec<&str> = line.split_whitespace().collect();
            ends.iter().any(|ends| words.get(1..3).is_some_and(|there| there == ends)).then(|| words.get(7)?.parse().ok())?
        })
    }

    /// Four bytes each as a number of this processor's.
    fn as_listed(address: SocketAddr) -> String {
        let bytes = match address.ip() {
            IpAddr::V4(ip) => ip.octets().to_vec(),
            IpAddr::V6(ip) => ip.octets().to_vec(),
        };
        let numbers: String = bytes.chunks_exact(4).map(|four| format!("{:08X}", u32::from_ne_bytes([four[0], four[1], four[2], four[3]]))).collect();
        format!("{numbers}:{:04X}", address.port())
    }

    /// Some programs reach an address of the older kind through a connection of the newer one.
    fn as_listed_v6(address: SocketAddr) -> String {
        match address.ip() {
            IpAddr::V4(ip) => as_listed(SocketAddr::new(ip.to_ipv6_mapped().into(), address.port())),
            IpAddr::V6(_) => as_listed(address),
        }
    }
}

#[cfg(all(test, target_os = "linux", target_endian = "little"))]
mod tests {
    use axum::serve::Listener as _;

    use super::*;

    #[test]
    fn the_system_says_whose_a_connection_is() {
        let list = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n   \
            0: 0100007F:A3B1 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 11 1 0 100 0 0 10 0\n   \
            1: 0100007F:A3B1 0100007F:C350 01 00000000:00000000 00:00000000 00000000  1000        0 12 1 0 20 4 30 10 -1\n   \
            2: 0100007F:C350 0100007F:A3B1 01 00000000:00000000 00:00000000 00000000 65534        0 13 1 0 20 4 30 10 -1\n";
        let at = |port: u16| SocketAddr::from(([127, 0, 0, 1], port));
        assert_eq!(linux::whose(list, at(50000), at(41905)), Some(65534));
        assert_eq!(linux::whose(list, at(41905), at(50000)), Some(1000));
        assert_eq!(linux::whose(list, at(50001), at(41905)), None);
        let v6 = list.replace("0100007F:", "0000000000000000FFFF00000100007F:");
        assert_eq!(linux::whose(&v6, at(50000), at(41905)), Some(65534));
    }

    #[tokio::test]
    async fn this_account_gets_in_by_either_kind_of_connection() {
        let mut page = OwnAccount(TcpListener::bind("127.0.0.1:0").await.unwrap());
        let port = page.local_addr().unwrap().port();
        for address in [format!("127.0.0.1:{port}"), format!("[::ffff:127.0.0.1]:{port}")] {
            // A computer may be without the newer kind.
            let Ok(there) = TcpStream::connect(&address).await else { continue };
            let (_, from) = tokio::time::timeout(std::time::Duration::from_secs(5), page.accept()).await.expect("it is this account's");
            assert_eq!(from.port(), there.local_addr().unwrap().port());
        }
    }

    /// Root can run one end as somebody else.
    #[tokio::test]
    #[ignore = "needs root"]
    async fn another_account_does_not_get_in() {
        let mut page = OwnAccount(TcpListener::bind("127.0.0.1:0").await.unwrap());
        let address = page.local_addr().unwrap();
        let asks = format!("exec 3<>/dev/tcp/127.0.0.1/{}; cat <&3", address.port());
        let other = tokio::process::Command::new("setpriv").args(["--reuid=65534", "--clear-groups", "bash", "-c", &asks]).output();
        let (let_in, ended) = tokio::join!(tokio::time::timeout(std::time::Duration::from_secs(2), page.accept()), other);
        assert!(let_in.is_err() && ended.unwrap().status.success(), "it was let in");
    }
}
