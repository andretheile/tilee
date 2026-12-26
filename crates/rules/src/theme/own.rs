//! Looks of a person's own: each is a file, `looks/<name>.json`, with values that are laid over one of Tilee's looks as its
//! own variants are.
//!
//! Such a file may come from anybody, and what it says covers the whole page, with the buttons that allow something. So it
//! holds values and nothing else, and none of its text gets into a page's or a tile's style: a colour becomes a number, a
//! font and a shadow one of Tilee's. What says a state (overdue, done) is not in it, but the base's, so that no look can
//! hide it. And a look whose text cannot be made to read at 7:1 is none.

use std::borrow::Cow;
use std::collections::BTreeMap;
use std::sync::Arc;

use schemars::JsonSchema;
use serde::Serialize;
use serde_json::{Map, Value};

use super::colour::{BLACK, Colour};
use super::looks::{Both, Look, Palette, Preset, Setting};
use super::tokens::{self, Text};
use super::{Font, OPACITY_MIN, RADIUS_MAX, Scheme, Style};
use crate::Language;
use crate::fields::{self, keep, one_of};
use crate::json;
use crate::names::TileName;
use crate::problems::Problems;
use crate::said::Sentence;
use crate::snapshot::Path;
use crate::text::{code_points, first_units, is_control_or_invisible, trim};

/// Of one file.
pub const MAX_BYTES: usize = 4 * 1024;
const TITLE_MAX: usize = 60;
/// What all its text keeps.
const CONTRAST: f64 = 7.0;
/// The looks that it can be made from: those that have variants, so their drawing follows other colours.
const BASES: [Style; 3] = [Style::Day, Style::Lines, Style::Terminal];

/// A look of a person's own that can be worn.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
pub struct OwnLook {
    title: String,
    /// The title in a language, where it has another one there.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    titles: BTreeMap<Language, String>,
    /// Which of Tilee's looks it is laid over.
    base: Style,
    #[serde(rename = "wears")]
    preset: Preset,
}

/// Those of a board, by the names of their files.
#[derive(Clone, Debug, Default)]
pub struct Looks(BTreeMap<TileName, Option<Arc<OwnLook>>>);

/// A colour of a look's file that the board shows in another shade, because nobody could read this one.
#[derive(Debug, PartialEq, Serialize)]
pub struct Moved {
    /// `accent.light`
    field: String,
    from: Colour,
    to: Colour,
}

/// How a tile stands out from the page.
#[derive(Clone, Copy)]
enum Shadow {
    None,
    Line,
    Soft,
    Raised,
}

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
    /// The text of a look's file. Everything that is wrong with it, if it cannot be worn.
    pub fn read(text: &str) -> Result<Self, Vec<String>> {
        if text.len() > MAX_BYTES {
            return Err(vec![format!("has {} bytes; a look may have at most {MAX_BYTES}", text.len())]);
        }
        let value = json::parse(text.strip_prefix('\u{feff}').unwrap_or(text)).map_err(|error| vec![format!("is not valid JSON: {error}")])?;
        let object = value.as_object().ok_or_else(|| vec!["must be a JSON object".to_owned()])?;
        let mut faults = Vec::new();
        let read = File { object, faults: &mut faults }.read();
        let Some(look) = read.filter(|_| faults.is_empty()) else { return Err(faults) };
        let faults: Vec<_> = [Scheme::Light, Scheme::Dark].into_iter().filter_map(|scheme| unreadable(&look, scheme)).collect();
        if faults.is_empty() { Ok(look) } else { Err(faults) }
    }

    /// What the board shows otherwise than the file says it, on solid tiles.
    pub fn moved(&self) -> Vec<Moved> {
        let of = |scheme: Scheme| {
            let (name, palette, accent) = (scheme.name(), self.preset.palette.get(scheme), *self.preset.accent.get(scheme));
            let text = self.text(scheme, 1.0);
            let moved = |field: String, from: Colour, to: Colour| (from != to).then_some(Moved { field, from, to });
            // An accent that is the ink is said with the ink.
            let accent = if accent == palette.fg { None } else { moved(format!("accent.{name}"), accent, text.accent) };
            [moved(format!("{name}.fg"), palette.fg, text.fg), moved(format!("{name}.muted"), palette.muted, text.muted), accent]
        };
        [Scheme::Light, Scheme::Dark].into_iter().flat_map(of).flatten().collect()
    }

    /// Its text in one of the two, on tiles that are this solid.
    fn text(&self, scheme: Scheme, opacity: f64) -> Text {
        let palette = self.preset.palette.get(scheme);
        Text::on(tokens::grounds(palette, opacity, scheme), palette, *self.preset.accent.get(scheme), CONTRAST, scheme.toward_ink(), true)
    }

    pub(super) fn base(&self) -> Style {
        self.base
    }

    pub(super) fn preset(&self) -> &Preset {
        &self.preset
    }
}

