//! The code that makes a machine one of the hub's: a person copies it once from the hub's machine to the
//! new one. It holds everything the new machine needs, its key and its provisioner's token among it, so
//! whoever has it can be that machine until the hub forgets it or makes another.

use std::str::FromStr;

use anyhow::{Context, Result, anyhow, bail};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;

use crate::keys::SecretKey;
use crate::state::Membership;

const MARK: &str = "tilee-machine-1.";

pub struct Code {
    pub membership: Membership,
    /// The token of the machine's provisioner, `bp_…`, as the hub's admin CLI made it.
    pub token: String,
}

/// An address as the other machine calls it: a host and a port.
pub fn check_address(address: &str) -> Result<()> {
    let (host, port) = address.rsplit_once(':').with_context(|| format!("{address:?} has no port: write it as host:port"))?;
    let named = !host.is_empty() && host.chars().all(|c| c.is_ascii_alphanumeric() || ".-:[]_".contains(c));
    if !named || port.parse::<u16>().unwrap_or(0) == 0 {
        bail!("{address:?} is not an address: write it as host:port");
    }
    Ok(())
}

pub fn check_token(token: &str) -> Result<()> {
    match token.strip_prefix("bp_") {
        Some(rest) if rest.len() == 43 && rest.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') => Ok(()),
        _ => bail!("not a provisioner's token (bp_ and 43 url-safe characters)"),
    }
}

impl Code {
    pub fn secret_text(&self) -> String {
        let Membership { name, address, hub, key } = &self.membership;
        let inside = [&name.to_string(), address, &hub.to_string(), &key.secret_text(), &self.token].map(String::as_str).join("\n");
        format!("{MARK}{}", URL_SAFE_NO_PAD.encode(inside))
    }
}

impl FromStr for Code {
    type Err = anyhow::Error;

    /// Reads a code as it was pasted: line breaks and spaces a terminal or a message put in are left out.
    fn from_str(pasted: &str) -> Result<Self> {
        let text: String = pasted.split_whitespace().collect();
        let inside = text.strip_prefix(MARK).with_context(|| format!("this is no code of scripts/machines add: it starts with {MARK}"))?;
        let read = || -> Result<Self> {
            let bytes = URL_SAFE_NO_PAD.decode(inside).map_err(|_| anyhow!("a letter does not belong there"))?;
            let inside = String::from_utf8(bytes).map_err(|_| anyhow!("it holds no text"))?;
            let [name, address, hub, key, token] = inside.split('\n').collect::<Vec<_>>().try_into().map_err(|_| anyhow!("a part is missing"))?;
            check_address(address)?;
            check_token(token)?;
            let key = SecretKey::from_secret_text(key)?;
            Ok(Self { membership: Membership { name: name.parse()?, address: address.to_owned(), hub: hub.parse()?, key }, token: token.to_owned() })
        };
        // Never with the text itself, which is a secret.
        read().context("the code is not whole: copy all of it")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code() -> Code {
        let hub = SecretKey::generate().unwrap().public().unwrap();
        let membership = Membership { name: "east".parse().unwrap(), address: "tilee.example:4443".into(), hub, key: SecretKey::generate().unwrap() };
        Code { membership, token: format!("bp_{}", "a".repeat(43)) }
    }

    #[test]
    fn a_code_is_read_as_it_was_written_also_with_the_breaks_of_a_message() {
        let code = code();
        let text = code.secret_text();
        let broken = format!("  {}\n{} \r\n", &text[..60], &text[60..]);
        for pasted in [&text, &broken] {
            let read: Code = pasted.parse().unwrap();
            assert_eq!(read.secret_text(), text);
            assert_eq!(read.membership.address, "tilee.example:4443");
        }
    }

    #[test]
    fn a_code_cut_short_or_changed_is_refused_without_showing_it() {
        let text = code().secret_text();
        for cut in [16, 40, text.len() / 2, text.len() - 1] {
            let error = format!("{:#}", text[..cut].parse::<Code>().err().expect("refused"));
            assert!(error.contains("not whole"), "{error}");
        }
        for other in ["", "bp_x", "tilee-machine-2.abc"] {
            assert!(other.parse::<Code>().is_err());
        }
    }

    #[test]
    fn addresses_have_a_host_and_a_port() {
        for good in ["tilee.app:4443", "10.0.0.2:4443", "[2001:db8::1]:4443"] {
            assert!(check_address(good).is_ok(), "{good}");
        }
        for bad in ["tilee.app", ":4443", "tilee.app:0", "tilee.app:99999", "https://tilee.app:4443", "a b:1", "a\n:1"] {
            assert!(check_address(bad).is_err(), "{bad:?}");
        }
    }
}
