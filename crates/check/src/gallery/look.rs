//! A look of a gallery: colours, a font, corners and a shadow that anybody can take for their board, with a card that shows
//! it. In the gallery it is one file, `looks/<name>.json`. A hub gets all of them at once, in the list `looks.json`.

use std::collections::HashSet;

use schemars::JsonSchema;
use serde::Serialize;
use serde_json::{Map, Value, json};
use tilee_rules::hash::Sha256;
use tilee_rules::json::{file_text, parse, stringify, whole};
use tilee_rules::names::TileName;
use tilee_rules::taken::File;
use tilee_rules::theme::{LookValues, OwnLook};
use tilee_rules::{say, text};

use super::{Card, NotListed, VERSION, Worded, Words, Wrong, is_licence, other_field, version};
use crate::private::private_lines;
use crate::problem::{MOST, Problem, Reason};

/// A look that is as it should be.
#[derive(Clone, Debug, PartialEq)]
pub struct Look {
    pub name: String,
    /// It grows with every change.
    pub version: u32,
    /// Its licence, by the name that SPDX has for it.
    pub licence: String,
    /// The name that whoever made it wants to be credited by.
    pub credit: Option<String>,
    /// The look that it was made from, if that was another one of the gallery.
    pub after: Option<After>,
    /// What its card says of it.
    pub words: Worded<Words>,
    /// The look itself, as whoever takes it gets it.
    pub own: OwnLook,
}

/// Another look, by what it is called, and whoever is credited for it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[schemars(rename = "LookAfter")]
pub struct After {
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub credit: Option<String>,
}

/// What a gallery has of looks. One that is wrong keeps no other from being shown.
#[derive(Clone, Debug, PartialEq)]
pub struct Looks(pub Vec<Result<Look, NotListed>>);

impl Looks {
    pub const FILE: &str = "looks.json";
    pub const MAX_BYTES: usize = 1024 * 1024;
    const FORMAT: i64 = 1;
    const MOST: usize = 500;

    /// Reads a `looks.json` and judges each look in it. `licence` is the one that the gallery asks for, if it asks for one.
    /// The error is for the administrator of a server that follows the gallery.
    pub fn read(bytes: &[u8], licence: Option<&str>) -> Result<Self, String> {
        if bytes.len() > Self::MAX_BYTES {
            return Err("looks.json is larger than 1 MB".into());
        }
        let value = std::str::from_utf8(bytes).ok().and_then(|text| parse(text).ok()).ok_or("looks.json is not JSON in UTF-8")?;
        let form = || format!("looks.json is not {{ \"format\": {}, \"looks\": [...] }}", Self::FORMAT);
        let fields = value.as_object().filter(|fields| other_field(fields, &["format", "looks"]).is_none()).ok_or_else(form)?;
        let looks = fields.get("looks").and_then(Value::as_array).filter(|_| fields.get("format").and_then(whole) == Some(Self::FORMAT)).ok_or_else(form)?;
        if looks.len() > Self::MOST {
            return Err(format!("looks.json lists {} looks; a hub takes at most {} from one gallery", looks.len(), Self::MOST));
        }
        let looks: Vec<_> = looks.iter().map(|look| Look::listed(look, licence)).collect();
        // A name that stands twice would leave open which of the two is meant.
        let mut names = HashSet::new();
        for name in looks.iter().filter_map(|look| look.as_ref().map_or_else(|not| not.name.as_deref(), |look| Some(&look.name))) {
            if !names.insert(name) {
                return Err(format!("looks.json lists {name} twice"));
            }
        }
        Ok(Self(looks))
    }

    /// The `looks.json` of a gallery that has these.
    pub fn text(looks: &[Look]) -> String {
        let mut looks: Vec<_> = looks.iter().collect();
        looks.sort_by(|a, b| a.name.cmp(&b.name));
        let named = |look: &Look| {
            let mut fields = Map::new();
            fields.insert("name".into(), look.name.as_str().into());
            fields.extend(look.fields());
            Value::from(fields)
        };
        file_text(&json!({ "format": Self::FORMAT, "looks": looks.into_iter().map(named).collect::<Vec<_>>() }), None).unwrap_or_default()
    }
}

