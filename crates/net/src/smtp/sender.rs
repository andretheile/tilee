use tilee_rules::email::EmailAddress;

/// From whom the mails come, as an operator writes it: `Tilee <no-reply@example.org>` or the address alone.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Sender {
    pub(super) name: String,
    pub(super) address: EmailAddress,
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
        Some(Self { name: name.to_owned(), address: EmailAddress::read(address)? })
    }

    pub(super) fn host(&self) -> &str {
        self.address.host()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
