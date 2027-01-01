//! Looks of a person's own: each is a file, `looks/<name>.json`, with [`Values`] that are laid over one of Tilee's looks as
//! its own variants are, and a title. One that was taken from the gallery also says from where, and one that is for this
//! board alone may have [`Css`].

use std::collections::BTreeMap;
use std::sync::Arc;

use schemars::JsonSchema;
use serde::Serialize;
use serde_json::{Map, Value, json};

use super::Style;
use super::css::Css;
use super::looks::Preset;
use super::values::{Fields, Moved, Values};
use crate::Language;
use crate::fields;
use crate::hash::Sha256;
use crate::json;
use crate::names::TileName;
use crate::problems::Problems;
use crate::said::Sentence;
use crate::snapshot::Path;
use crate::text::{code_points, hides_beside_emoji, trim};

/// Of one file: what its parts and its CSS may have, each in the most bytes that JSON takes for it, and room for the rest.
pub const MAX_BYTES: usize = 40 * 1024;
/// Of the id by which the gallery knows a look.
const ENTRY_MAX: usize = 100;

/// A look of a person's own that can be worn.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
pub struct OwnLook {
    title: String,
    /// The title in a language, where it has another one there.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    titles: BTreeMap<Language, String>,
    /// Which of Tilee's looks it is laid over.
    base: Style,
    wears: Worn,
    #[serde(skip_serializing_if = "Option::is_none")]
    from: Option<Taken>,
    #[serde(skip)]
    values: Values,
}

/// What a look of a person's own is drawn from.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(rename = "OwnLookValues")]
pub struct Worn {
    #[serde(flatten)]
    pub(super) preset: Preset,
    /// For its owner alone.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) css: Option<Css>,
}

/// Where a look was taken from.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[schemars(rename = "LookTaken")]
pub struct Taken {
    /// Its id in the gallery.
    pub entry: String,
    pub version: u32,
    /// Whether it has other values by now than it was taken with, or CSS, which no look is taken with.
    pub changed: bool,
}

/// Those of a board, by the names of their files.
#[derive(Clone, Debug, Default)]
pub struct Looks(BTreeMap<TileName, Option<Arc<OwnLook>>>);

impl Looks {
    /// The looks that these files make. What is wrong with one is said, and it cannot be worn.
    pub fn read<'a>(files: impl IntoIterator<Item = (&'a TileName, &'a str)>, problems: &mut Problems) -> Self {
        let mut read = |(name, text): (&TileName, &str)| {
            let look = OwnLook::read(text);
            let faults = look.as_ref().err().into_iter().flatten();
            faults.for_each(|fault| problems.error(&Path::Look(name.clone()).to_string(), Sentence::plain(fault.clone()), ""));
            (name.clone(), look.ok().map(Arc::new))
        };
        Self(files.into_iter().map(&mut read).collect())
    }

    /// Whether there is a file of this name, right or wrong.
    pub fn has(&self, name: &str) -> bool {
        self.0.contains_key(name)
    }

    /// How many files there are, right or wrong.
    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// The look of this name, if it can be worn.
    pub fn get(&self, name: &str) -> Option<&OwnLook> {
        self.0.get(name)?.as_deref()
    }

    /// The same with this one, in the place of what has the name.
    #[must_use]
    pub fn with(mut self, name: TileName, look: OwnLook) -> Self {
        self.0.insert(name, Some(Arc::new(look)));
        self
    }

    /// Those that can be worn.
    pub fn iter(&self) -> impl Iterator<Item = (&TileName, &OwnLook)> {
        self.0.iter().filter_map(|(name, look)| Some((name, look.as_deref()?)))
    }

    /// The look that a theme.json names; why it cannot be worn, if so.
    pub(super) fn named(&self, name: &str) -> Result<(TileName, Arc<OwnLook>), String> {
        match self.0.get_key_value(name) {
            Some((name, Some(look))) => Ok((name.clone(), Arc::clone(look))),
            Some((name, None)) => Err(format!("is \"{name}\", which cannot be worn: {} has to be mended", Path::Look(name.clone()))),
            None => Err(match TileName::try_from(name) {
                Ok(name) => format!("is \"{name}\", and there is no {}", Path::Look(name.clone())),
                Err(_) => "must be the name of a file in looks/, without \".json\"".into(),
            }),
        }
    }
}

