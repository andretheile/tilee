//! The values of secrets in what would leave the workspace: in files, and in what a script says.

use std::fmt::Display;

use tilee_rules::json;
use tilee_rules::secrets::SecretName;
use tilee_rules::text::units;

/// A shorter value is not looked for in a file: it would be found in ordinary text.
const IN_FILES: usize = 8;
/// What a script says is short, and its person knows what it was given.
const IN_SPEECH: usize = 4;

/// The values that there were when it was made, each with its secret's name. They are found as they are, and as they stand
/// in JSON and in an address.
pub struct Values<N = SecretName>(Vec<(String, N)>);

impl Values {
    pub(super) fn in_files<'a>(secrets: impl Iterator<Item = (&'a SecretName, &'a str)>) -> Self {
        Self::of(IN_FILES, secrets.map(|(name, value)| (name.clone(), value)))
    }
}

impl Values<String> {
    pub(super) fn in_speech<'a>(secrets: impl Iterator<Item = (&'a str, &'a str)>) -> Self {
        Self::of(IN_SPEECH, secrets.map(|(name, value)| (name.to_owned(), value)))
    }

    /// The end of what a script said, with the secret's name in the place of each value. It may begin in the middle of one,
    /// and end in the middle of one when the script was stopped.
    pub fn taken_out_of_end(&self, text: &str) -> String {
        let mut text = self.taken_out_of(text);
        for (form, name) in &self.0 {
            let mark = mark(name);
            let parts = || form.char_indices().map(|(at, _)| at).filter(|&at| at > 0);
            if !text.starts_with(&mark)
                && let Some(end) = parts().map(|at| &form[at..]).find(|end| end.len() >= IN_SPEECH && text.starts_with(end))
            {
                text.replace_range(..end.len(), &mark);
            }
            if !text.ends_with(&mark)
                && let Some(start) = parts().rev().map(|at| &form[..at]).find(|start| start.len() >= IN_SPEECH && text.ends_with(start))
            {
                text.replace_range(text.len() - start.len().., &mark);
            }
        }
        text
    }
}

impl<N: Clone + Display + Ord> Values<N> {
    /// How many bytes at the end of a text may be the beginning of a value. What comes next tells.
    pub fn begun_at_end(&self, text: &str) -> usize {
        let begins = |form: &str| form.char_indices().skip(1).map(|(at, _)| at).filter(|&at| text.ends_with(&form[..at])).max();
        self.0.iter().filter_map(|(form, _)| begins(form)).max().unwrap_or_default()
    }

    fn of<'a>(least: usize, secrets: impl Iterator<Item = (N, &'a str)>) -> Self {
        let mut forms = Vec::new();
        for (name, value) in secrets.filter(|(_, value)| units(value) >= least) {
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
    pub fn first_in(&self, text: &str) -> Option<&N> {
        self.0.iter().find(|(form, _)| text.contains(form.as_str())).map(|(_, name)| name)
    }

    /// Every secret whose value is in a text, each with the line where it is first.
    pub fn lines_in(&self, text: &str) -> Vec<(usize, &N)> {
        let mut found: Vec<(usize, &N)> = Vec::new();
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
        self.0.iter().fold(text.to_owned(), |text, (form, name)| text.replace(form.as_str(), &mark(name)))
    }
}

#[cfg(test)]
impl Values {
    pub fn one(name: &str, value: &str) -> Self {
        Self::in_files([(&name.try_into().unwrap(), value)].into_iter())
    }
}

/// What stands in the place of a value.
fn mark(name: &impl Display) -> String {
    format!("[secret {name}]")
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
        let values = Values::in_files([(&key, "p\"ss wörd/1"), (&long, "xx p\"ss wörd/1 xx"), (&short, "1234567")].into_iter());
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

    #[test]
    fn the_beginning_of_a_value_is_noticed() {
        let values = Values::in_speech([("KEY", "äbc-äbd"), ("PIN", "7777")].into_iter());
        for (text, begun) in [("x äbc-äb", "äbc-äb"), ("äbc-äbc", "äbc"), ("äbc-äbc-ä", "äbc-ä"), ("77", "77"), ("7777", "777"), ("", ""), ("b", "")] {
            assert_eq!(values.begun_at_end(text), begun.len(), "{text}");
        }
    }

    #[test]
    fn what_a_script_said_may_begin_and_end_in_a_value() {
        let values = Values::in_speech([("KEY", "abcd-ëfgh"), ("PIN", "7777"), ("NO", "123")].into_iter());
        for (said, told) in [
            ("d-ëfgh was wrong, so was abcd-ë", "[secret KEY] was wrong, so was [secret KEY]"),
            ("fgh was wrong, so was abc", "fgh was wrong, so was abc"),
            ("7777 and 123 and 777", "[secret PIN] and 123 and 777"),
            ("abcd-ëfgh", "[secret KEY]"),
            ("ëfgh", "[secret KEY]"),
            ("", ""),
        ] {
            assert_eq!(values.taken_out_of_end(said), told, "{said}");
        }
    }
}
