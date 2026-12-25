//! The TLS of a link: version 1.3 alone, each end shows its public key (RFC 7250) and accepts only the
//! keys it was given. What a connection is for, its door, is agreed in the handshake (ALPN), so that
//! nothing has to be read before the other end is known.

use std::fmt;
use std::sync::Arc;

use anyhow::{Result, anyhow};
use tokio_rustls::rustls::client::AlwaysResolvesClientRawPublicKeys;
use tokio_rustls::rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use tokio_rustls::rustls::crypto::{CryptoProvider, WebPkiSupportedAlgorithms, aws_lc_rs, verify_tls13_signature_with_raw_key};
use tokio_rustls::rustls::pki_types::{CertificateDer, ServerName, SubjectPublicKeyInfoDer, UnixTime};
use tokio_rustls::rustls::server::danger::{ClientCertVerified, ClientCertVerifier};
use tokio_rustls::rustls::server::{AlwaysResolvesServerRawPublicKeys, NoServerSessionStorage};
use tokio_rustls::rustls::version::TLS13;
use tokio_rustls::rustls::{CertificateError, ClientConfig, DigitallySignedStruct, DistinguishedName, Error, ServerConfig, SignatureScheme};

use crate::keys::{PublicKey, SecretKey};

/// What a connection of a machine is for.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Door {
    /// The hub's socket for provisioners.
    Provisioner,
    /// The hub as its workspaces see it.
    Workspaces,
    /// Nothing but the answer that the hub knows this machine.
    Check,
}

impl Door {
    const ALL: [Door; 3] = [Door::Provisioner, Door::Workspaces, Door::Check];

    fn protocol(self) -> &'static [u8] {
        match self {
            Door::Provisioner => b"tilee-provisioner/1",
            Door::Workspaces => b"tilee-workspaces/1",
            Door::Check => b"tilee-check/1",
        }
    }

    /// The door that was agreed in a handshake.
    pub fn agreed(protocol: Option<&[u8]>) -> Option<Door> {
        Door::ALL.into_iter().find(|door| Some(door.protocol()) == protocol)
    }
}

fn provider() -> Arc<CryptoProvider> {
    Arc::new(aws_lc_rs::default_provider())
}

/// Accepts the ends whose key `known` says yes to. That an end holds the key it shows, its signature proves.
struct OnlyKnown<F> {
    known: F,
    algorithms: WebPkiSupportedAlgorithms,
}

impl<F> OnlyKnown<F> {
    fn new(known: F) -> Self {
        Self { known, algorithms: provider().signature_verification_algorithms }
    }
}

impl<F> fmt::Debug for OnlyKnown<F> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("OnlyKnown")
    }
}

impl<F: Fn(&PublicKey) -> bool> OnlyKnown<F> {
    fn check(&self, shown: &CertificateDer<'_>) -> Result<(), Error> {
        match PublicKey::from_tls(shown) {
            Some(key) if (self.known)(&key) => Ok(()),
            _ => Err(Error::InvalidCertificate(CertificateError::ApplicationVerificationFailure)),
        }
    }

    fn signature(&self, message: &[u8], shown: &CertificateDer<'_>, signed: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, Error> {
        verify_tls13_signature_with_raw_key(message, &SubjectPublicKeyInfoDer::from(shown.as_ref()), signed, &self.algorithms)
    }
}

/// TLS 1.2 is not spoken; its methods are asked for all the same.
fn no_tls12() -> Result<HandshakeSignatureValid, Error> {
    Err(Error::General("only TLS 1.3 is spoken".into()))
}

impl<F: Fn(&PublicKey) -> bool + Send + Sync> ServerCertVerifier for OnlyKnown<F> {
    fn verify_server_cert(&self, shown: &CertificateDer<'_>, _: &[CertificateDer<'_>], _: &ServerName<'_>, _: &[u8], _: UnixTime) -> Result<ServerCertVerified, Error> {
        self.check(shown).map(|()| ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(&self, _: &[u8], _: &CertificateDer<'_>, _: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, Error> {
        no_tls12()
    }
    fn verify_tls13_signature(&self, message: &[u8], shown: &CertificateDer<'_>, signed: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, Error> {
        self.signature(message, shown, signed)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        vec![SignatureScheme::ED25519]
    }
    fn requires_raw_public_keys(&self) -> bool {
        true
    }
}

impl<F: Fn(&PublicKey) -> bool + Send + Sync> ClientCertVerifier for OnlyKnown<F> {
    fn root_hint_subjects(&self) -> &[DistinguishedName] {
        &[]
    }
    fn verify_client_cert(&self, shown: &CertificateDer<'_>, _: &[CertificateDer<'_>], _: UnixTime) -> Result<ClientCertVerified, Error> {
        self.check(shown).map(|()| ClientCertVerified::assertion())
    }
    fn verify_tls12_signature(&self, _: &[u8], _: &CertificateDer<'_>, _: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, Error> {
        no_tls12()
    }
    fn verify_tls13_signature(&self, message: &[u8], shown: &CertificateDer<'_>, signed: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, Error> {
        self.signature(message, shown, signed)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        vec![SignatureScheme::ED25519]
    }
    fn requires_raw_public_keys(&self) -> bool {
        true
    }
}

/// The hub's end: it lets in the machines whose key `known` says yes to at that moment.
pub fn server(key: &SecretKey, known: impl Fn(&PublicKey) -> bool + Send + Sync + 'static) -> Result<Arc<ServerConfig>> {
    let mut config = ServerConfig::builder_with_provider(provider())
        .with_protocol_versions(&[&TLS13])?
        .with_client_cert_verifier(Arc::new(OnlyKnown::new(known)))
        .with_cert_resolver(Arc::new(AlwaysResolvesServerRawPublicKeys::new(key.for_tls()?)));
    config.alpn_protocols = Door::ALL.map(|door| door.protocol().to_vec()).to_vec();
    // A resumed session shows no key, so a machine that was forgotten could come back with one.
    config.session_storage = Arc::new(NoServerSessionStorage {});
    config.send_tls13_tickets = 0;
    Ok(Arc::new(config))
}

/// A machine's end, for one door: it speaks to the hub that holds the key `hub` and to nobody else.
pub fn client(key: &SecretKey, hub: PublicKey, door: Door) -> Result<Arc<ClientConfig>> {
    let mut config = ClientConfig::builder_with_provider(provider())
        .with_protocol_versions(&[&TLS13])?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(OnlyKnown::new(move |shown: &PublicKey| *shown == hub)))
        .with_client_cert_resolver(Arc::new(AlwaysResolvesClientRawPublicKeys::new(key.for_tls()?)));
    config.alpn_protocols = vec![door.protocol().to_vec()];
    config.enable_sni = false;
    Ok(Arc::new(config))
}

/// The name TLS wants for the other end. Its key is what is checked, so the name says nothing and is not sent.
pub fn unnamed() -> Result<ServerName<'static>> {
    ServerName::try_from("hub").map_err(|error| anyhow!("{error}"))
}