impl OwnLook {
    /// Characters.
    pub const TITLE_MAX: usize = 60;

    /// The text of a look's file. Everything that is wrong with it, if it cannot be worn.
    pub fn read(text: &str) -> Result<Self, Vec<String>> {
        if text.len() > MAX_BYTES {
            return Err(vec![format!("has {} bytes; a look may have at most {MAX_BYTES}", text.len())]);
        }
        let value = json::parse(text.strip_prefix('\u{feff}').unwrap_or(text)).map_err(|error| vec![format!("is not valid JSON: {error}")])?;
        let object = value.as_object().ok_or_else(|| vec!["must be a JSON object".to_owned()])?;
        let mut faults = Vec::new();
        let mut file = Fields { object, faults: &mut faults };
        if object.get("version").is_some_and(|version| json::whole(version) != Some(1)) {
            file.faults.push("version must be 1".into());
        }
        let name = file.field("title", title);
        let titles = Language::ALL.into_iter().filter_map(|language| Some((language, title_in(&mut file, language)?))).collect();
        let from = file.choice("from", from);
        let css = file.choice("css", Css::read);
        let values = file.values(|key| ["version", "title", "en", "de", "from", "css"].contains(&key) || key.starts_with('$'));
        let values = Values::readable(values, faults)?;
        // Whatever is not there was a fault.
        let title = name.unwrap_or_default();
        let from = from.map(|(entry, version, sha256)| Taken { entry, version, changed: css.is_some() || sha256 != values.sha256() });
        Ok(Self { title, titles, base: values.base(), wears: Worn { preset: values.preset(), css }, from, values })
    }

    /// A look with these values, by what it is called in English, and perhaps in German.
    pub fn new(en: &str, de: Option<&str>, values: Values) -> Result<Self, Vec<String>> {
        let mut faults = Vec::new();
        let mut named = |language: Language, text: &str| fields::keep(&mut faults, &format!("{language}.title"), Some(title(&text.into())));
        let (title, de) = (named(Language::En, en), de.and_then(|de| named(Language::De, de)));
        let title = title.filter(|_| faults.is_empty()).ok_or(faults)?;
        let titles = de.into_iter().filter(|de| *de != title).map(|de| (Language::De, de)).collect();
        Ok(Self { title, titles, base: values.base(), wears: Worn { preset: values.preset(), css: None }, from: None, values })
    }

    /// Whether a look may be called this.
    pub fn is_title(text: &str) -> bool {
        title(&text.into()).is_ok_and(|title| title == text)
    }

    /// The text of the file that has it on a board, taken from there in that version.
    pub fn file(&self, entry: &str, version: u32) -> String {
        let mut file = Map::new();
        file.insert("version".into(), 1.into());
        file.insert("title".into(), self.title.as_str().into());
        file.extend(self.titles.iter().map(|(language, title)| (language.to_string(), json!({ "title": title }))));
        file.extend(self.values.fields());
        file.insert("from".into(), json!({ "entry": entry, "version": version, "sha256": self.values.sha256() }));
        json::file_text(&file.into(), None).unwrap_or_default()
    }

    /// What it is called for somebody who reads this language.
    pub fn title(&self, language: Language) -> &str {
        self.titles.get(&language).unwrap_or(&self.title)
    }

    pub fn values(&self) -> &Values {
        &self.values
    }

    pub fn taken(&self) -> Option<&Taken> {
        self.from.as_ref()
    }

    /// What the board shows otherwise than the file says it, on solid tiles.
    pub fn moved(&self) -> Vec<Moved> {
        self.values.moved()
    }

    pub(super) fn base(&self) -> Style {
        self.base
    }

    pub(super) fn wears(&self) -> &Worn {
        &self.wears
    }

    /// Whether it has CSS, and so is for this board alone.
    pub fn has_css(&self) -> bool {
        self.wears.css.is_some()
    }
}

