//! Whether a server has passkeys, and which kinds of signature it accepts.

use schemars::JsonSchema;
use serde::Serialize;
use tilee_kit::settings::{Env, Origin, Wrong};

use super::cose::Algorithm;
use super::store::Passkey;

pub(super) const ALGORITHMS: &str = "PASSKEY_ALGORITHMS";

/// The address of the server, to which a passkey belongs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Site {
    /// `https://tilee.example`.
    pub origin: String,
    /// Its host.
    pub host: String,
}

/// What a server with passkeys has set.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Settings {
    pub site: Site,
    /// The best first; never empty.
    pub algorithms: Vec<Algorithm>,
}

/// Why a passkey signs nobody in.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(rename = "PasskeyProblem")]
pub(super) enum Problem {
    /// The server had another address when it was made.
    Address,
    /// The server does not accept its kind of signature any more.
    Algorithm,
}

impl Settings {
    /// `PASSKEYS` and `PASSKEY_ALGORITHMS` for a server at `origin`. `None` when they are off, whatever else is set.
    ///
    /// A browser makes a passkey only for a page that has a name for a host and comes over https, or from this very
    /// computer. A server with another address does not start with passkeys on, as they could not work.
    pub fn read(env: &Env, origin: &Origin) -> Result<Option<Self>, Wrong> {
        if !env.switch("PASSKEYS", false)? {
            return Ok(None);
        }
        let algorithms = read_algorithms(env)?;
        let Some(host) = origin.name().filter(|name| name.contains('.') || *name == "localhost") else {
            return Err(Wrong(format!("PASSKEYS=on needs PUBLIC_ORIGIN with a host name (a passkey belongs to a name, never to an IP address); got {origin}")));
        };
        if !origin.is_secure() {
            let needs = "PASSKEYS=on needs PUBLIC_ORIGIN on https (or http://localhost on one's own computer): browsers make passkeys only there";
            return Err(Wrong(format!("{needs}; got {origin}")));
        }
        Ok(Some(Self { site: Site { origin: origin.to_string(), host: host.to_owned() }, algorithms }))
    }

    pub fn problem(&self, passkey: &Passkey) -> Option<Problem> {
        if passkey.host != self.site.host {
            return Some(Problem::Address);
        }
        let is_accepted = self.algorithms.iter().any(|algorithm| algorithm.number() == passkey.algorithm);
        (!is_accepted).then_some(Problem::Algorithm)
    }
}

/// Names with commas between them, the best first. RSA and the ones that hold against quantum computers are there for
/// whoever asks for them.
fn read_algorithms(env: &Env) -> Result<Vec<Algorithm>, Wrong> {
    if env.get(ALGORITHMS).is_none() {
        return Ok(vec![Algorithm::Es256, Algorithm::EdDsa]);
    }
    let mut algorithms = Vec::new();
    for name in env.list(ALGORITHMS) {
        let known = Algorithm::ALL.into_iter().find(|algorithm| algorithm.name().eq_ignore_ascii_case(name));
        let algorithm = known.ok_or_else(|| {
            let all = Algorithm::ALL.map(Algorithm::name).join(", ");
            Wrong(format!("{ALGORITHMS} names algorithms separated by commas, from {all}; \"{name}\" is not one of them"))
        })?;
        if !algorithms.contains(&algorithm) {
            algorithms.push(algorithm);
        }
    }
    if algorithms.is_empty() {
        return Err(Wrong(format!("{ALGORITHMS} names at least one algorithm, such as ES256,EdDSA")));
    }
    Ok(algorithms)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(algorithms: &str, origin: &str) -> Result<Settings, String> {
        let env = [("PASSKEYS", "on"), (ALGORITHMS, algorithms)].into_iter().collect();
        Settings::read(&env, &origin.parse().unwrap()).map(Option::unwrap).map_err(|Wrong(why)| why)
    }

    #[test]
    fn algorithms_are_a_list_of_known_names() {
        use Algorithm::{EdDsa, Es256, MlDsa44, MlDsa65, MlDsa87, Rs256};
        for (names, algorithms) in [
            ("", vec![Es256, EdDsa]),
            ("  ", vec![Es256, EdDsa]),
            ("rs256, es256,,RS256", vec![Rs256, Es256]),
            ("ML-DSA-44,ML-DSA-65,ML-DSA-87,EdDSA", vec![MlDsa44, MlDsa65, MlDsa87, EdDsa]),
        ] {
            assert_eq!(read(names, "https://tilee.example").unwrap().algorithms, algorithms, "{names}");
        }
        let all = "ES256, EdDSA, RS256, ML-DSA-44, ML-DSA-65, ML-DSA-87";
        let unknown = format!("PASSKEY_ALGORITHMS names algorithms separated by commas, from {all}; \"ES384\" is not one of them");
        assert_eq!(read("ES256,ES384", "https://tilee.example").unwrap_err(), unknown);
        assert_eq!(read(",", "https://tilee.example").unwrap_err(), "PASSKEY_ALGORITHMS names at least one algorithm, such as ES256,EdDSA");
    }

    #[test]
    fn they_need_an_address_that_browsers_make_passkeys_for() {
        for (address, origin, host) in [
            ("https://Tilee.example/", "https://tilee.example", "tilee.example"),
            ("https://tilee.example:8443", "https://tilee.example:8443", "tilee.example"),
            ("http://localhost:4600", "http://localhost:4600", "localhost"),
            ("http://board.localhost:4600", "http://board.localhost:4600", "board.localhost"),
        ] {
            assert_eq!(read("", address).unwrap().site, Site { origin: origin.into(), host: host.into() });
        }
        for address in ["http://192.168.1.5:4600", "https://192.168.1.5", "https://[::1]:4600", "https://board"] {
            assert!(read("", address).unwrap_err().starts_with("PASSKEYS=on needs PUBLIC_ORIGIN with a host name"), "{address}");
        }
        assert!(read("", "http://tilee.example").unwrap_err().starts_with("PASSKEYS=on needs PUBLIC_ORIGIN on https"));
    }

    #[test]
    fn a_server_without_passkeys_does_not_mind_the_rest() {
        let env = [(ALGORITHMS, "no such thing")].into_iter().collect();
        assert_eq!(Settings::read(&env, &"http://192.168.1.5".parse().unwrap()).unwrap(), None);
    }
}
