//! Whose workspace it is, as far as whatever runs in it has to know: where they are, for what time it is there, and in
//! which language they read.

use std::sync::{Arc, Mutex, PoisonError};

use serde::Deserialize;
use tilee_rules::Language;
use tilee_rules::clock::Zone;

/// A copy of it is the same one.
#[derive(Clone, Default)]
pub struct Person(Arc<Mutex<Is>>);

#[derive(Clone, Default)]
struct Is {
    zone: Zone,
    language: Language,
}

/// What the hub says of them, with what it answers.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Said {
    timezone: String,
    language: String,
}

impl Person {
    /// Takes what the hub says, as far as this runner knows it.
    pub fn is(&self, said: &Said) {
        let mut is = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        is.zone = Zone::named(&said.timezone).unwrap_or_else(|| is.zone.clone());
        is.language = said.language.parse().unwrap_or(is.language);
    }

    pub fn zone(&self) -> Zone {
        self.now().zone
    }

    pub fn language(&self) -> Language {
        self.now().language
    }

    /// For the environment of what runs for them.
    pub fn variables(&self) -> [(String, String); 2] {
        let Is { zone, language } = self.now();
        [("BOARD_TIME_ZONE".to_owned(), zone.name().to_owned()), ("BOARD_LANGUAGE".to_owned(), language.to_string())]
    }

    fn now(&self) -> Is {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn what_the_hub_does_not_say_stays() {
        let person = Person::default();
        let says = |said: serde_json::Value| {
            person.is(&serde_json::from_value(said).unwrap());
            person.variables().map(|(_, value)| value)
        };
        assert_eq!(says(json!({})), ["UTC", "en"]);
        assert_eq!(says(json!({ "timezone": "Europe/Berlin", "language": "de", "widgets": {} })), ["Europe/Berlin", "de"]);
        assert_eq!(says(json!({ "timezone": "Nowhere/Else", "language": "a later one" })), ["Europe/Berlin", "de"]);
        assert_eq!(person.zone().name(), "Europe/Berlin");
    }
}