/// The fields of a file while they are read.
struct File<'a> {
    object: &'a Map<String, Value>,
    faults: &'a mut Vec<String>,
}

impl File<'_> {
    fn read(mut self) -> Option<OwnLook> {
        let base = self.field("base", |value| word(&BASES, value).ok_or_else(|| format!("must be {}", one_of(BASES))));
        if self.object.get("version").is_some_and(|version| json::whole(version) != Some(1)) {
            self.faults.push("version must be 1".into());
        }
        let title = self.field("title", title);
        let titles = Language::ALL.into_iter().filter_map(|language| Some((language, self.title_in(language)?))).collect();
        let [light, dark] = ["light", "dark"].map(|scheme| self.colours(scheme, ["bg", "surface", "fg", "muted", "border"]));
        // What a look brings itself no variant of it has either.
        let look = base.map(Style::look);
        let takes = |setting: &Setting| look.is_none_or(|look| !look.brings.contains(setting));
        let plain = look.is_none_or(|look| look.brings.is_empty());
        let accent = takes(&Setting::Accent).then(|| self.object.contains_key("accent").then(|| self.colours("accent", ["light", "dark"]))).flatten();
        let font = plain.then(|| self.choice("font", |value| word(&Font::ALL, value).ok_or_else(|| format!("must be {}", one_of(Font::ALL))))).flatten();
        let radius = plain.then(|| self.choice("radius", radius)).flatten();
        let shadow = plain.then(|| self.choice("shadow", |value| Shadow::read(value).ok_or_else(|| format!("must be {}", one_of(Shadow::ALL.map(|(word, _)| word)))))).flatten();
        self.no_others(&[("accent", takes(&Setting::Accent)), ("font", plain), ("radius", plain), ("shadow", plain)], base);

        let (base, light, dark) = (base?, light?, dark?);
        let own = &base.look().preset;
        let palette = Both { light: palette(light, base.look(), Scheme::Light, shadow), dark: palette(dark, base.look(), Scheme::Dark, shadow) };
        let accent = match accent {
            Some(accent) => accent.map(|[light, dark]| Both { light, dark })?,
            None => Both { light: palette.light.fg, dark: palette.dark.fg },
        };
        let preset = Preset { palette, accent, radius: radius.unwrap_or(own.radius), font: font.unwrap_or(own.font), contrast: Some(CONTRAST), glows: false };
        Some(OwnLook { title: title?, titles, base, preset })
    }

    /// A field that has to be there.
    fn field<T>(&mut self, name: &str, read: impl Fn(&Value) -> Result<T, String>) -> Option<T> {
        let value = self.object.get(name).ok_or_else(|| "is required".to_owned());
        keep(self.faults, name, Some(value.and_then(read)))
    }

    fn choice<T>(&mut self, name: &str, read: impl Fn(&Value) -> Result<T, String>) -> Option<T> {
        keep(self.faults, name, self.object.get(name).map(read))
    }

    /// `"de": { "title": "…" }`
    fn title_in(&mut self, language: Language) -> Option<String> {
        let words = self
            .choice(language.as_str(), |value| value.as_object().filter(|words| words.keys().all(|key| key == "title")).cloned().ok_or_else(|| "must be { \"title\" }".into()))?;
        keep(self.faults, &format!("{language}.title"), Some(words.get("title").ok_or_else(|| "is required".to_owned()).and_then(title)))
    }

    /// An object that has these colours and nothing else.
    fn colours<const N: usize>(&mut self, name: &str, parts: [&str; N]) -> Option<[Colour; N]> {
        let object = keep(self.faults, name, Some(fields::object(self.object.get(name))))?;
        for key in object.keys().filter(|key| !parts.contains(&key.as_str())).take(1) {
            self.faults.push(format!("{name} has {} and may have only {}", json::quoted(first_units(key, 40)), parts.map(json::quoted).join(", ")));
        }
        let colours = parts.map(|part| {
            let colour = object.get(part).ok_or_else(|| "is required".to_owned());
            let colour = colour.and_then(|colour| colour.as_str().and_then(Colour::read).ok_or_else(|| "must be a hex colour such as \"#4f7cff\"".into()));
            keep(self.faults, &format!("{name}.{part}"), Some(colour))
        });
        colours.iter().all(Option::is_some).then(|| colours.map(|colour| colour.unwrap_or(BLACK)))
    }

    /// Nothing is there that no look has, or that a look made from `base` does not take.
    fn no_others(&mut self, some: &[(&str, bool)], base: Option<Style>) {
        const ALL: [&str; 7] = ["version", "title", "en", "de", "base", "light", "dark"];
        let unknown = json::entries(self.object).map(|(key, _)| key.as_str()).filter(|key| !ALL.contains(key) && !key.starts_with('$'));
        for key in unknown.take(10) {
            match (some.iter().find(|(name, _)| *name == key), base) {
                (Some((_, true)), _) => {}
                (Some(_), Some(base)) => self.faults.push(format!("{key} is not for a look made from \"{base}\", which has its own")),
                _ => self.faults.push(format!("{} is not a field of a look", first_units(key, 40))),
            }
        }
    }
}

