//! The values of secrets in files that would leave the workspace.

use tilee_rules::json;
use tilee_rules::secrets::SecretName;
use tilee_rules::text::units;

/// A shorter value is not looked for: it would be found in ordinary text.
const LEAST: usize = 8;

/// The values that there were when it was made. They are found as they are, and as they stand in JSON and in an address.
pub struct Values(Vec<(String, SecretName)>);

impl Values {
    pub(super) fn of<'a>(secrets: impl Iterator<Item = (&'a SecretName, &'a str)>) -> Self {
        let mut forms = Vec::new();
        for (name, value) in secrets.filter(|(_, value)| units(value) >= LEAST) {
            let quoted = json::quoted(value);
            for form in [value.to_owned(), quoted[1..quoted.len() - 1].to_owned(), in_address(value)] {
                if !forms.iter().any(|(known, _)| *known == form) {
                    forms.push((form, name.clone()));
                }
            }
        }
        // A value may be a part of another one.
        forms.sort_by_key(|(form, _)| std::cmp::Reverse(form.len()));
        Self(forms)
    }

    /// The secret whose value is in a text.
    pub fn first_in(&self, text: &str) -> Option<&SecretName> {
        self.0.iter().find(|(form, _)| text.contains(form.as_str())).map(|(_, name)| name)
    }

    /// Every secret whose value is in a text, each with the line where it is first.
    pub fn lines_in(&self, text: &str) -> Vec<(usize, &SecretName)> {
        let mut found: Vec<(usize, &SecretName)> = Vec::new();
        for (at, name) in self.0.iter().filter_map(|(form, name)| Some((text.find(form.as_str())?, name))) {
            match found.iter_mut().find(|(_, known)| *known == name) {
                Some((first, _)) => *first = at.min(*first),
                None => found.push((at, name)),
            }
        }
        found.sort_unstable();
        found.into_iter().map(|(at, name)| (1 + text[..at].matches('\n').count(), name)).collect()
    }

    /// A text with the secret's name in the place of each value.
    pub fn taken_out_of(&self, text: &str) -> String {
        self.0.iter().fold(text.to_owned(), |text, (form, name)| text.replace(form.as_str(), &format!("[secret {name}]")))
    }
}

#[cfg(test)]
impl Values {
    pub fn one(name: &str, value: &str) -> Self {
        Self::of([(&name.try_into().unwrap(), value)].into_iter())
    }
}

/// As `encodeURIComponent` writes it.
fn in_address(value: &str) -> String {
    let plain = |byte: u8| byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte);
    value.bytes().map(|byte| if plain(byte) { char::from(byte).to_string() } else { format!("%{byte:02X}") }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_value_is_found_in_each_of_its_forms() {
        let name = |name: &str| SecretName::try_from(name).unwrap();
        let (key, long, short) = (name("API_KEY"), name("LONGER"), name("SHORT"));
        let values = Values::of([(&key, "p\"ss wörd/1"), (&long, "xx p\"ss wörd/1 xx"), (&short, "1234567")].into_iter());
        for text in ["= p\"ss wörd/1;", r#"{"key":"p\"ss wörd/1"}"#, "?key=p%22ss%20w%C3%B6rd%2F1&x"] {
            assert_eq!(values.first_in(text), Some(&key), "{text}");
            assert!(values.taken_out_of(text).contains("[secret API_KEY]"), "{text}");
        }
        assert_eq!((values.first_in("1234567"), values.first_in("p\"ss wörd")), (None, None));
        let text = "one\np\"ss wörd/1\nxx p\"ss wörd/1 xx p\"ss wörd/1";
        assert_eq!(values.lines_in(text), [(2, &key), (3, &long)]);
        assert_eq!(values.taken_out_of(text), "one\n[secret API_KEY]\n[secret LONGER] [secret API_KEY]");
        assert_eq!(values.taken_out_of("nothing"), "nothing");
    }
}
