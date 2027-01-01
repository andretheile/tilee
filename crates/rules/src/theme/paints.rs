//! The colours of the tiles, in a look that gives each tile a colour of its own: a mix of seven, of which the person may
//! change each one, and which tile has which. The colour of the page, the accent and the whole of the dark come from the
//! mix, so that nobody has to choose those. The page does the same arithmetic in `shell/src/shared/theme/paints.ts`.

use std::collections::BTreeMap;

use schemars::JsonSchema;
use serde::Serialize;
use serde_json::Value;

use super::colour::{Colour, Toward, WHITE};
use super::looks::Palette;
use super::{Fault, Scheme};
use crate::fields;

/// A mix. The first one leads, and the third is the accent.
pub type Mix = [Colour; 7];

/// The mix of the standard look: dove blue, white, deep blue, sage, old rose, linen and a dark red.
pub const STANDARD: Mix = [Colour(0xa4bacd), Colour(0xffffff), Colour(0x3b5570), Colour(0x9db3a2), Colour(0xd9b8b4), Colour(0xe2d6c3), Colour(0x8c3f3d)];

/// What is written on a light colour, and the quieter of it; on a deep one white, and the quieter of that.
const INK: Colour = Colour(0x171d26);
const QUIET_INK: Colour = Colour(0x2f3743);
const QUIET_WHITE: Colour = Colour(0xd5dae1);
pub const READS: f64 = 7.0;

/// The colours of the tiles that everybody knows by their names, by number from 1.
const KNOWN: [(&str, u8); 23] = [
    ("weather", 1),
    ("chores", 1),
    ("who-does-what", 1),
    ("todo", 2),
    ("calendar", 2),
    ("papers", 2),
    ("paperwork", 2),
    ("contracts", 2),
    ("warranties", 2),
    ("photos", 2),
    ("reading-list", 2),
    ("countdown", 3),
    ("budget", 4),
    ("family-month", 4),
    ("owes", 4),
    ("habits", 5),
    ("vocab", 5),
    ("packing-list", 5),
    ("shopping", 6),
    ("meters", 6),
    ("notebook", 6),
    ("shared-notebook", 6),
    ("birthdays", 7),
];
/// For all others, in turn by their names: mostly the light ones. The red is for who chooses it.
const OTHERS: [u8; 10] = [1, 2, 4, 6, 5, 2, 3, 1, 2, 6];
/// Folders hold tiles of every colour.
const FOLDER: u8 = 2;

/// So many tiles may have a colour that was chosen, and so long may the name of each be.
const MOST: usize = 500;
const NAME_MAX: usize = 400;

/// What a theme.json says of the colours of the tiles.
#[derive(Clone, Debug, Default, PartialEq, Serialize, JsonSchema)]
#[schemars(rename = "ThemePaints")]
pub struct Paints {
    /// Another mix than the look's.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(with = "Option<Vec<String>>")]
    mix: Option<Mix>,
    /// Which colour of it a tile (`todo`, `@sam/chores`) or a folder (`folder:trip`) has, from 1, where the person chose it.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    #[schemars(with = "Option<BTreeMap<String, u8>>")]
    of: BTreeMap<String, u8>,
}

/// What a tile is drawn in: its colour, and what is written on it.
pub struct Painted {
    /// Whether it is written on in white.
    pub deep: bool,
    pub surface: Colour,
    pub fg: Colour,
    pub muted: Colour,
    pub border: Colour,
}

impl Paints {
    pub(super) fn read(value: &Value) -> Result<Self, Fault> {
        let what = "must be { \"mix\", \"of\" }: seven hex colours, and the number of one of them for each tile that is to have another than its own";
        let object = value.as_object().filter(|object| object.keys().all(|key| ["mix", "of"].contains(&key.as_str()))).ok_or_else(|| Fault::from(what.to_owned()))?;
        let mix = object.get("mix").map(|mix| {
            let colours: Option<Vec<_>> = mix.as_array().map(|mix| mix.iter().map(|colour| Colour::read(colour.as_str()?)).collect::<Option<_>>()).unwrap_or_default();
            let mix = colours.and_then(|colours| Mix::try_from(colours).ok());
            mix.ok_or_else(|| Fault::from("must be seven hex colours such as \"#a4bacd\"".to_owned()).in_part("mix"))
        });
        let of = object.get("of").map(|of| Self::chosen(of).ok_or_else(|| Fault::from("must give the names of tiles numbers from 1 to 7".to_owned()).in_part("of")));
        Ok(Self { mix: mix.transpose()?, of: of.transpose()?.unwrap_or_default() })
    }

    fn chosen(of: &Value) -> Option<BTreeMap<String, u8>> {
        let of = of.as_object().filter(|of| of.len() <= MOST)?;
        let number = |value: &Value| value.as_u64().filter(|number| (1..=7).contains(number)).map(|number| number as u8);
        of.iter()
            .map(|(name, value)| Some((fields::text(Some(&Value::from(name.as_str())), "a name").ok().filter(|name| name.len() <= NAME_MAX)?.to_owned(), number(value)?)))
            .collect()
    }