fn word<T: Copy + ToString>(all: &[T], value: &Value) -> Option<T> {
    value.as_str().and_then(|text| all.iter().copied().find(|word| word.to_string() == text))
}

fn title(value: &Value) -> Result<String, String> {
    let title = trim(fields::text(Some(value), "a text")?);
    let is_plain = (1..=TITLE_MAX).contains(&code_points(title)) && !title.contains(is_control_or_invisible);
    is_plain.then(|| title.to_owned()).ok_or_else(|| format!("must be one line of 1 to {TITLE_MAX} characters, all of which show"))
}

fn radius(value: &Value) -> Result<f64, String> {
    value.as_f64().filter(|radius| (0.0..=RADIUS_MAX).contains(radius)).ok_or_else(|| format!("must be a number from 0 to {RADIUS_MAX}"))
}

fn palette([bg, surface, fg, muted, border]: [Colour; 5], look: &Look, scheme: Scheme, shadow: Option<Shadow>) -> Palette {
    let own = look.preset.palette.get(scheme);
    // Where the base says a state in its ink, and with a word, this one does in its own.
    let state = |colour: Colour| if colour == own.fg { fg } else { colour };
    let shadow = match shadow {
        Some(shadow) => shadow.drawn(fg, border, scheme),
        None if own.shadow == "none" => Cow::Borrowed("none"),
        None => Shadow::Soft.drawn(fg, border, scheme),
    };
    Palette { bg, surface, fg, muted, border, danger: state(own.danger), warning: state(own.warning), success: state(own.success), shadow }
}

impl Shadow {
    const ALL: [(&str, Self); 4] = [("none", Self::None), ("line", Self::Line), ("soft", Self::Soft), ("raised", Self::Raised)];

    fn read(value: &Value) -> Option<Self> {
        Self::ALL.into_iter().find(|(word, _)| value.as_str() == Some(word)).map(|(_, shadow)| shadow)
    }

    /// In the dark a shadow is black, and a thin light edge says where the tile ends.
    fn drawn(self, fg: Colour, border: Colour, scheme: Scheme) -> Cow<'static, str> {
        let ink = |alpha: f64| fg.with_alpha(alpha);
        let black = |alpha: f64| BLACK.with_alpha(alpha);
        match (self, scheme) {
            (Self::None, _) => Cow::Borrowed("none"),
            (Self::Line, _) => format!("0 0 0 1px {border}").into(),
            (Self::Soft, Scheme::Light) => format!("0 0 0 1px {}, 0 1px 2px {}, 0 8px 20px -12px {}", ink(0.07), ink(0.05), ink(0.18)).into(),
            (Self::Soft, Scheme::Dark) => format!("0 0 0 1px {}, 0 8px 20px -10px {}", ink(0.06), black(0.6)).into(),
            (Self::Raised, Scheme::Light) => format!("0 1px 2px {}, 0 14px 30px -14px {}", ink(0.08), ink(0.45)).into(),
            (Self::Raised, Scheme::Dark) => format!("0 0 0 1px {}, 0 14px 30px -12px {}", ink(0.08), black(0.85)).into(),
        }
    }
}