/// `"de": { "title": "…" }`
fn title_in(file: &mut Fields<'_>, language: Language) -> Option<String> {
    let words =
        file.choice(language.as_str(), |value| value.as_object().filter(|words| words.keys().all(|key| key == "title")).cloned().ok_or_else(|| "must be { \"title\" }".into()))?;
    fields::keep(file.faults, &format!("{language}.title"), Some(words.get("title").ok_or_else(|| "is required".to_owned()).and_then(title)))
}

fn title(value: &Value) -> Result<String, String> {
    let title = trim(fields::text(Some(value), "a text")?);
    let is_plain = (1..=OwnLook::TITLE_MAX).contains(&code_points(title)) && !hides_beside_emoji(title);
    is_plain.then(|| title.to_owned()).ok_or_else(|| format!("must be one line of 1 to {} characters, all of which show", OwnLook::TITLE_MAX))
}

/// The entry, its version and the hash of its values, as [`OwnLook::file`] writes them.
fn from(value: &Value) -> Result<(String, u32, Sha256), String> {
    let read = || {
        let from = value.as_object().filter(|from| from.len() == 3)?;
        let is_id = |id: &&str| (1..=ENTRY_MAX).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'));
        let entry = from.get("entry")?.as_str().filter(is_id)?;
        let version = from.get("version").and_then(json::whole).filter(|version| *version > 0)?;
        Some((entry.to_owned(), version.try_into().ok()?, from.get("sha256")?.as_str()?.to_owned().try_into().ok()?))
    };
    read().ok_or_else(|| "must stay as it was written when the look was taken, or be left out".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::theme::colour::{BLACK, Colour};
    use crate::theme::looks::Both;
    use crate::theme::values::CONTRAST;
    use crate::theme::{Background, OPACITY_MIN, Softened, Theme};

    /// Numbers by chance, the same ones in every run.
    struct Chance(u64);

    impl Chance {
        fn next(&mut self, below: u32) -> u32 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            u32::try_from(self.0 >> 40).unwrap() % below
        }

        /// A colour whose channels are around `grey`, at most `off` from it.
        fn near(&mut self, grey: u32, off: u32) -> String {
            let mut channel = || (grey + self.next(2 * off + 1)).saturating_sub(off).min(255);
            format!("#{:02x}{:02x}{:02x}", channel(), channel(), channel())
        }
    }

    fn file(base: &str, colours: impl Fn(bool, &mut Chance) -> Value, chance: &mut Chance) -> Value {
        let mut file = json!({ "title": "By chance", "base": base, "light": colours(true, chance), "dark": colours(false, chance) });
        if base != "lines" {
            file["accent"] = json!({ "light": chance.near(128, 128), "dark": chance.near(128, 128) });
        }
        file
    }

    /// What anybody may choose over a look: their own accent, a plate, and tiles that a picture shows through.
    fn check(look: OwnLook) {
        let style = look.base();
        let wears = Some(Arc::new(look));
        for accent in [None, Some(0xffff00), Some(0x0000ff), Some(0x808080)].map(|accent| accent.map(Colour)) {
            for (palette, tile_opacity) in [(None, 1.0), (None, OPACITY_MIN), (None, 0.8), (Some(crate::theme::Plate::Sage), OPACITY_MIN)] {
                let theme = Theme { wears: wears.clone(), accent, palette, tile_opacity, background: Background::Image(Softened::default()), ..Theme::of(style) };
                theme.tokens().check_tinted(CONTRAST);
            }
        }
    }

    #[test]
    fn a_look_reads_everywhere_or_is_none() {
        let mut chance = Chance(0x2545_f491_4f6c_dd1d);
        let (mut worn, mut refused) = (0, 0);
        for round in 0..360 {
            // From colours that anybody would take to ones that nobody can read, with most of them around the edge.
            let off = 8 + round % 60;
            let colours = |light: bool, chance: &mut Chance| {
                let ground = |chance: &mut Chance| {
                    let away = chance.next(90);
                    chance.near(if light { 255 - away } else { away }, off)
                };
                json!({ "bg": ground(chance), "surface": ground(chance), "fg": chance.near(if light { 60 } else { 200 }, 60), "muted": chance.near(128, 100), "border": chance.near(128, 128) })
            };
            match OwnLook::read(&file(["day", "lines", "terminal"][round as usize % 3], colours, &mut chance).to_string()) {
                Ok(look) => {
                    worn += 1;
                    check(look);
                }
                Err(faults) => {
                    refused += 1;
                    assert!(faults.iter().all(|fault| fault.contains(" is too ")), "{faults:?}");
                }
            }
        }
        assert!(worn > 80 && refused > 80, "{worn} worn, {refused} refused");
    }

    #[test]
    fn a_colour_that_shows_in_another_shade_is_named_with_both() {
        let read = |accent: &str| {
            let light = json!({ "bg": "#cfe6e6", "surface": "#f7fdfc", "fg": "#06282b", "muted": "#7f9a9c", "border": "#a9cfce" });
            let dark = json!({ "bg": "#04181c", "surface": "#0c2b31", "fg": "#e3fbf8", "muted": "#d3eceb", "border": "#1d474e" });
            let file = json!({ "title": "Harbour", "base": "day", "light": light, "dark": dark, "accent": { "light": accent, "dark": "#ffd5c6" } });
            OwnLook::read(&file.to_string()).unwrap()
        };
        let moved = read("#e4572e").moved();
        assert_eq!(moved.iter().map(|moved| (moved.field.as_str(), moved.from)).collect::<Vec<_>>(), [("light.muted", Colour(0x7f9a9c)), ("accent.light", Colour(0xe4572e))]);
        let look = read("#e4572e");
        let grounds = [look.wears.preset.palette.light.bg, look.wears.preset.palette.light.surface];
        assert!(moved.iter().all(|moved| grounds.iter().all(|ground| moved.to.contrast(*ground) >= CONTRAST)), "{moved:?}");
        // An accent that nobody chose is the ink, and is not said again.
        assert!(read("#06282b").moved().iter().all(|moved| moved.field == "light.muted"));
    }

    #[test]
    fn a_file_is_small_and_nothing_in_it_gets_out_as_text() {
        let colours = json!({ "bg": "#FFF", "surface": "#fff", "fg": "#000", "muted": "#000", "border": "#ccc" });
        let dark = json!({ "bg": "#000", "surface": "#000", "fg": "#fff", "muted": "#fff", "border": "#333" });
        let look = |more: &str| format!(r#"{{ "$note": "mine", "title": "  Plain ", "base": "day", "light": {colours}, "dark": {dark}{more} }}"#);
        let read = OwnLook::read(&look("")).unwrap();
        assert_eq!((read.title.as_str(), read.wears.preset.palette.light.bg.to_string()), ("Plain", "#ffffff".to_owned()));
        // The accent that nobody chose is the ink.
        assert_eq!(read.wears.preset.accent, Both { light: BLACK, dark: Colour(0xffffff) });
        let refused = |text: &str| OwnLook::read(text).unwrap_err();
        assert_eq!(refused(&look(&" ".repeat(MAX_BYTES))), [format!("has {} bytes; a look may have at most 40960", look("").len() + MAX_BYTES)]);
        assert_eq!(refused("[]"), ["must be a JSON object"]);
        assert!(refused("{")[0].starts_with("is not valid JSON: "));
        for value in ["var(--x)", "url(//example.org)", "#ffff", "#fffffff", "red", "rgb(0 0 0)", "#fff;x", " #fff"] {
            let accent = json!({ "light": value, "dark": "#fff" });
            assert_eq!(refused(&look(&format!(r#", "accent": {accent}"#))), ["accent.light must be a hex colour such as \"#4f7cff\""], "{value}");
        }
        for title in ["", " ", "a\u{202e}b", "a\u{200b}b", "a\nb", "\u{3164}\u{3164}", "\u{2800}", "a\u{e0041}b", &"x".repeat(61)] {
            assert_eq!(refused(&look(&format!(r#", "de": {}"#, json!({ "title": title })))), ["de.title must be one line of 1 to 60 characters, all of which show"], "{title:?}");
        }
        for radius in ["-1", "24.5", "\"4\"", "null"] {
            assert_eq!(refused(&look(&format!(r#", "radius": {radius}"#))), ["radius must be a number from 0 to 24"], "{radius}");
        }
    }
    fn harbour() -> Value {
        let light = json!({ "bg": "#CFE6E6", "surface": "#f7fdfc", "fg": "#06282b", "muted": "#2f5558", "border": "#a9cfce" });
        let dark = json!({ "bg": "#04181c", "surface": "#0c2b31", "fg": "#e3fbf8", "muted": "#9fcac8", "border": "#1d474e" });
        json!({ "base": "day", "light": light, "dark": dark, "accent": { "light": "#e4572e", "dark": "#ff9c78" }, "radius": 22.0 })
    }

    #[test]
    fn a_look_that_was_taken_says_from_where_and_whether_it_changed() {
        let values = Values::read(&harbour()).unwrap();
        let file = OwnLook::new("Harbour", Some("Hafen"), values.clone()).unwrap().file("gl_product_harbour", 3);
        let written = file.replace(&values.sha256().to_string(), "…");
        assert_eq!(
            written,
            r##"{
  "version": 1,
  "title": "Harbour",
  "de": { "title": "Hafen" },
  "base": "day",
  "light": { "bg": "#cfe6e6", "surface": "#f7fdfc", "fg": "#06282b", "muted": "#2f5558", "border": "#a9cfce" },
  "dark": { "bg": "#04181c", "surface": "#0c2b31", "fg": "#e3fbf8", "muted": "#9fcac8", "border": "#1d474e" },
  "accent": { "light": "#e4572e", "dark": "#ff9c78" },
  "radius": 22,
  "from": { "entry": "gl_product_harbour", "version": 3, "sha256": "…" }
}
"##
        );
        let taken = |changed| Some(Taken { entry: "gl_product_harbour".into(), version: 3, changed });
        let look = OwnLook::read(&file).unwrap();
        assert_eq!((look.title(Language::En), look.title(Language::De), look.values()), ("Harbour", "Hafen", &values));
        assert_eq!(look.taken().cloned(), taken(false));
        // Another title is no other look, and neither are the same values written in another way.
        let renamed = file.replace("\"Hafen\"", "\"Meiner\"").replace("\"radius\": 22", "\"radius\": 2.2e1").replace("#ff9c78", "#FF9C78");
        assert_eq!(OwnLook::read(&renamed).unwrap().taken().cloned(), taken(false));
        assert_eq!(OwnLook::read(&file.replace("#ff9c78", "#ffaa88")).unwrap().taken().cloned(), taken(true));
        for (is, wrong) in [("\"version\": 3", "\"version\": 0"), ("gl_product_harbour", "a b"), ("\"sha256\"", "\"hash\""), ("\"entry\"", "\"more\": 1, \"entry\"")] {
            assert_eq!(OwnLook::read(&file.replace(is, wrong)).unwrap_err(), ["from must stay as it was written when the look was taken, or be left out"], "{wrong}");
        }
        assert_eq!(OwnLook::new("a\u{202e}b", Some(""), values).unwrap_err().len(), 2);
    }

    #[test]
    fn values_alone_have_no_other_field() {
        let with = |name: &str, value: Value| {
            let mut look = harbour();
            look[name] = value;
            Values::read(&look).map(|_| ())
        };
        assert_eq!(with("shadow", "line".into()), Ok(()));
        for name in ["title", "$note", "from", "version", "css"] {
            assert_eq!(with(name, 1.into()).unwrap_err(), [format!("{name} is not a field of a look")]);
        }
        assert_eq!(with("shadow", "0 0 9px red".into()).unwrap_err(), ["shadow must be \"none\", \"line\", \"soft\" or \"raised\""]);
        assert_eq!(with("base", "glaze".into()).unwrap_err(), ["base must be \"day\", \"lines\" or \"terminal\""]);
        let (light, dark) = Values::read(&harbour()).unwrap().contrast();
        assert!(light >= CONTRAST && dark >= CONTRAST && light < 21.0, "{light} {dark}");
    }
}
