//! What a person's devices say when something waits for them: the sentences of the bell (`shell/src/page/notices`), and where in
//! the page a press leads.

use serde_json::Value;
use tilee_rules::{Language, agents};

/// What a notification says.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Told {
    /// The tile it is about, by the name the board has for it, and by its title.
    pub tile: Option<(String, String)>,
    pub text: String,
    /// The page's path.
    pub opens: String,
}

/// Where a tile is in the page: one of the account's own, or somebody else's (`@anna/plants`).
pub fn place_of(tile: &str) -> String {
    match tile.strip_prefix('@').and_then(|shared| shared.split_once('/')) {
        Some((owner, name)) => format!("/shared/{owner}/{name}"),
        None => format!("/widget/{tile}"),
    }
}

/// What is said of an entry by its facts. `None` for what can wait until the person looks: somebody wants to show them
/// notes, or offers them a tile from another server, which anybody anywhere can.
pub fn one(facts: &Value, language: Language) -> Option<Told> {
    let text = |path: &str| facts.pointer(path).and_then(Value::as_str).unwrap_or_default();
    let is = |path: &str, what: &str| text(path) == what;
    let tile = facts.pointer("/tile/widget").and_then(Value::as_str).map(|name| (name.to_owned(), facts.pointer("/tile/title").and_then(Value::as_str).unwrap_or(name).to_owned()));
    let title = tile.as_ref().map_or("", |(_, title)| title);
    let of_tile = || tile.as_ref().map_or_else(|| "/".to_owned(), |(name, _)| place_of(name));
    let say = |en: String, de: String| match language {
        Language::En => en,
        Language::De => de,
    };
    let (text, opens) = match text("/kind") {
        "routine-proposed" => {
            let routine = text("/routine/title");
            (say(format!("Allow the routine “{routine}”?"), format!("Die Routine „{routine}“ erlauben?")), "/settings/routines".into())
        }
        "routine-wants" => {
            let routine = text("/routine/title");
            (say(format!("{routine} wants to do more"), format!("{routine} bittet um mehr")), "/settings/routines".into())
        }
        "routine-change" => {
            let routine = text("/routine/title");
            (say(format!("Allow the change to {routine}?"), format!("Die Änderung in {routine} erlauben?")), "/settings/routines".into())
        }
        // What it changes stays on the board. The entry in the bell leads to the answer that proposed it.
        "settings-proposal" => (say("Allow this change to your settings?".into(), "Die Änderung deiner Einstellungen erlauben?".into()), "/?notices".into()),
        "job-request" => {
            let job = text("/job");
            (say(format!("The builder wants to start {job}"), format!("Der Builder möchte {job} starten")), of_tile())
        }
        "project-request" => {
            let name = text("/title");
            let said = if is("/change", "add") {
                say(format!("Allow the project {name}?"), format!("Das Projekt {name} erlauben?"))
            } else {
                say(format!("Allow the update of {name}?"), format!("Das Update von {name} erlauben?"))
            };
            (said, "/settings/projects".into())
        }
        "setting-proposal" => {
            let label = |language: &str| facts.pointer(&format!("/label/{language}")).and_then(Value::as_str).filter(|label| !label.is_empty());
            let setting = label(language.as_str()).or_else(|| label("en")).unwrap_or_else(|| text("/setting"));
            let said = if is("/by", "builder") {
                say(format!("The builder suggests a value for “{setting}”"), format!("Der Builder schlägt einen Wert für „{setting}“ vor"))
            } else {
                say(format!("The assistant suggests a value for “{setting}”"), format!("Der Assistent schlägt einen Wert für „{setting}“ vor"))
            };
            (said, "/settings/projects".into())
        }
        "table-grant" => {
            let table = text("/table");
            (say(format!("The assistant wants to write to the table {table}"), format!("Der Assistent möchte in die Tabelle {table} schreiben")), "/settings/database".into())
        }
        "tile-run" => {
            let said = if is("/state", "changed") {
                say(format!("{title} has changed. Allow it at home again?"), format!("{title} hat sich geändert. Zu Hause wieder erlauben?"))
            } else {
                say(format!("Allow {title} to run at home?"), format!("Darf {title} zu Hause laufen?"))
            };
            (said, "/settings/connectors".into())
        }
        // Neither what it changes nor the name of the file leaves the board. The answer is given in the bell.
        "proposed-data" => (say(format!("Allow the change to {title}?"), format!("Die Änderung in {title} erlauben?")), "/?notices".into()),
        "signin" => {
            let agent = agents::label(text("/agent")).unwrap_or_default();
            let said = if facts["ended"] == true {
                say(format!("You’ve been signed out of {agent}"), format!("Deine Anmeldung bei {agent} ist abgelaufen"))
            } else {
                say(format!("You’ll soon be signed out of {agent}"), format!("Deine Anmeldung bei {agent} läuft bald ab"))
            };
            (said, "/settings/agent-sign-in".into())
        }
        "terms" if is("/state", "changed") => {
            (say("This server’s terms of use have changed".into(), "Die Nutzungsbedingungen dieses Servers haben sich geändert".into()), "/".into())
        }
        "terms" => (say("This server has terms of use".into(), "Dieser Server hat Nutzungsbedingungen".into()), "/".into()),
        "address" => (say("Add e-mail address".into(), "E-Mail-Adresse hinzufügen".into()), "/settings/e-mail-address".into()),
        // The tile opens with the question at its top.
        "ask" => {
            let (name, asked) = (text("/ask/asker"), text("/ask/text"));
            (say(format!("{name} asks: {asked}"), format!("{name} fragt: {asked}")), of_tile())
        }
        "ask-prepared" => {
            let (routine, asked) = (text("/prepared/routine"), text("/prepared/text"));
            (say(format!("“{routine}” has prepared a question: {asked}"), format!("„{routine}“ hat eine Frage vorbereitet: {asked}")), of_tile())
        }
        "wish" => {
            let (name, wished) = (text("/wish/with/name"), text("/wish/text"));
            (say(format!("{name} has a request: {wished}"), format!("{name} wünscht sich: {wished}")), of_tile())
        }
        "built" => (say(format!("Give the others the new version of {title}?"), format!("Den anderen die neue Version von {title} geben?")), of_tile()),
        _ => return None,
    };
    Some(Told { tile, text, opens })
}

