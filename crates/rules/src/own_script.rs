//! A script that a person puts on their board themselves, without an AI: they write what it does and how often it
//! runs, and its tile shows what it printed. It is a tile like any other (`"kind": "script"`), whose `refresh` the
//! script is, so it runs with the same secrets, limits and notices as every other one.
//!
//! What the person's form has is an [`OwnScript`]; what lies in the tile's folder are its [`files`](OwnScript::files).

use icu_normalizer::DecomposingNormalizerBorrowed;
use icu_properties::CodePointMapData;
use icu_properties::props::{GeneralCategory, GeneralCategoryGroup};
use schemars::JsonSchema;
use serde::Serialize;
use serde_json::{Map, Value, json};

use crate::checked::words;
use crate::hash::Sha256;
use crate::json;
use crate::manifest::Size;
use crate::names::TileName;
use crate::secrets::{self, SecretName};
use crate::taken::{File, MANIFEST};
use crate::text::{code_points, spaced, trim, units};

/// Of what a run of a tile's script printed, so many characters are kept: the end of it.
pub const PRINTED_MAX: usize = 4000;
/// A script has at most so many characters.
pub const CODE_MAX: usize = 64 * 1024;
const TITLE_MAX: usize = 60;

words! {
    #[schemars(rename = "ScriptLanguage")]
    Language, "a language of a script" {
        Python = "python",
        JavaScript = "javascript",
        Shell = "shell",
    }
}

/// A script in which everything is right, as the page's form has it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct OwnScript {
    title: String,
    language: Language,
    code: String,
    every: String,
    /// It also runs while nobody looks at the board, and wakes a workspace that sleeps for it.
    while_asleep: bool,
    secrets: Vec<SecretName>,
}

/// What is wrong with a script, for a developer; the page has a sentence of its own for each code.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum Fault {
    #[error("title has 1 to {TITLE_MAX} characters")]
    Title,
    #[error("language is \"python\", \"javascript\" or \"shell\"")]
    Language,
    #[error("code is the text of the script")]
    Code,
    #[error("code has at most {CODE_MAX} characters")]
    CodeLong,
    #[error("every is a number followed by m, h or d, such as \"1h\"")]
    Every,
    #[error("secrets are names of secrets: capital letters, digits and underscores")]
    Secrets,
}

/// The script of a tile as its workspace shows it, to be changed on the page.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[schemars(rename = "ShownScript")]
pub struct Shown {
    pub script: OwnScript,
    /// The hash of the files that it is from ([`crate::taken::Tile::hash`]). A change is made while they are the same.
    pub base: Sha256,
}

impl Fault {
    pub fn code(self) -> &'static str {
        match self {
            Self::Title => "script_title",
            Self::Language => "script_language",
            Self::Code => "script_code",
            Self::CodeLong => "script_code_long",
            Self::Every => "script_every",
            Self::Secrets => "script_secrets",
        }
    }
}

impl Language {
    fn file(self) -> &'static str {
        match self {
            Self::Python => "refresh.py",
            Self::JavaScript => "refresh.mjs",
            Self::Shell => "refresh.sh",
        }
    }

    /// The first line of its file, which names what runs it.
    fn runs(self) -> &'static str {
        match self {
            Self::Python => "#!/usr/bin/env python3",
            Self::JavaScript => "#!/usr/bin/env node",
            Self::Shell => "#!/usr/bin/env bash",
        }
    }
}

