//! What somebody chose for a look: values that are laid over one of Tilee's looks.
//!
//! They may come from anybody, and what they say covers the whole page, with the buttons that allow something. So there are
//! values and nothing else, and no text of theirs gets into a page's or a tile's style: a colour becomes a number, a font and
//! a shadow one of Tilee's. What says a state (overdue, done) is not in them, but the base's, so that no look can hide it.
//! And values whose text cannot be made to read at 7:1 are none.

use std::borrow::Cow;

use schemars::JsonSchema;
use serde::Serialize;
use serde_json::{Map, Value};

use super::colour::{BLACK, Colour};
use super::looks::{Both, Look, Palette, Preset, Setting};
use super::parts::{Inks, Parts};
use super::tokens::{self, Text};
use super::{Font, OPACITY_MIN, RADIUS_MAX, Scheme, Style};
use crate::checked::words;
use crate::fields::{self, keep, one_of};
use crate::hash::Sha256;
use crate::json;
use crate::text::first_units;

/// What all its text keeps.
pub(super) const CONTRAST: f64 = 7.0;
/// The looks that one can be made from: those that have variants, so their drawing follows other colours.
const BASES: [Style; 3] = [Style::Day, Style::Lines, Style::Terminal];

/// Values that make a look in which everything reads. As JSON they are as somebody wrote them, and what they left out is not there.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Values {
    base: Style,
    light: Colours,
    dark: Colours,
    #[serde(skip_serializing_if = "Option::is_none")]
    accent: Option<Both<Colour>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    font: Option<Font>,
    /// Pixels.
    #[serde(skip_serializing_if = "Option::is_none")]
    radius: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    shadow: Option<Shadow>,
    #[serde(skip_serializing_if = "Option::is_none")]
    parts: Option<Parts>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
struct Colours {
    bg: Colour,
    surface: Colour,
    fg: Colour,
    muted: Colour,
    border: Colour,
}

/// A colour that is shown in another shade, because nobody could read this one.
#[derive(Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(rename = "MovedColour")]
pub struct Moved {
    /// `accent.light`
    pub field: String,
    pub from: Colour,
    pub to: Colour,
}

words! {
    /// How a tile stands out from the page.
    Shadow, "a shadow" { None = "none", Line = "line", Soft = "soft", Raised = "raised" }
}

impl Values {
    /// An object that has these values and nothing else. Everything that is wrong with it, if they make no look.
    pub fn read(value: &Value) -> Result<Self, Vec<String>> {
        let object = value.as_object().ok_or_else(|| vec!["must be a JSON object".to_owned()])?;
        let mut faults = Vec::new();
        let values = Fields { object, faults: &mut faults }.values(|_| false);
        Self::readable(values, faults)
    }

    /// The values, if nothing was wrong while they were read and all text can be read with them.
    pub(super) fn readable(values: Option<Self>, mut faults: Vec<String>) -> Result<Self, Vec<String>> {
        let Some(values) = values.filter(|_| faults.is_empty()) else { return Err(faults) };
        faults.extend([Scheme::Light, Scheme::Dark].into_iter().filter_map(|scheme| values.unreadable(scheme)));
        if faults.is_empty() { Ok(values) } else { Err(faults) }
    }

    pub(super) fn base(&self) -> Style {
        self.base
    }

    /// What a look with these values is drawn from.
    pub(super) fn preset(&self) -> Preset {
        let look = self.base.look();
        let palette = Both { light: self.palette(look, Scheme::Light), dark: self.palette(look, Scheme::Dark) };
        // An accent that nobody chose is the ink.
        let accent = self.accent.clone().unwrap_or(Both { light: palette.light.fg, dark: palette.dark.fg });
        let (radius, font) = (self.radius.unwrap_or(look.preset.radius), self.font.unwrap_or(look.preset.font));
        Preset { palette, accent, radius, font, contrast: Some(CONTRAST), glows: false, parts: self.parts.clone() }
    }

    /// Its fields as they are in a file.
    pub fn fields(&self) -> Map<String, Value> {
        match serde_json::to_value(self) {
            Ok(Value::Object(fields)) => fields,
            _ => Map::new(),
        }
    }

    /// The same for the same values, however a file writes them.
    pub fn sha256(&self) -> Sha256 {
        Sha256::of(json::stringify(&self.fields().into()))
    }

    /// What is shown otherwise than it was chosen, on solid tiles.
    pub fn moved(&self) -> Vec<Moved> {
        let preset = self.preset();
        let of = |scheme: Scheme| {
            let (name, palette, accent) = (scheme.name(), preset.palette.get(scheme), *preset.accent.get(scheme));
            let text = text(&preset, scheme, 1.0);
            let moved = |field: String, from: Colour, to: Colour| (from != to).then_some(Moved { field, from, to });
            // An accent that is the ink is said with the ink.
            let accent = if accent == palette.fg { None } else { moved(format!("accent.{name}"), accent, text.accent) };
            let fills = self
                .parts
                .as_ref()
                .map(|parts| parts.moved(&Inks { bg: palette.bg, surface: palette.surface, fg: text.fg, muted: text.muted, border: palette.border, accent: text.accent }, scheme));
            let fills = fills.into_iter().flatten().filter_map(move |(part, from, to)| moved(format!("parts.{part}.fill.{name}"), from, to));
            let texts = [moved(format!("{name}.fg"), palette.fg, text.fg), moved(format!("{name}.muted"), palette.muted, text.muted), accent];
            texts.into_iter().flatten().chain(fills).collect::<Vec<_>>()
        };
        [Scheme::Light, Scheme::Dark].into_iter().flat_map(of).collect()
    }

