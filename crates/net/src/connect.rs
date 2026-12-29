//! One connection to another machine: its name looked up, its addresses judged, and TLS.

use std::collections::HashMap;
use std::fmt;
use std::future::Future;
use std::io;
use std::net::SocketAddr;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio::time::timeout;
use tokio_rustls::TlsConnector;
use tokio_rustls::client::TlsStream;
use tokio_rustls::rustls::crypto::aws_lc_rs;
use tokio_rustls::rustls::pki_types::pem::PemObject as _;
use tokio_rustls::rustls::pki_types::{CertificateDer, ServerName};
use tokio_rustls::rustls::{CertificateError, ClientConfig, Error as TlsError, RootCertStore};

use crate::guard::Reach;

type Found = Pin<Box<dyn Future<Output = io::Result<Vec<SocketAddr>>> + Send>>;

/// Where a host with a name and a port is found.
#[derive(Clone)]
pub struct Lookup(Arc<dyn Fn(String, u16) -> Found + Send + Sync>);

impl Lookup {
    /// The way every program on this machine finds one.
    pub fn system() -> Self {
        Self::new(|host, port| async move { Ok(tokio::net::lookup_host((host, port)).await?.collect()) })
    }

    /// Another way, for a test: it may lead a real name and port to a stand-in, with nobody else the wiser. [`Parts::stands`]
    /// does so for an address.
    pub fn new<F: Future<Output = io::Result<Vec<SocketAddr>>> + Send + 'static>(find: impl Fn(String, u16) -> F + Send + Sync + 'static) -> Self {
        Self(Arc::new(move |host, port| Box::pin(find(host, port))))
    }

    /// The addresses of a host, which may be one itself. IPv4 comes first: a machine that has no way out by
    /// IPv6 often does not know that.
    async fn addresses(&self, host: &str, port: u16) -> io::Result<Vec<SocketAddr>> {
        if let Ok(address) = host.trim_start_matches('[').trim_end_matches(']').parse() {
            return Ok(vec![SocketAddr::new(address, port)]);
        }
        let mut found = (self.0)(host.to_owned(), port).await?;
        found.sort_by_key(SocketAddr::is_ipv6);
        Ok(found)
    }
}

/// What a [`Net`] is made of. A server takes the defaults and only ever adds authorities of its operator's;
/// a test names its own, in code.
pub struct Parts {
    pub reach: Reach,
    pub lookup: Lookup,
    /// What answers for an address, for a test in which only public ones may be reached: a stand-in on its own machine. It is
    /// asked last, so whatever is decided by the address is decided by the one out there. A server has none.
    pub stands: HashMap<SocketAddr, SocketAddr>,
    /// Authorities to trust beside the public ones, each file with one certificate or several in PEM.
    pub authorities: Vec<Vec<u8>>,
    /// How long a mail relay, a push service or Telegram may take for one answer. The other times that they
    /// are given or waited for go by this one.
    pub patience: Duration,
}

impl Default for Parts {
    fn default() -> Self {
        Self { reach: Reach::public(), lookup: Lookup::system(), stands: HashMap::new(), authorities: Vec::new(), patience: Duration::from_secs(20) }
    }
}

#[derive(Debug, thiserror::Error)]
#[error("a file of authorities holds no certificate that can be read")]
pub struct NotAnAuthority;

/// The way out. A copy of it is the same one.
#[derive(Clone)]
pub struct Net {
    reach: Reach,
    lookup: Lookup,
    stands: Arc<HashMap<SocketAddr, SocketAddr>>,
    tls: TlsConnector,
    pub(crate) patience: Duration,
}

impl fmt::Debug for Net {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Net")
    }
}

/// Why no connection stands. The other machine was not told anything yet.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Unconnected {
    NotPublic,
    Lookup,
    /// The machine could not be reached: the system's name for why.
    Refused(&'static str),
    /// It did not prove to be the one that was asked for, or does not speak TLS as it should.
    Tls(&'static str),
}

/// Why [`Net::open`] gave no connection, or [`Net::address`] no address.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NotOpened {
    /// One address of the host at least is none that may be reached.
    NotPublic,
    /// No address was found.
    Unknown,
    Unreachable,
}

impl From<Unconnected> for NotOpened {
    fn from(why: Unconnected) -> Self {
        match why {
            Unconnected::NotPublic => Self::NotPublic,
            Unconnected::Lookup => Self::Unknown,
            Unconnected::Refused(_) | Unconnected::Tls(_) => Self::Unreachable,
        }
    }
}

pub(crate) trait Stream: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> Stream for T {}

impl Net {
    pub fn new(parts: Parts) -> Result<Self, NotAnAuthority> {
        let mut roots = RootCertStore { roots: webpki_roots::TLS_SERVER_ROOTS.to_vec() };
        for file in &parts.authorities {
            let certificates = CertificateDer::pem_slice_iter(file).collect::<Result<Vec<_>, _>>().map_err(|_| NotAnAuthority)?;
            if roots.add_parsable_certificates(certificates).0 == 0 {
                return Err(NotAnAuthority);
            }
        }
        let config = ClientConfig::builder_with_provider(Arc::new(aws_lc_rs::default_provider()))
            .with_safe_default_protocol_versions()
            .expect("the provider has the cipher suites of both versions")
            .with_root_certificates(roots)
            .with_no_client_auth();
        Ok(Self { reach: parts.reach, lookup: parts.lookup, stands: Arc::new(parts.stands), tls: Arc::new(config).into(), patience: parts.patience })
    }