impl Look {
    /// Of a look's file.
    pub const MAX_BYTES: usize = 8 * 1024;
    const FIELDS: [&str; 7] = ["version", "licence", "credit", "after", "en", "de", "look"];

    /// Where the file of a look is, below the address of its gallery.
    pub fn address(name: &str) -> String {
        format!("looks/{name}.json")
    }

    /// Judges the file of this name in a gallery's `looks/`, as [`Looks::read`] judges what is listed.
    pub fn of_file(file: &str, bytes: &[u8], licence: Option<&str>) -> Result<Self, Vec<Problem>> {
        let Some(name) = file.strip_suffix(".json").filter(|name| TileName::try_from(*name).is_ok()) else {
            return Err(vec![Problem::new(&crate::problem::shown_name(file), None, Reason::Name, say!("gallery.problem.look_name", name = text::first_units(file, 60)))]);
        };
        let not_accepted = |problem: String| vec![not_accepted(name, &problem)];
        if bytes.len() > Self::MAX_BYTES {
            return Err(not_accepted(format!("it is larger than {} KB", Self::MAX_BYTES / 1024)));
        }
        let value =
            std::str::from_utf8(bytes).map_err(|_| "it is not text in UTF-8".to_owned()).and_then(|text| parse(text).map_err(|error| format!("it is not valid JSON: {error}")));
        let value = value.map_err(not_accepted)?;
        let fields = value.as_object().ok_or_else(|| vec![self::not_accepted(name, "it must be an object")])?;
        Self::read(name, fields, licence)
    }

    /// Judges one that somebody is to share, by what they say of it.
    pub fn new(name: &TileName, version: u32, credit: Option<&str>, after: Option<After>, words: Worded<Words>, values: &LookValues) -> Result<Self, Vec<Problem>> {
        let mut fields = Map::new();
        fields.insert("version".into(), version.into());
        fields.insert("licence".into(), super::LICENCE.into());
        fields.extend(credit.map(|credit| ("credit".to_owned(), credit.into())));
        fields.extend(after.map(|after| ("after".to_owned(), json!(after))));
        fields.insert("en".into(), json!(words.en));
        fields.extend(words.de.map(|de| ("de".to_owned(), json!(de))));
        fields.insert("look".into(), values.fields().into());
        Self::read(name, &fields, None)
    }

    /// One of a list.
    fn listed(value: &Value, licence: Option<&str>) -> Result<Self, NotListed> {
        let name = value.get("name").and_then(Value::as_str).filter(|name| TileName::try_from(*name).is_ok());
        let problems = match (name, value.as_object()) {
            (Some(name), Some(fields)) => {
                let mut fields = fields.clone();
                fields.shift_remove("name");
                match Self::read(name, &fields, licence) {
                    Ok(look) => return Ok(look),
                    Err(problems) => problems,
                }
            }
            _ => vec![],
        };
        Err(NotListed { name: name.map(str::to_owned), problems })
    }

    fn read(name: &str, fields: &Map<String, Value>, licence: Option<&str>) -> Result<Self, Vec<Problem>> {
        let mut wrong = Wrong::new();
        if let Some(other) = other_field(fields, &Self::FIELDS) {
            wrong.push(format!("it has a field \"{other}\", which the file of a look does not have"));
        }
        let version = version(fields);
        if version.is_none() {
            wrong.push(VERSION.into());
        }
        let its = fields.get("licence").and_then(Value::as_str).filter(|licence| is_licence(licence));
        if its.is_none() {
            wrong.push("\"licence\" must name the licence by its SPDX identifier, such as Apache-2.0".into());
        }
        let credit = fields.get("credit").map(|credit| {
            let credit = credit.as_str().ok_or("\"credit\" must be a name, or left out").and_then(Card::credit);
            credit.map(str::to_owned).map_err(|problem| wrong.push(problem.into())).ok()
        });
        let after = fields.get("after").map(|after| After::read(after).map_err(|problem| wrong.push(problem)).ok());
        let words = Worded::read(fields, OwnLook::TITLE_MAX, &mut wrong);
        let values = fields.get("look").ok_or_else(|| vec!["is required".to_owned()]).and_then(LookValues::read);
        let values = values.map_err(|faults| wrong.extend(faults.iter().map(|fault| format!("\"look\": {fault}")))).ok();
        let own = words.as_ref().zip(values).and_then(|(words, values)| {
            let own = OwnLook::new(&words.en.title, words.de.as_ref().map(|de| de.title.as_str()), values);
            own.map_err(|faults| wrong.extend(faults)).ok()
        });

        let mut problems: Vec<_> = wrong.iter().map(|problem| not_accepted(name, problem)).collect();
        if let (Some(asked), Some(its)) = (licence, its)
            && asked != its
        {
            problems.push(Problem::new(&Self::address(name), None, Reason::Licence, say!("gallery.problem.look_licence", licence = its)));
        }
        problems.extend(private(name, fields));
        problems.truncate(MOST);
        match (version, its, words, own) {
            (Some(version), Some(licence), Some(words), Some(own)) if problems.is_empty() => {
                Ok(Self { name: name.to_owned(), version, licence: licence.to_owned(), credit: credit.flatten(), after: after.flatten(), words, own })
            }
            _ => Err(problems),
        }
    }

