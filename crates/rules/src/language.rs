use crate::checked::words;

words! {
    /// A language that Tilee speaks: the page, its mails and its messages. English is the one it falls back to.
    #[derive(Default)]
    Language, "a language that Tilee speaks" {
        #[default]
        En = "en",
        De = "de",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn has_one_name_everywhere() {
        for language in Language::ALL {
            assert_eq!(language.as_str().parse(), Ok(language));
            assert_eq!(serde_json::to_value(language).unwrap(), language.to_string());
        }
        assert_eq!("EN".parse::<Language>().unwrap_err().to_string(), "not a language that Tilee speaks");
    }
}