    /// The lowest contrast that any text has as it is shown, in light and in dark, on solid tiles and on the page.
    pub fn contrast(&self) -> (f64, f64) {
        let preset = self.preset();
        let of = |scheme: Scheme| {
            let (grounds, text) = (tokens::grounds(preset.palette.get(scheme), 1.0, scheme), text(&preset, scheme, 1.0));
            let on = |ground: Colour| [text.fg, text.muted, text.accent, text.danger, text.warning, text.success].map(|colour| colour.contrast(ground));
            grounds.into_iter().flat_map(on).fold(f64::INFINITY, f64::min)
        };
        (of(Scheme::Light), of(Scheme::Dark))
    }

    fn palette(&self, look: &Look, scheme: Scheme) -> Palette {
        let Colours { bg, surface, fg, muted, border } = if scheme == Scheme::Light { self.light } else { self.dark };
        let own = look.preset.palette.get(scheme);
        // Where the base says a state in its ink, and with a word, this one does in its own.
        let state = |colour: Colour| if colour == own.fg { fg } else { colour };
        let shadow = match self.shadow {
            Some(shadow) => shadow.drawn(fg, border, scheme),
            None if own.shadow == "none" => Cow::Borrowed("none"),
            None => Shadow::Soft.drawn(fg, border, scheme),
        };
        Palette { bg, surface, fg, muted, border, danger: state(own.danger), warning: state(own.warning), success: state(own.success), shadow }
    }

    /// The first text that no shade makes readable, with what it stands on. In a look that leaves the person their own
    /// background, that may show through the tiles.
    fn unreadable(&self, scheme: Scheme) -> Option<String> {
        let preset = self.preset();
        let (palette, accent) = (preset.palette.get(scheme), *preset.accent.get(scheme));
        let least = if self.base.look().brings.contains(&Setting::Background) { 1.0 } else { OPACITY_MIN };
        let grounds = tokens::grounds(palette, least, scheme);
        let text = text(&preset, scheme, least);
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
}

/// The text of a look in one of the two, on tiles that are this solid.
fn text(preset: &Preset, scheme: Scheme, opacity: f64) -> Text {
    let palette = preset.palette.get(scheme);
    Text::on(tokens::grounds(palette, opacity, scheme), palette, *preset.accent.get(scheme), CONTRAST, scheme.toward_ink(), true)
}

/// The fields of a file while they are read.
pub(super) struct Fields<'a> {
    pub object: &'a Map<String, Value>,
    pub faults: &'a mut Vec<String>,
}

impl Fields<'_> {
    /// The values among them. Nothing else may be there but what `is_other` knows.
    pub fn values(mut self, is_other: impl Fn(&str) -> bool) -> Option<Values> {
        let base = self.field("base", |value| word(&BASES, value));
        let [light, dark] = ["light", "dark"].map(|scheme| {
            let [bg, surface, fg, muted, border] = self.colours(scheme, ["bg", "surface", "fg", "muted", "border"])?;
            Some(Colours { bg, surface, fg, muted, border })
        });
        // What a look brings itself no variant of it has either.
        let look = base.map(Style::look);
        let has_accent = look.is_none_or(|look| !look.brings.contains(&Setting::Accent));
        let plain = look.is_none_or(|look| look.brings.is_empty());
        let accent = has_accent.then(|| self.object.contains_key("accent").then(|| self.colours("accent", ["light", "dark"]))).flatten();
        let font = plain.then(|| self.choice("font", |value| word(&Font::ALL, value))).flatten();
        let radius = plain.then(|| self.choice("radius", radius)).flatten();
        let shadow = plain.then(|| self.choice("shadow", |value| word(&Shadow::ALL, value))).flatten();
        let parts = plain.then(|| self.choice("parts", Parts::read)).flatten();
        self.no_others(&[("accent", has_accent), ("font", plain), ("radius", plain), ("shadow", plain), ("parts", plain)], base, is_other);
        let accent = match accent {
            Some(accent) => accent.map(|[light, dark]| Some(Both { light, dark }))?,
            None => None,
        };
        Some(Values { base: base?, light: light?, dark: dark?, accent, font, radius, shadow, parts })
    }

    /// A field that has to be there.
    pub fn field<T>(&mut self, name: &str, read: impl Fn(&Value) -> Result<T, String>) -> Option<T> {
        let value = self.object.get(name).ok_or_else(|| "is required".to_owned());
        keep(self.faults, name, Some(value.and_then(read)))
    }

    pub fn choice<T>(&mut self, name: &str, read: impl Fn(&Value) -> Result<T, String>) -> Option<T> {
        keep(self.faults, name, self.object.get(name).map(read))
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
    fn no_others(&mut self, some: &[(&str, bool)], base: Option<Style>, is_other: impl Fn(&str) -> bool) {
        let unknown = json::entries(self.object).map(|(key, _)| key.as_str()).filter(|key| !["base", "light", "dark"].contains(key) && !is_other(key));
        for key in unknown.take(10) {
            match (some.iter().find(|(name, _)| *name == key), base) {
                (Some((_, true)), _) => {}
                (Some(_), Some(base)) => self.faults.push(format!("{key} is not for a look made from \"{base}\", which has its own")),
                _ => self.faults.push(format!("{} is not a field of a look", first_units(key, 40))),
            }
        }
    }
}

fn word<T: Copy + ToString>(all: &[T], value: &Value) -> Result<T, String> {
    let word = value.as_str().and_then(|text| all.iter().copied().find(|word| word.to_string() == text));
    word.ok_or_else(|| format!("must be {}", one_of(all.iter().map(ToString::to_string))))
}

fn radius(value: &Value) -> Result<f64, String> {
    value.as_f64().filter(|radius| (0.0..=RADIUS_MAX).contains(radius)).ok_or_else(|| format!("must be a number from 0 to {RADIUS_MAX}"))
}

impl Shadow {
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