    /// The text of its file.
    #[must_use]
    pub fn text(&self) -> String {
        file_text(&self.fields().into(), None).unwrap_or_default()
    }

    /// What tells it from every other state of itself.
    #[must_use]
    pub fn digest(&self) -> Sha256 {
        Sha256::of(stringify(&json!([self.name, self.fields()])))
    }

    /// What is wrong with it for whoever has this version of it already.
    #[must_use]
    pub fn older_than(&self, version: u32) -> Option<Problem> {
        let sentence = || say!("gallery.problem.look_version_lower", listed = version, version = self.version);
        (self.version < version).then(|| Problem::new(&Self::address(&self.name), None, Reason::Version, sentence()))
    }

    fn fields(&self) -> Map<String, Value> {
        let mut fields = Map::new();
        fields.insert("version".into(), self.version.into());
        fields.insert("licence".into(), self.licence.as_str().into());
        fields.extend(self.credit.as_ref().map(|credit| ("credit".to_owned(), credit.as_str().into())));
        fields.extend(self.after.as_ref().map(|after| ("after".to_owned(), json!(after))));
        fields.insert("en".into(), json!(self.words.en));
        fields.extend(self.words.de.as_ref().map(|de| ("de".to_owned(), json!(de))));
        fields.insert("look".into(), self.own.values().fields().into());
        fields
    }
}

impl After {
    fn read(value: &Value) -> Result<Self, String> {
        let form = "\"after\" must be { \"title\", \"credit\" } of the look that this one was made from, or left out";
        let fields = value.as_object().filter(|fields| other_field(fields, &["title", "credit"]).is_none()).ok_or(form)?;
        let title = fields.get("title").and_then(Value::as_str).filter(|title| OwnLook::is_title(title)).ok_or(form)?;
        let credit = fields.get("credit").map(|credit| credit.as_str().ok_or(form).and_then(Card::credit).map(str::to_owned)).transpose()?;
        Ok(Self { title: title.to_owned(), credit })
    }
}

fn not_accepted(name: &str, problem: &str) -> Problem {
    Problem::new(&Look::address(name), None, Reason::LookJson, say!("gallery.problem.look_json", problem = problem))
}

