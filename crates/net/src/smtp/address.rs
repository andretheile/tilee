//! E-mail addresses. A value of [`MailAddress`] is one that a mail can go to.

use std::fmt;

use url::Host;

const ADDRESS_MOST: usize = 254;
const LOCAL_MOST: usize = 64;

/// An address as it was typed, with its domain in lower case and in ASCII, so that no relay needs more.
#[derive(Clone, PartialEq, Eq, Hash)]
pub struct MailAddress(String);

impl MailAddress {
    pub fn parse(text: &str) -> Option<Self> {
        let (local, domain) = text.trim().split_once('@')?;
        let local_is_one = (1..=LOCAL_MOST).contains(&local.len()) && local.bytes().all(|b| b.is_ascii_graphic() && !b"\"(),:;<>[\\]".contains(&b));
        if !local_is_one || domain.contains(|c: char| c.is_whitespace() || "/\\?#@[]%:".contains(c)) {
            return None;
        }
        // What ends in a number is an address of IPv4 or none at all.
        let Ok(Host::Domain(domain)) = Host::parse(domain) else { return None };
        let labels: Vec<_> = domain.split('.').collect();
        let address = format!("{local}@{domain}");
        (labels.len() >= 2 && labels.into_iter().all(is_label) && address.len() <= ADDRESS_MOST).then_some(Self(address))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    fn domain(&self) -> &str {
        self.0.rsplit_once('@').map_or("", |(_, domain)| domain)
    }
}

fn is_label(label: &str) -> bool {
    let inside = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-';
    (1..=63).contains(&label.len()) && label.bytes().all(inside) && !label.starts_with('-') && !label.ends_with('-')
}

impl fmt::Display for MailAddress {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// An address is for no log, so that what is printed to look into something hides it.
impl fmt::Debug for MailAddress {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "•••@{}", self.domain())
    }
}

/// From whom the mails come, as an operator writes it: `Tilee <no-reply@example.org>` or the address alone.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Sender {
    pub(super) name: String,
    pub(super) address: MailAddress,
}

impl Sender {
    pub fn parse(text: &str) -> Option<Self> {
        let text = text.trim();
        let (name, address) = match text.strip_suffix('>') {
            Some(named) => named.rsplit_once('<')?,
            None => ("", text),
        };
        let name = name.trim();
        let name = name.strip_prefix('"').and_then(|name| name.strip_suffix('"')).unwrap_or(name).trim();
        if name.contains(|c: char| c.is_control() || "\"<>\\".contains(c)) {
            return None;
        }
        Some(Self { name: name.to_owned(), address: MailAddress::parse(address)? })
    }

    pub(super) fn domain(&self) -> &str {
        self.address.domain()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parsed(text: &str) -> Option<String> {
        MailAddress::parse(text).map(|address| address.to_string())
    }

    #[test]
    fn an_address_has_one_form() {
        assert_eq!(parsed(" Anna+x@Example.ORG ").as_deref(), Some("Anna+x@example.org"));
        assert_eq!(parsed("anna@München.example").as_deref(), Some("anna@xn--mnchen-3ya.example"));
        let (longest, too_long) = ("a".repeat(64), "a".repeat(65));
        assert!(parsed(&format!("{longest}@example.org")).is_some());
        for text in [
            "",
            "anna",
            "@example.org",
            "anna@",
            "anna@localhost",
            "anna@example..org",
            "anna@example.org.",
            "anna@-a.org",
            "anna@a_b.org",
            "anna@1.2.3.4",
            "anna@[1.2.3.4]",
            "anna@example.org:25",
            "anna@ben@example.org",
            "an na@example.org",
            "an<na@example.org",
            "\"anna\"@example.org",
            "änna@example.org",
            "anna@example.org\r\nBcc: ben@example.org",
            &format!("{too_long}@example.org"),
            &format!("anna@{}.org", "a.".repeat(130)),
        ] {
            assert_eq!(parsed(text), None, "{text:?}");
        }
        assert_eq!(format!("{:?}", MailAddress::parse("anna@example.org").unwrap()), "•••@example.org");
    }

    #[test]
    fn a_sender_may_have_a_name() {
        let read = |text| Sender::parse(text).map(|sender| (sender.name, sender.address.to_string()));
        let of = |name: &str| Some((name.to_owned(), "no-reply@example.org".to_owned()));
        assert_eq!(read("Tilee <no-reply@example.org>"), of("Tilee"));
        assert_eq!(read("\"Tilee, at home\" <no-reply@example.org>"), of("Tilee, at home"));
        assert_eq!(read("no-reply@example.org"), of(""));
        assert_eq!(read("<no-reply@example.org>"), of(""));
        for text in ["Tilee", "Tilee <>", "Ti\nlee <no-reply@example.org>", "a <b> <no-reply@example.org>", "Tilee no-reply@example.org"] {
            assert_eq!(read(text), None, "{text:?}");
        }
    }
}
