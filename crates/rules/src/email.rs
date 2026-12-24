//! E-mail addresses: what counts as one, how two are compared, and how one is shown to somebody who is not to learn it.
//!
//! An address has at most 254 characters and one `@`. In front of it are 1 to 64 printable characters of ASCII, without
//! a space and without any of `"(),:;<>[\]`; behind it is a host of at least two labels, which is taken in any script
//! and kept as ASCII. So no mail server needs to know another form than the oldest one.

use std::fmt;

use url::Host;

use crate::text;

/// An address as its owner typed it, but for its host, which is in lower case and in ASCII. Mails go to it as it is
/// displayed. In whatever case it is typed, it is the same one.
#[derive(Clone)]
pub struct EmailAddress(String);

impl EmailAddress {
    const MAX: usize = 254;
    const LOCAL_MAX: usize = 64;

    /// The address that somebody typed, with or without spaces around it.
    #[must_use]
    pub fn read(typed: &str) -> Option<Self> {
        let typed = text::trim(typed);
        if text::units(typed) > Self::MAX {
            return None;
        }
        let (local, host) = typed.split_once('@')?;
        let is_local = |b: u8| b.is_ascii_graphic() && !b"\"(),:;<>@[\\]".contains(&b);
        if !(1..=Self::LOCAL_MAX).contains(&local.len()) || !local.bytes().all(is_local) {
            return None;
        }
        // A URL would take some of these as a part of itself, and others as nothing.
        if host.contains(|c| text::is_space(c) || matches!(c, '/' | '\\' | '?' | '#' | '@' | '[' | ']' | '%' | ':')) {
            return None;
        }
        let Ok(Host::Domain(host)) = Host::parse(host) else { return None };
        let is_label = |label: &str| {
            let is_inside = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-';
            (1..=63).contains(&label.len()) && label.bytes().all(is_inside) && !label.starts_with('-') && !label.ends_with('-')
        };
        let address = format!("{local}@{host}");
        (host.contains('.') && host.split('.').all(is_label) && address.len() <= Self::MAX).then_some(Self(address))
    }

    /// The form in which it is kept to be found, and compared.
    #[must_use]
    pub fn lookup(&self) -> String {
        self.0.to_ascii_lowercase()
    }

    /// [`Self::lookup`] without what follows a `+` in front of the `@`: `anna+1@example.org` and `anna+2@example.org`
    /// reach one mailbox, and what may be sent to it is counted once.
    #[must_use]
    pub fn mailbox(&self) -> String {
        let lookup = self.lookup();
        match lookup.split_once('@') {
            Some((local, host)) => match local.split_once('+') {
                Some((name, _)) if !name.is_empty() => format!("{name}@{host}"),
                _ => lookup,
            },
            None => lookup,
        }
    }

    #[must_use]
    pub fn host(&self) -> &str {
        self.parts().1
    }

    /// With all but its first letter and its host hidden, `a•••@example.org`. The dots are always three, so that they do
    /// not say how long it is.
    #[must_use]
    pub fn masked(&self) -> String {
        let (local, host) = self.parts();
        format!("{}•••@{host}", text::first(local, 1))
    }

    fn parts(&self) -> (&str, &str) {
        self.0.split_once('@').unwrap_or_default()
    }
}

impl PartialEq for EmailAddress {
    fn eq(&self, other: &Self) -> bool {
        self.0.eq_ignore_ascii_case(&other.0)
    }
}

impl Eq for EmailAddress {}

/// As mails go to it, and as its owner is shown it.
impl fmt::Display for EmailAddress {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// An address is for no log, so that what is printed to look into something hides it.
impl fmt::Debug for EmailAddress {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.masked())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_is_shown_as_typed_and_found_in_any_case() {
        for (typed, shown, lookup) in [
            (" Anna@Example.ORG ", "Anna@example.org", "anna@example.org"),
            ("a.b+c-d_e!#$%&'*/=?^`{|}~@example.org", "a.b+c-d_e!#$%&'*/=?^`{|}~@example.org", "a.b+c-d_e!#$%&'*/=?^`{|}~@example.org"),
            ("anna@bücher.example", "anna@xn--bcher-kva.example", "anna@xn--bcher-kva.example"),
            // The umlaut as a letter and its two dots.
            ("anna@bu\u{308}cher.example", "anna@xn--bcher-kva.example", "anna@xn--bcher-kva.example"),
            ("anna@1.example", "anna@1.example", "anna@1.example"),
        ] {
            let address = EmailAddress::read(typed).unwrap();
            assert_eq!((address.to_string().as_str(), address.lookup().as_str()), (shown, lookup));
            assert_eq!(EmailAddress::read(lookup), Some(address));
        }
        assert!(EmailAddress::read(&format!("{}@{}.example", "a".repeat(64), ["b"; 90].join("."))).is_some());
    }

    #[test]
    fn whatever_else_is_none() {
        let long = [format!("{}@example.org", "a".repeat(65)), format!("a@{}.example", ["b"; 130].join(".")), format!("a@{}.example", "b".repeat(64))];
        let long = long.iter().map(String::as_str);
        for text in [
            "",
            "anna",
            "@example.org",
            "anna@",
            "anna@@example.org",
            "anna@example@org",
            "anna@localhost",
            "anna@192.0.2.1",
            "anna@[192.0.2.1]",
            "anna@example.org:25",
            "an na@example.org",
            "änna@example.org",
            "\"anna\"@example.org",
            "anna@-example.org",
            "anna@example-.org",
            "anna@exa_mple.org",
            "anna@example..org",
            "anna@example.org.",
            "an<na@example.org",
            "anna@.example.org",
            "anna@exa mple.org",
            "anna@example.org/x",
            "anna@%65xample.org",
            "Anna <anna@example.org>",
            "anna@example.org\r\nBcc: ben@example.org",
        ]
        .into_iter()
        .chain(long)
        {
            assert!(EmailAddress::read(text).is_none(), "{text}");
        }
    }

    #[test]
    fn a_mailbox_is_one_whatever_follows_its_plus() {
        let of = |typed| EmailAddress::read(typed).unwrap().mailbox();
        assert_eq!([of("Anna+1@Example.org"), of("anna+1+2@example.org"), of("anna@example.org")], ["anna@example.org"; 3]);
        assert_eq!(of("+anna@example.org"), "+anna@example.org");
    }

    #[test]
    fn hides_who_it_is() {
        let masked = |typed| EmailAddress::read(typed).unwrap().masked();
        assert_eq!([masked("anna@example.org"), masked("a@example.org")], ["a•••@example.org"; 2]);
        assert_eq!(format!("{:?}", EmailAddress::read("anna@example.org")), "Some(a•••@example.org)");
    }
}