/// The first text that no shade makes readable, with what it stands on. In a look that leaves the person their own
/// background, that may show through the tiles.
fn unreadable(look: &OwnLook, scheme: Scheme) -> Option<String> {
    let (palette, accent) = (look.preset.palette.get(scheme), *look.preset.accent.get(scheme));
    let least = if look.base.look().brings.contains(&Setting::Background) { 1.0 } else { OPACITY_MIN };
    let grounds = tokens::grounds(palette, least, scheme);
    let text = look.text(scheme, least);
    // Text is the darker of the two in light, and the lighter one in the dark.
    let (name, too) = (scheme.name(), if scheme == Scheme::Light { Scheme::Dark } else { Scheme::Light }.name());
    let reads = |text: Colour, ground: Colour| text.contrast(ground) >= CONTRAST && ground.is_lighter_than(text) == (scheme == Scheme::Light);
    let own = |part: &str| format!("{name}.{part}");
    let of_base = |state: &str| format!("the base's colour for {state}");
    let texts = [
        (own("fg"), palette.fg, text.fg),
        (own("muted"), palette.muted, text.muted),
        (format!("accent.{name}"), accent, text.accent),
        (of_base("danger"), palette.danger, text.danger),
        (of_base("warning"), palette.warning, text.warning),
        (of_base("success"), palette.success, text.success),
    ];
    let on = [("surface", palette.surface, ""), ("bg", palette.bg, ""), ("surface", palette.surface, " while a background shows through the tiles")];
    grounds.into_iter().zip(on).find_map(|(ground, (part, colour, when))| {
        let tint = text.fg.over(tokens::TINT, ground);
        let (what, chosen, _) = texts.iter().find(|(_, _, shown)| !reads(*shown, ground) || !reads(*shown, tint))?;
        Some(format!("{} ({colour}) is too {too}: no shade of {what} ({chosen}) reaches 7:1 on it{when}", own(part)))
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::theme::{Background, Softened, Theme};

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
        let grounds = [look.preset.palette.light.bg, look.preset.palette.light.surface];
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
        assert_eq!((read.title.as_str(), read.preset.palette.light.bg.to_string()), ("Plain", "#ffffff".to_owned()));
        // The accent that nobody chose is the ink.
        assert_eq!(read.preset.accent, Both { light: BLACK, dark: Colour(0xffffff) });
        let refused = |text: &str| OwnLook::read(text).unwrap_err();
        assert_eq!(refused(&look(&" ".repeat(MAX_BYTES))), [format!("has {} bytes; a look may have at most 4096", look("").len() + MAX_BYTES)]);
        assert_eq!(refused("[]"), ["must be a JSON object"]);
        assert!(refused("{")[0].starts_with("is not valid JSON: "));
        for value in ["var(--x)", "url(//example.org)", "#ffff", "#fffffff", "red", "rgb(0 0 0)", "#fff;x", " #fff"] {
            let accent = json!({ "light": value, "dark": "#fff" });
            assert_eq!(refused(&look(&format!(r#", "accent": {accent}"#))), ["accent.light must be a hex colour such as \"#4f7cff\""], "{value}");
        }
        for title in ["", " ", "a\u{202e}b", "a\u{200b}b", "a\nb", &"x".repeat(61)] {
            assert_eq!(refused(&look(&format!(r#", "de": {}"#, json!({ "title": title })))), ["de.title must be one line of 1 to 60 characters, all of which show"], "{title:?}");
        }
        for radius in ["-1", "24.5", "\"4\"", "null"] {
            assert_eq!(refused(&look(&format!(r#", "radius": {radius}"#))), ["radius must be a number from 0 to 24"], "{radius}");
        }
    }
}