/// An address or a key in what it says of itself, once each. Its values are none of anybody's texts.
fn private(name: &str, fields: &Map<String, Value>) -> Vec<Problem> {
    let mut texts = Vec::new();
    let mut left: Vec<_> = fields.iter().filter(|(field, _)| *field != "look").map(|(_, value)| value).collect();
    while let Some(value) = left.pop() {
        match value {
            Value::String(text) => texts.push(text.as_str()),
            Value::Array(parts) => left.extend(parts),
            Value::Object(parts) => left.extend(parts.values()),
            _ => {}
        }
    }
    let said = File { path: Look::address(name), content: texts.join("\n") };
    let mut reasons: Vec<_> = private_lines(std::slice::from_ref(&said), &Value::Null).into_iter().map(|problem| problem.reason).collect();
    reasons.sort_unstable();
    reasons.dedup();
    let sentence = |reason| if reason == Reason::Email { say!("gallery.problem.look_email") } else { say!("gallery.problem.look_key") };
    reasons.into_iter().map(|reason| Problem::new(&said.path, None, reason, sentence(reason))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn harbour() -> Value {
        let light = json!({ "bg": "#cfe6e6", "surface": "#f7fdfc", "fg": "#06282b", "muted": "#2f5558", "border": "#a9cfce" });
        let dark = json!({ "bg": "#04181c", "surface": "#0c2b31", "fg": "#e3fbf8", "muted": "#9fcac8", "border": "#1d474e" });
        json!({
            "version": 2, "licence": "Apache-2.0", "credit": "Mira", "after": { "title": "Quay", "credit": "Jon" },
            "en": { "title": "Harbour", "description": "Cool water and a warm sail." }, "de": { "title": "Hafen", "description": "Kühles Wasser und ein warmes Segel." },
            "look": { "base": "day", "light": light, "dark": dark, "accent": { "light": "#e4572e", "dark": "#ff9c78" }, "font": "rounded", "radius": 22 },
        })
    }

    fn with(change: impl FnOnce(&mut Value)) -> Result<Look, Vec<Problem>> {
        let mut look = harbour();
        change(&mut look);
        Look::of_file("harbour.json", look.to_string().as_bytes(), Some("Apache-2.0"))
    }

    #[track_caller]
    fn told(judged: Result<Look, Vec<Problem>>) -> Vec<String> {
        let problems = judged.unwrap_err();
        assert!(problems.iter().all(|problem| problem.file == "looks/harbour.json" && problem.line.is_none()));
        problems.iter().map(|problem| format!("{} {}", problem.reason, problem.message.replace("The look is not accepted as it is: ", ""))).collect()
    }

    /// A list with these, each by its name.
    fn list(looks: &[(&str, Value)]) -> String {
        let named = |(name, look): &(&str, Value)| {
            let mut look = look.clone();
            look["name"] = (*name).into();
            look
        };
        json!({ "format": 1, "looks": looks.iter().map(named).collect::<Vec<_>>() }).to_string()
    }

    #[test]
    fn a_look_is_the_same_in_its_file_and_in_the_list() {
        let look = with(|_| ()).unwrap();
        assert_eq!((look.name.as_str(), look.version, look.credit.as_deref(), look.words.en.title.as_str()), ("harbour", 2, Some("Mira"), "Harbour"));
        assert_eq!(Look::of_file("harbour.json", look.text().as_bytes(), None).unwrap(), look);
        let bay = Look { name: "bay".into(), ..look.clone() };
        let written = Looks::text(&[look.clone(), bay.clone()]);
        assert_eq!(Looks::read(written.as_bytes(), Some("Apache-2.0")), Ok(Looks(vec![Ok(bay.clone()), Ok(look.clone())])));
        assert!(written.contains(r##""light": { "bg": "#cfe6e6", "surface""##), "{written}");
        assert_ne!(look.digest(), bay.digest());
        assert_ne!(look.digest(), with(|look| look["credit"] = "Jon".into()).unwrap().digest());
        assert_eq!(look.older_than(2), None);
        assert_eq!(look.older_than(3).unwrap().message, "The gallery offers version 2 of this look, lower than version 3, which this server lists; it keeps that one.");
    }

    #[test]
    fn what_is_wrong_with_a_look_is_said_all_at_once() {
        let left_out = |name: &'static str| with(move |look| _ = look.as_object_mut().unwrap().shift_remove(name));
        assert_eq!(told(left_out("look")), ["look_json \"look\": is required"]);
        assert_eq!(told(left_out("en")), ["look_json \"en\" is required: the card's title and description in English"]);
        assert_eq!((left_out("credit").unwrap().credit, left_out("after").unwrap().after, left_out("de").unwrap().words.de), (None, None, None));
        let wrong = with(|look| {
            look["version"] = 0.into();
            look["css"] = "body {}".into();
            look["credit"] = "@mira".into();
            look["after"] = json!({ "title": "Quay", "address": "https://example.org" });
            look["look"]["accent"]["light"] = "var(--x)".into();
            look["look"]["title"] = "Harbour".into();
        });
        assert_eq!(
            told(wrong),
            [
                "look_json it has a field \"css\", which the file of a look does not have",
                "look_json \"version\" must be a whole number from 1",
                "look_json \"credit\" is a name as its maker wants to be credited, never a handle, a mail address or an address of a site",
                "look_json \"after\" must be { \"title\", \"credit\" } of the look that this one was made from, or left out",
                "look_json \"look\": accent.light must be a hex colour such as \"#4f7cff\"",
                "look_json \"look\": title is not a field of a look",
            ]
        );
        // Nobody can read it, whatever shade its text takes.
        assert_eq!(told(with(|look| look["look"]["light"]["surface"] = "#777777".into())).len(), 1);
        for (title, why) in [
            ("x".repeat(61), "must be 1 to 60 characters"),
            ("a\u{200b}b".into(), "another that does not show"),
            ("\u{3164}".into(), "another that does not show"),
            (" ".into(), "must be 1 to 60"),
        ] {
            let told = told(with(|look| look["de"]["title"] = title.into()));
            assert!(told.len() == 1 && told[0].contains(why), "{told:?}");
        }
    }

    #[test]
    fn a_look_says_nothing_private_and_has_the_licence_of_its_gallery() {
        let private = with(|look| {
            look["en"]["description"] = "Write to mira@example.org or alex@example.org".into();
            look["de"]["title"] = "ghp_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8".into();
        });
        assert_eq!(
            told(private),
            ["email An email address is in what the look says of itself.", "looks_like_key Something in what the look says of itself looks like a key or a password."]
        );
        let other = |look: &mut Value| look["licence"] = "MIT".into();
        assert_eq!(told(with(other)), ["licence The product's gallery takes looks under Apache-2.0 only; this one says MIT."]);
        let mut look = harbour();
        other(&mut look);
        assert_eq!(Look::of_file("harbour.json", look.to_string().as_bytes(), None).unwrap().licence, "MIT");
    }

    #[test]
    fn only_a_small_file_of_a_name_is_a_look() {
        for file in ["Harbour.json", "harbour.txt", "harbour", ".json", "a b.json"] {
            assert_eq!(Look::of_file(file, b"{}", None).unwrap_err()[0].reason, Reason::Name, "{file}");
        }
        for (bytes, why) in [
            (vec![b' '; Look::MAX_BYTES + 1], "it is larger than 8 KB"),
            (vec![0xff], "it is not text in UTF-8"),
            (b"[]".to_vec(), "it must be an object"),
            (b"{".to_vec(), "it is not valid JSON: "),
        ] {
            let told = told(Look::of_file("harbour.json", &bytes, None));
            assert!(told.len() == 1 && told[0].contains(why), "{told:?}");
        }
    }

    #[test]
    fn one_look_that_is_wrong_keeps_no_other_from_being_shown() {
        let mut wrong = harbour();
        wrong["look"]["base"] = "glaze".into();
        let mut unnamed = harbour();
        unnamed["name"] = "No name".into();
        let looks = Looks::read(list(&[("a", harbour()), ("b", wrong), ("No name", unnamed), ("c", harbour())]).as_bytes(), None).unwrap().0;
        assert_eq!(
            looks.iter().map(|look| look.as_ref().map_or_else(|not| not.name.clone(), |look| Some(look.name.clone()))).collect::<Vec<_>>(),
            [Some("a".into()), Some("b".into()), None, Some("c".into())]
        );
        assert_eq!(looks.iter().map(Result::is_ok).collect::<Vec<_>>(), [true, false, false, true]);
        let many: Vec<_> = (0..501).map(|n| (format!("look-{n}"), harbour())).collect();
        let many: Vec<_> = many.iter().map(|(name, look)| (name.as_str(), look.clone())).collect();
        assert_eq!(Looks::read(list(&many[..500]).as_bytes(), None).unwrap().0.iter().filter(|look| look.is_ok()).count(), 500);
        assert_eq!(Looks::read(list(&many).as_bytes(), None), Err("looks.json lists 501 looks; a hub takes at most 500 from one gallery".into()));
        assert_eq!(Looks::read(list(&[("a", harbour()), ("a", json!({}))]).as_bytes(), None), Err("looks.json lists a twice".into()));
        for other in ["[]", r#"{ "format": 2, "looks": [] }"#, r#"{ "format": 1, "looks": [], "ideas": [] }"#, r#"{ "format": 1 }"#] {
            assert_eq!(Looks::read(other.as_bytes(), None), Err("looks.json is not { \"format\": 1, \"looks\": [...] }".into()), "{other}");
        }
        assert_eq!(Looks::read(b"<!doctype html>", None), Err("looks.json is not JSON in UTF-8".into()));
    }
}