impl OwnScript {
    /// What somebody wrote, or the first thing that is wrong with it.
    pub fn read(value: &Value) -> Result<Self, Fault> {
        let text = |name: &str| value.get(name).and_then(Value::as_str);
        let title = spaced(text("title").unwrap_or_default(), |c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'));
        let title = Some(trim(&title)).filter(|title| (1..=TITLE_MAX).contains(&code_points(title))).ok_or(Fault::Title)?;
        let language = text("language").and_then(|word| word.parse().ok()).ok_or(Fault::Language)?;
        let code = text("code").filter(|code| !trim(code).is_empty() && !code.contains('\0')).ok_or(Fault::Code)?;
        if units(code) > CODE_MAX {
            return Err(Fault::CodeLong);
        }
        let every = text("every").filter(|every| is_span(every)).ok_or(Fault::Every)?;
        Ok(Self {
            title: title.to_owned(),
            language,
            code: code.to_owned(),
            every: every.to_owned(),
            while_asleep: value.get("whileAsleep") == Some(&Value::Bool(true)),
            secrets: secrets(value.get("secrets")).ok_or(Fault::Secrets)?,
        })
    }

    /// The script that is in a tile's files; none when they are no script's, or not in this form any more.
    pub fn of(files: &[File]) -> Option<Self> {
        let manifest = manifest_of(files)?;
        let refresh = manifest.get("refresh")?;
        let language = Language::ALL.into_iter().find(|language| refresh.get("command").is_some_and(|command| *command == format!("./{}", language.file())))?;
        let text = content(files, language.file()).unwrap_or_default();
        let code = text.strip_prefix(language.runs()).and_then(|code| code.strip_prefix('\n')).unwrap_or(text);
        let of_refresh = |name: &str| refresh.get(name).cloned().unwrap_or_default();
        let form = json!({
            "title": manifest.get("title"), "language": language, "code": code,
            "every": of_refresh("every"), "whileAsleep": of_refresh("whileAsleep"), "secrets": of_refresh("secrets"),
        });
        Self::read(&form).ok()
    }

    /// The files of its tile. `now` are those that the tile has, or none for a new one: what the form does not say of a
    /// tile stays as it is.
    pub fn files(&self, now: &[File]) -> [File; 2] {
        let mut manifest = manifest_of(now).unwrap_or_else(|| {
            let new = [("version", json!(1)), ("kind", json!("script")), ("size", json!(Size::default()))];
            new.into_iter().map(|(name, value)| (name.to_owned(), value)).collect()
        });
        let mut refresh = manifest.get("refresh").and_then(Value::as_object).cloned().unwrap_or_default();
        refresh.insert("command".into(), format!("./{}", self.language.file()).into());
        refresh.insert("every".into(), self.every.as_str().into());
        let mut set = |name: &str, value: Value, is: bool| {
            if is {
                refresh.insert(name.into(), value);
            } else {
                refresh.shift_remove(name);
            }
        };
        set("whileAsleep", true.into(), self.while_asleep);
        set("secrets", json!(self.secrets), !self.secrets.is_empty());
        manifest.insert("title".into(), self.title.as_str().into());
        manifest.insert("refresh".into(), refresh.into());
        // A browser's line ends are not an interpreter's, whose first line may not end with a carriage return.
        let code = self.code.replace("\r\n", "\n").replace('\r', "\n");
        let runs = if code.starts_with("#!") { String::new() } else { format!("{}\n", self.language.runs()) };
        [
            File { path: MANIFEST.into(), content: json::stringify_indented(&manifest.into()) + "\n" },
            File { path: self.language.file().into(), content: format!("{runs}{}\n", code.trim_end_matches('\n')) },
        ]
    }

    pub fn title(&self) -> &str {
        &self.title
    }

    /// The name for a new tile of it, made of the letters and digits of its title: `grosse-der-dateien`.
    pub fn tile_name(&self) -> TileName {
        let is_mark = |c: char| GeneralCategoryGroup::Mark.contains(CodePointMapData::<GeneralCategory>::new().get(c));
        let plain = DecomposingNormalizerBorrowed::new_nfkd().normalize(&self.title).to_lowercase().replace('ß', "ss").replace(is_mark, "");
        let mut name = spaced(&plain, |c| !c.is_ascii_lowercase() && !c.is_ascii_digit()).replace(' ', "-");
        name.truncate(30);
        name.trim_matches('-').try_into().unwrap_or_else(|_| "script".try_into().expect("this is a tile's name"))
    }
}

impl Shown {
    /// What a workspace answered, checked; none when it is no script.
    pub fn read(value: &Value) -> Option<Self> {
        let base = value.get("base")?.as_str()?.try_into().ok()?;
        Some(Self { script: OwnScript::read(value.get("script")?).ok()?, base })
    }
}

/// The `widget.json` of a script's tile.
fn manifest_of(files: &[File]) -> Option<Map<String, Value>> {
    let Ok(Value::Object(manifest)) = json::parse(content(files, MANIFEST)?) else { return None };
    (manifest.get("kind")? == "script" && manifest.get("refresh")?.is_object()).then_some(manifest)
}

fn content<'a>(files: &'a [File], name: &str) -> Option<&'a str> {
    files.iter().find(|file| file.path == name).map(|file| &*file.content)
}

/// `5m`, `1h`, `7d`: how often a script may run at all is said where a `widget.json` is read.
fn is_span(text: &str) -> bool {
    let Some(number) = text.strip_suffix(['m', 'h', 'd']) else { return false };
    (1..=6).contains(&number.len()) && !number.starts_with('0') && number.bytes().all(|b| b.is_ascii_digit())
}

