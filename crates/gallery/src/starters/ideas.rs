//! The product's ideas for a tile, in words that a person can send to the assistant.

use std::collections::HashSet;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_rules::{Language, text};

use super::is_name;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Idea {
    pub id: String,
    en: IdeaWords,
    de: IdeaWords,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct IdeaWords {
    pub title: String,
    pub text: String,
    /// What the assistant is asked.
    pub ask: String,
    /// What the person must have for it, such as a mailbox that is connected.
    pub needs: Option<String>,
}

impl Idea {
    pub fn words(&self, language: Language) -> &IdeaWords {
        match language {
            Language::En => &self.en,
            Language::De => &self.de,
        }
    }
}

/// Reads `ideas.json`.
pub(super) fn read(json: &str) -> Result<Vec<Idea>, String> {
    let ideas: Vec<Idea> = serde_json::from_str(json).map_err(|error| format!("ideas.json: {error}"))?;
    let mut ids = HashSet::new();
    for idea in &ideas {
        let fault = |fault: String| Err(format!("ideas.json: \"{}\"{fault}", idea.id));
        if !is_name(&idea.id) {
            return fault(" is no id: lowercase letters, digits and hyphens, at most 40".into());
        }
        if !ids.insert(&idea.id) {
            return fault(" is there twice".into());
        }
        if idea.en.needs.is_some() != idea.de.needs.is_some() {
            return fault(": \"needs\" must be set in both languages or in neither".into());
        }
        for language in Language::ALL {
            let IdeaWords { title, text, ask, needs } = idea.words(language);
            let fields = [("title", Some(title), 60), ("text", Some(text), 120), ("ask", Some(ask), 300), ("needs", needs.as_ref(), 120)];
            for (field, words, most) in fields {
                if words.is_some_and(|words| text::trim(words).is_empty() || text::units(words) > most) {
                    return fault(format!(": {language}.{field} must be 1 to {most} characters"));
                }
            }
        }
    }
    Ok(ideas)
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    #[test]
    fn an_idea_that_breaks_a_rule_is_told() {
        let words = json!({ "title": "T", "text": "S.", "ask": "A", "needs": null });
        let good = json!({ "id": "x", "en": words, "de": words });
        let with = |language: &str, field: &str, value: Value| {
            let mut idea = good.clone();
            idea[language][field] = value;
            json!([idea])
        };
        assert_eq!(read(&json!([good]).to_string()).unwrap()[0].words(Language::De).ask, "A");
        for (ideas, fault) in [
            (json!([good, good]), "\"x\" is there twice"),
            (with("en", "title", "x".repeat(61).into()), "en.title must be 1 to 60"),
            (with("en", "text", " ".into()), "en.text must be 1 to 120"),
            (with("de", "ask", "x".repeat(301).into()), "de.ask must be 1 to 300"),
            (with("de", "needs", "Ein Konto".into()), "set in both languages or in neither"),
            (with("de", "colour", "red".into()), "unknown field `colour`"),
            (json!([{ "id": "X y", "en": words, "de": words }]), "is no id"),
        ] {
            let told = read(&ideas.to_string()).unwrap_err();
            assert!(told.contains(fault), "{told}");
        }
    }
}
