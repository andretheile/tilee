use std::sync::Arc;
use std::time::{Duration, SystemTime};

use rcgen::{CertificateParams, KeyPair};
use tokio_rustls::TlsAcceptor;
use tokio_rustls::rustls::ServerConfig;
use tokio_rustls::rustls::crypto::aws_lc_rs;

const DAY: Duration = Duration::from_secs(24 * 60 * 60);

/// A stand-in's certificate, made for one test. It signs itself, so whoever is to accept it is given it as an
/// authority, and every other check of it is the real one.
pub struct Certificate {
    certificate: rcgen::Certificate,
    key: KeyPair,
}

impl Certificate {
    /// For host names and addresses, valid for a month.
    pub fn of(names: &[&str]) -> Self {
        let now = SystemTime::now();
        Self::valid(names, now - DAY, now + 30 * DAY)
    }

    /// One that ran out yesterday.
    pub fn expired(names: &[&str]) -> Self {
        let now = SystemTime::now();
        Self::valid(names, now - 40 * DAY, now - DAY)
    }

    fn valid(names: &[&str], from: SystemTime, until: SystemTime) -> Self {
        let mut wanted = CertificateParams::new(names.iter().map(|name| (*name).to_owned()).collect::<Vec<_>>()).unwrap();
        (wanted.not_before, wanted.not_after) = (from.into(), until.into());
        let key = KeyPair::generate().unwrap();
        Self { certificate: wanted.self_signed(&key).unwrap(), key }
    }

    /// As a file of authorities holds it.
    pub fn pem(&self) -> Vec<u8> {
        self.certificate.pem().into_bytes()
    }

    pub(crate) fn acceptor(&self) -> TlsAcceptor {
        let config = ServerConfig::builder_with_provider(Arc::new(aws_lc_rs::default_provider()))
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(vec![self.certificate.der().clone()], self.key.serialize_der().try_into().unwrap())
            .unwrap();
        Arc::new(config).into()
    }
}