    /// This mix, and the colour of one tile without its name.
    pub fn of_one(own: Option<&Self>, number: u8) -> Self {
        Self { mix: own.and_then(|paints| paints.mix), of: BTreeMap::from([(String::new(), number)]) }
    }

    pub fn mix(&self) -> &Mix {
        self.mix.as_ref().unwrap_or(&STANDARD)
    }

    /// The number of a tile's or a folder's colour: the one the person chose, or its own.
    pub fn number(&self, name: &str) -> u8 {
        self.of.get(name).copied().unwrap_or_else(|| own(name))
    }

    /// The same without the names of tiles that are not `shown`; `None` when that leaves nothing.
    pub fn without_hidden(&self, shown: impl Fn(&str) -> bool) -> Option<Self> {
        let of: BTreeMap<_, _> = self.of.iter().filter(|(name, _)| shown(name)).map(|(name, number)| (name.clone(), *number)).collect();
        (self.mix.is_some() || !of.is_empty()).then_some(Self { mix: self.mix, of })
    }
}

/// The colour a tile or a folder has by itself: by its name, without its owner's and without the number of a second one.
pub fn own(name: &str) -> u8 {
    if name.starts_with("folder:") {
        return FOLDER;
    }
    let name = name.rsplit('/').next().unwrap_or(name);
    let name = name.rsplit_once('-').filter(|(_, number)| !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit())).map_or(name, |(name, _)| name);
    let known = KNOWN.iter().find(|(known, _)| *known == name).map(|(_, number)| *number);
    known.unwrap_or_else(|| OTHERS[hash(name) as usize % OTHERS.len()])
}

/// FNV-1a over the letters of a tile's name, which are all ASCII.
fn hash(name: &str) -> u32 {
    name.bytes().fold(0x811c_9dc5, |hash, byte| (hash ^ u32::from(byte)).wrapping_mul(0x0100_0193))
}

/// A shade of the colour that leads, with a share of its chroma and never more than `most`.
fn shade(mix: &Mix, lightness: f64, share: f64, most: f64) -> Colour {
    mix[0].reshaded(|_, chroma| (lightness, (chroma * share).min(most)))
}

/// What the page's own cards, windows and menus stand on.
fn surface(mix: &Mix, scheme: Scheme) -> Colour {
    match scheme {
        Scheme::Light => WHITE,
        Scheme::Dark => shade(mix, 0.258, 0.34, 0.014),
    }
}

/// The page's colours for a mix: a pale ground in the hue of the one that leads, in the dark nearly black.
pub fn palette(mix: &Mix, scheme: Scheme, under: &Palette) -> Palette {
    let (bg, border) = match scheme {
        Scheme::Light => (shade(mix, 0.928, 0.15, 0.02), shade(mix, 0.85, 0.3, 0.03)),
        Scheme::Dark => (shade(mix, 0.187, 0.3, 0.012), shade(mix, 0.38, 0.4, 0.03)),
    };
    Palette { bg, surface: surface(mix, scheme), border, ..under.clone() }
}

/// The accent of a mix, before it is moved to where it reads: the deep one, and in the dark a pale shade of the one that leads.
pub fn accent(mix: &Mix, scheme: Scheme) -> Colour {
    match scheme {
        Scheme::Light => mix[2],
        Scheme::Dark => shade(mix, 0.915, 0.42, 0.04),
    }
}

/// A colour of the mix in the dark: the same hue, deep enough for white to read on it. The white one is the page's own surface.
fn in_the_dark(colour: Colour, mix: &Mix) -> Colour {
    if colour.lightness() > 0.95 {
        return surface(mix, Scheme::Dark);
    }
    colour.reshaded(|lightness, chroma| if lightness < 0.5 { (0.335, chroma * 0.82) } else { (0.385, if chroma == 0.0 { 0.0 } else { (chroma * 1.05 + 0.004).min(0.09) }) })
}

/// The colour `number` of a mix, from 1, as a tile has it in light or in dark: the colour itself where ink or white reads on
/// it, else the nearest shade where one of them does.
pub fn painted(mix: &Mix, number: u8, scheme: Scheme) -> Painted {
    let colour = mix[usize::from(number - 1)];
    let (colour, deep) = match scheme {
        Scheme::Light => (colour, colour.contrast(WHITE) > colour.contrast(INK)),
        Scheme::Dark => (in_the_dark(colour, mix), true),
    };
    let (fg, quiet, away, toward, line) = if deep { (WHITE, QUIET_WHITE, Toward::Dark, Toward::Light, 0.24) } else { (INK, QUIET_INK, Toward::Light, Toward::Dark, 0.2) };
    let surface = colour.readable_on(&[fg], READS, away);
    Painted { deep, surface, fg, muted: quiet.readable_on(&[surface], READS, toward), border: fg.over(line, surface) }
}