    /// So many seconds, or less for a test that has less patience than a server.
    pub(crate) fn seconds(&self, count: u32) -> Duration {
        self.patience * count / 20
    }

    /// A connection to a host whose addresses are all public, for a program that speaks with it itself: TLS, and what goes
    /// there, are that program's.
    pub async fn open(&self, host: &str, port: u16) -> Result<TcpStream, NotOpened> {
        Ok(self.connect(host, port, true).await?)
    }

    /// Where a host is whose addresses are all public, for a program that connects by itself and is to look up nothing.
    pub async fn address(&self, host: &str, port: u16) -> Result<SocketAddr, NotOpened> {
        let addresses = self.addresses(host, port, true).await?;
        addresses.first().copied().ok_or(NotOpened::Unknown)
    }

    /// Connects to `host`; with `guarded`, only where all of its addresses may be reached.
    pub(crate) async fn connect(&self, host: &str, port: u16, guarded: bool) -> Result<TcpStream, Unconnected> {
        let addresses = self.addresses(host, port, guarded).await?;
        TcpStream::connect(&addresses[..]).await.map_err(|error| Unconnected::Refused(code_of(&error)))
    }

    /// The same with TLS. A name may lead to several machines, of which one takes every call and hangs up: then the next one is
    /// asked. A certificate that is not good ends it, wherever it was shown.
    pub(crate) async fn connect_securely(&self, host: &str, port: u16, guarded: bool) -> Result<TlsStream<TcpStream>, Unconnected> {
        let mut addresses = self.addresses(host, port, guarded).await?.into_iter().peekable();
        let mut why = Unconnected::Lookup;
        while let Some(address) = addresses.next() {
            let stands = async {
                let stream = TcpStream::connect(address).await.map_err(|error| Unconnected::Refused(code_of(&error)))?;
                self.secure(host, stream).await
            };
            let stood = if addresses.peek().is_some() { timeout(self.seconds(5), stands).await.unwrap_or(Err(Unconnected::Refused("ETIMEDOUT"))) } else { stands.await };
            match stood {
                Err(refused @ Unconnected::Refused(_)) => why = refused,
                stood => return stood,
            }
        }
        Err(why)
    }

    /// Where `host` is; with `guarded`, only when all of its addresses may be reached.
    async fn addresses(&self, host: &str, port: u16, guarded: bool) -> Result<Vec<SocketAddr>, Unconnected> {
        let mut addresses = self.lookup.addresses(host, port).await.map_err(|_| Unconnected::Lookup)?;
        if addresses.is_empty() {
            return Err(Unconnected::Lookup);
        }
        if guarded && !self.reach.allows(&addresses.iter().map(SocketAddr::ip).collect::<Vec<_>>()) {
            return Err(Unconnected::NotPublic);
        }
        for address in &mut addresses {
            *address = self.stands.get(address).copied().unwrap_or(*address);
        }
        Ok(addresses)
    }

    /// Begins TLS on a connection. The certificate must be one for `host`.
    pub(crate) async fn secure<S: Stream>(&self, host: &str, stream: S) -> Result<TlsStream<S>, Unconnected> {
        let name = host.trim_start_matches('[').trim_end_matches(']').to_owned();
        let name = ServerName::try_from(name).map_err(|_| Unconnected::Tls("ERR_TLS_CERT_ALTNAME_INVALID"))?;
        self.tls.connect(name, stream).await.map_err(|error| match error.get_ref().and_then(|inner| inner.downcast_ref()) {
            Some(error) => Unconnected::Tls(tls_code(error)),
            None => Unconnected::Refused(code_of(&error)),
        })
    }
}

/// The names that logs and `hub admin` have for what is wrong with a certificate.
fn tls_code(error: &TlsError) -> &'static str {
    use CertificateError as Wrong;
    let TlsError::InvalidCertificate(wrong) = error else { return "ERR_SSL_PROTOCOL_ERROR" };
    match wrong {
        Wrong::Expired | Wrong::ExpiredContext { .. } => "CERT_HAS_EXPIRED",
        Wrong::NotValidYet | Wrong::NotValidYetContext { .. } => "CERT_NOT_YET_VALID",
        Wrong::NotValidForName | Wrong::NotValidForNameContext { .. } => "ERR_TLS_CERT_ALTNAME_INVALID",
        Wrong::UnknownIssuer => "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
        Wrong::Revoked => "CERT_REVOKED",
        Wrong::BadSignature => "CERT_SIGNATURE_FAILURE",
        _ => "CERT_REJECTED",
    }
}

/// The system's name for what went wrong with a connection or a file.
pub(crate) fn code_of(error: &io::Error) -> &'static str {
    use io::ErrorKind as Kind;
    match error.kind() {
        Kind::ConnectionRefused => "ECONNREFUSED",
        Kind::ConnectionReset | Kind::UnexpectedEof | Kind::NotConnected => "ECONNRESET",
        Kind::ConnectionAborted => "ECONNABORTED",
        Kind::BrokenPipe => "EPIPE",
        Kind::TimedOut => "ETIMEDOUT",
        Kind::HostUnreachable => "EHOSTUNREACH",
        Kind::NetworkUnreachable => "ENETUNREACH",
        Kind::NetworkDown => "ENETDOWN",
        Kind::AddrNotAvailable => "EADDRNOTAVAIL",
        Kind::PermissionDenied => "EACCES",
        Kind::NotFound => "ENOENT",
        Kind::IsADirectory => "EISDIR",
        _ => "error",
    }
}