/// What is said of several at once.
pub fn several(count: usize, language: Language) -> Told {
    let text = match language {
        Language::En => format!("{count} things wait for you"),
        Language::De => format!("{count} Dinge warten auf dich"),
    };
    Told { tile: None, text, opens: "/".into() }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::Path;

    use serde_json::json;

    use super::*;

    /// The page has the same sentences, in the bell and with their German.
    #[test]
    fn it_says_what_the_bell_says_and_leads_there() {
        let page = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../shell/src");
        let all_in = |folder| fs::read_dir(page.join(folder)).unwrap().map(|file| fs::read_to_string(file.unwrap().path()).unwrap()).collect::<String>();
        let (bell, german) = (all_in("page/notices"), all_in("i18n/de"));
        let (routine, tile) = (json!({ "id": "r", "title": "{routine}" }), json!({ "widget": "plants", "title": "{tile}" }));
        let cases = [
            (json!({ "kind": "routine-proposed", "routine": routine, "tile": null }), "Allow the routine “{routine}”?", "/settings/routines"),
            (json!({ "kind": "routine-wants", "routine": routine, "tile": tile }), "{routine} wants to do more", "/settings/routines"),
            (json!({ "kind": "routine-change", "routine": { "title": "{tile}" }, "tile": null }), "Allow the change to {tile}?", "/settings/routines"),
            (json!({ "kind": "settings-proposal", "settings": ["language"], "by": "assistant" }), "Allow this change to your settings?", "/?notices"),
            (json!({ "kind": "job-request", "tile": tile, "job": "{job}" }), "The builder wants to start {job}", "/widget/plants"),
            (json!({ "kind": "project-request", "title": "{name}", "change": "add" }), "Allow the project {name}?", "/settings/projects"),
            (json!({ "kind": "project-request", "title": "{name}", "change": "update" }), "Allow the update of {name}?", "/settings/projects"),
            (json!({ "kind": "setting-proposal", "setting": "{setting}", "label": null, "by": "builder" }), "The builder suggests a value for “{setting}”", "/settings/projects"),
            (json!({ "kind": "setting-proposal", "label": { "en": "{setting}" }, "by": "assistant" }), "The assistant suggests a value for “{setting}”", "/settings/projects"),
            (json!({ "kind": "table-grant", "table": "{table}" }), "The assistant wants to write to the table {table}", "/settings/database"),
            (json!({ "kind": "tile-run", "tile": tile, "state": "changed" }), "{tile} has changed. Allow it at home again?", "/settings/connectors"),
            (json!({ "kind": "tile-run", "tile": tile, "state": "waits" }), "Allow {tile} to run at home?", "/settings/connectors"),
            (json!({ "kind": "proposed-data", "tile": tile }), "Allow the change to {tile}?", "/?notices"),
            (json!({ "kind": "signin", "agent": "codex", "ended": true }), "You’ve been signed out of {agent}", "/settings/agent-sign-in"),
            (json!({ "kind": "signin", "agent": "codex", "ended": false }), "You’ll soon be signed out of {agent}", "/settings/agent-sign-in"),
            (json!({ "kind": "terms", "state": "changed" }), "This server’s terms of use have changed", "/"),
            (json!({ "kind": "terms", "state": "new" }), "This server has terms of use", "/"),
            (json!({ "kind": "address" }), "Add e-mail address", "/settings/e-mail-address"),
            (
                json!({ "kind": "ask", "ask": { "asker": "{name}", "text": "{text}" }, "tile": { "widget": "@bo/plants", "title": null } }),
                "{name} asks: {text}",
                "/shared/bo/plants",
            ),
            (
                json!({ "kind": "ask-prepared", "prepared": { "routine": "{routine}", "text": "{text}" }, "tile": tile }),
                "“{routine}” has prepared a question: {text}",
                "/widget/plants",
            ),
            (json!({ "kind": "wish", "wish": { "with": { "name": "{name}" }, "text": "{text}" }, "tile": tile }), "{name} has a request: {text}", "/widget/plants"),
            (json!({ "kind": "built", "tile": tile }), "Give the others the new version of {tile}?", "/widget/plants"),
        ];
        for (facts, english, opens) in cases {
            let said = |language| one(&facts, language).unwrap().text.replace("ChatGPT", "{agent}");
            assert_eq!((&said(Language::En)[..], &one(&facts, Language::En).unwrap().opens[..]), (english, opens));
            assert!(bell.contains(&format!("t('{english}'")), "the bell does not say {english}");
            let german_line = format!("  '{english}': '{}',", said(Language::De));
            assert!(german.lines().any(|line| line == german_line), "the page has not {german_line}");
        }
    }

    #[test]
    fn it_names_the_tile_and_a_setting_in_the_persons_language() {
        let ask = json!({ "kind": "ask", "ask": {}, "tile": { "widget": "@bo/plants", "title": null } });
        assert_eq!(one(&ask, Language::En).unwrap().tile, Some(("@bo/plants".into(), "@bo/plants".into())));
        let setting = json!({ "kind": "setting-proposal", "setting": "CITY", "label": { "en": "City", "de": "Stadt" }, "by": "builder" });
        assert_eq!(one(&setting, Language::De).unwrap().text, "Der Builder schlägt einen Wert für „Stadt“ vor");
        assert_eq!(several(3, Language::De).text, "3 Dinge warten auf dich");
    }

    #[test]
    fn nobodys_phone_rings_because_somebody_wants_to_show_them_something() {
        assert_eq!([one(&json!({ "kind": "shown-notes" }), Language::En), one(&json!({ "kind": "tile-offer" }), Language::De)], [None, None]);
    }
}