fn secrets(value: Option<&Value>) -> Option<Vec<SecretName>> {
    let list = match value {
        None | Some(Value::Null) => return Some(Vec::new()),
        Some(value) => value.as_array().filter(|list| list.len() <= secrets::MAX)?,
    };
    let mut names: Vec<SecretName> = Vec::new();
    for name in list {
        let name = name.as_str()?.try_into().ok()?;
        if !names.contains(&name) {
            names.push(name);
        }
    }
    Some(names)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn form(more: Value) -> Value {
        let mut form = json!({ "title": "Größe der Dateien", "language": "python", "code": "print(\"7 files\")\n", "every": "1h", "whileAsleep": true, "secrets": [] });
        form.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        form
    }

    fn script(more: Value) -> OwnScript {
        OwnScript::read(&form(more)).unwrap()
    }

    #[test]
    fn is_read_back_from_its_files_as_it_was_written() {
        for language in Language::ALL {
            let script = script(json!({ "language": language, "secrets": ["API_KEY", "API_KEY"], "whileAsleep": false }));
            assert_eq!(json!(script), form(json!({ "language": language, "secrets": ["API_KEY"], "whileAsleep": false })));
            let files = script.files(&[]);
            assert!(files[1].content.starts_with("#!/usr/bin/env "));
            assert_eq!(OwnScript::of(&files), Some(script));
        }
        // A first line of the person's own stays, and a browser's line ends do not reach what runs it.
        let own = script(json!({ "code": "#!/usr/bin/env -S python3 -I\r\nprint(1)\r\n\n" }));
        assert_eq!(own.files(&[])[1], File { path: "refresh.py".into(), content: "#!/usr/bin/env -S python3 -I\nprint(1)\n".into() });
    }

    #[test]
    fn is_refused_by_the_first_thing_that_is_wrong() {
        for (wrong, fault) in [
            (json!({ "title": " \u{7} ", "every": "" }), Fault::Title),
            (json!({ "title": "x".repeat(61) }), Fault::Title),
            (json!({ "language": "toString" }), Fault::Language),
            (json!({ "code": " \n" }), Fault::Code),
            (json!({ "code": "a\0b" }), Fault::Code),
            (json!({ "code": "x".repeat(CODE_MAX + 1) }), Fault::CodeLong),
            (json!({ "every": "0m" }), Fault::Every),
            (json!({ "every": "1234567m" }), Fault::Every),
            (json!({ "every": "hourly" }), Fault::Every),
            (json!({ "secrets": ["BOARD_TOKEN"] }), Fault::Secrets),
            (json!({ "secrets": "API_KEY" }), Fault::Secrets),
        ] {
            assert_eq!(OwnScript::read(&form(wrong)), Err(fault));
        }
        assert_eq!(OwnScript::read(&Value::Null), Err(Fault::Title));
        assert_eq!((Fault::CodeLong.code(), Fault::CodeLong.to_string()), ("script_code_long", "code has at most 65536 characters".into()));
    }

    #[test]
    fn a_change_leaves_what_the_form_does_not_say() {
        let new = script(json!({})).files(&[]);
        let text = r#"{
  "version": 1,
  "kind": "script",
  "size": {
    "w": 4,
    "h": 3
  },
  "title": "Größe der Dateien",
  "refresh": {
    "command": "./refresh.py",
    "every": "1h",
    "whileAsleep": true
  }
}
"#;
        assert_eq!(new[0], File { path: "widget.json".into(), content: text.into() });
        let own = json!({ "title": "Old", "size": { "w": 12, "h": 1 }, "kind": "script", "refresh": { "window": { "from": "07:00" }, "command": "./refresh.sh", "every": "5m", "secrets": ["KEY"] } });
        let changed = script(json!({ "whileAsleep": false })).files(&[File { path: "widget.json".into(), content: own.to_string() }]);
        let is = json!({ "title": "Größe der Dateien", "size": { "w": 12, "h": 1 }, "kind": "script", "refresh": { "window": { "from": "07:00" }, "command": "./refresh.py", "every": "1h" } });
        assert_eq!(json::parse(&changed[0].content).unwrap(), is);
    }

    #[test]
    fn only_a_tile_in_this_form_has_one() {
        let of = |manifest: Value| OwnScript::of(&[File { path: "widget.json".into(), content: manifest.to_string() }, File { path: "refresh.sh".into(), content: "date".into() }]);
        let right = json!({ "title": "Date", "kind": "script", "refresh": { "command": "./refresh.sh", "every": "1h" } });
        assert_eq!(of(right.clone()).map(|script| script.code), Some("date".into()));
        for (field, other) in [
            ("kind", json!("widget")),
            ("title", json!(null)),
            ("refresh", json!({ "command": "./other.sh", "every": "1h" })),
            ("refresh", json!({ "command": "./refresh.py", "every": "1h" })),
        ] {
            let mut manifest = right.clone();
            manifest[field] = other;
            assert_eq!(of(manifest), None);
        }
        assert_eq!(OwnScript::of(&[]), None);
    }

    #[test]
    fn a_new_tile_is_called_as_its_title() {
        for (title, name) in
            [("Größe der Dateien", "grosse-der-dateien"), ("天気", "script"), ("  Ämter & Co. ", "amter-co"), (&"ab ".repeat(20), "ab-ab-ab-ab-ab-ab-ab-ab-ab-ab"), ("№ 7", "no-7")]
        {
            assert_eq!(&*script(json!({ "title": title })).tile_name(), name);
        }
    }

    #[test]
    fn what_a_workspace_shows_is_checked() {
        let shown = json!({ "script": form(json!({})), "base": "0".repeat(64) });
        assert_eq!(json!(Shown::read(&shown)), shown);
        for wrong in [json!({ "script": form(json!({ "every": "" })), "base": "0".repeat(64) }), json!({ "script": form(json!({})), "base": "0" }), json!(null)] {
            assert_eq!(Shown::read(&wrong), None);
        }
    }
}
