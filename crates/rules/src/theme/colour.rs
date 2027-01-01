//! Arithmetic with colours: how well one reads on another, and the nearest shade that does.

use std::fmt;

use schemars::JsonSchema;
use serde::{Serialize, Serializer};

/// A colour, written `#4f7cff`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, JsonSchema)]
#[schemars(inline, with = "String")]
pub struct Colour(pub u32);

/// Channels from 0 to 1.
type Channels = [f64; 3];

/// Lightness from 0 to 1, chroma, and the hue in radians.
#[derive(Clone, Copy)]
struct Oklch {
    lightness: f64,
    chroma: f64,
    hue: f64,
}

/// What a colour is moved to until it reads.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Toward {
    Dark,
    Light,
}

pub(crate) const BLACK: Colour = Colour(0x000000);
pub(crate) const WHITE: Colour = Colour(0xffffff);

impl Colour {
    /// `#4f7cff` or `#47f`, in either case.
    pub fn read(text: &str) -> Option<Self> {
        let digits = text.strip_prefix('#').filter(|digits| digits.bytes().all(|b| b.is_ascii_hexdigit()))?;
        let number = u32::from_str_radix(digits, 16).ok()?;
        match digits.len() {
            3 => Some(Self([8, 4, 0].iter().fold(0, |all, shift| all * 0x100 + (number >> shift) % 0x10 * 0x11))),
            6 => Some(Self(number)),
            _ => None,
        }
    }

    fn bytes(self) -> [u8; 3] {
        let [_, red, green, blue] = self.0.to_be_bytes();
        [red, green, blue]
    }

    fn channels(self) -> Channels {
        self.bytes().map(|byte| f64::from(byte) / 255.0)
    }

    /// The nearest colour a screen has; a channel outside of 0 to 1 is cut off.
    fn nearest(channels: Channels) -> Self {
        let [red, green, blue] = channels.map(|c| (c.clamp(0.0, 1.0) * 255.0).round() as u8);
        Self(u32::from_be_bytes([0, red, green, blue]))
    }

    /// Relative luminance (WCAG 2).
    fn luminance(self) -> f64 {
        let [red, green, blue] = self.channels().map(|c| if c <= 0.03928 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) });
        0.2126 * red + 0.7152 * green + 0.0722 * blue
    }

    pub(crate) fn is_lighter_than(self, other: Self) -> bool {
        self.luminance() > other.luminance()
    }

    /// The contrast of two colours (WCAG 2), from 1 to 21.
    pub(crate) fn contrast(self, other: Self) -> f64 {
        let (a, b) = (self.luminance(), other.luminance());
        (a.max(b) + 0.05) / (a.min(b) + 0.05)
    }

    /// This colour, or the nearest shade of the same hue that has at least `contrast` with every one of `grounds`.
    pub(crate) fn readable_on(self, grounds: &[Self], contrast: f64, toward: Toward) -> Self {
        let reads = |colour: Self| grounds.iter().all(|&ground| colour.contrast(ground) >= contrast);
        if reads(self) {
            return self;
        }
        let own = Oklch::of(self);
        let shade = |lightness: f64| Oklch { lightness, ..own }.colour();
        let (mut near, mut far, end) = match toward {
            Toward::Dark => (own.lightness, 0.0, BLACK),
            Toward::Light => (own.lightness, 1.0, WHITE),
        };
        if !reads(shade(far)) {
            return end;
        }
        for _ in 0..30 {
            let middle = (near + far) / 2.0;
            *if reads(shade(middle)) { &mut far } else { &mut near } = middle;
        }
        shade(far)
    }

    /// From 0 to 1, in OKLCH.
    pub(crate) fn lightness(self) -> f64 {
        Oklch::of(self).lightness
    }

    /// The colour of the same hue with the lightness and the chroma that `to` makes of its own. A grey has no hue to keep, so
    /// its chroma is none.
    pub(crate) fn reshaded(self, to: impl FnOnce(f64, f64) -> (f64, f64)) -> Self {
        let own = Oklch::of(self);
        let (lightness, chroma) = to(own.lightness, if own.chroma < 0.004 { 0.0 } else { own.chroma });
        Oklch { lightness, chroma, ..own }.colour()
    }

    /// What one sees of this colour, `opacity` solid, over a grey from 0 to 1.
    pub(crate) fn over_grey(self, opacity: f64, grey: f64) -> Self {
        self.over_channels(opacity, [grey; 3])
    }

    /// What one sees of this colour, `opacity` solid, over another.
    pub(crate) fn over(self, opacity: f64, ground: Self) -> Self {
        self.over_channels(opacity, ground.channels())
    }

    fn over_channels(self, opacity: f64, ground: Channels) -> Self {
        let own = self.channels();
        Self::nearest([0, 1, 2].map(|n| opacity * own[n] + (1.0 - opacity) * ground[n]))
    }

    /// As CSS writes it with an opacity.
    pub(crate) fn with_alpha(self, alpha: f64) -> String {
        let [red, green, blue] = self.bytes();
        format!("rgb({red} {green} {blue} / {alpha})")
    }
}

impl fmt::Display for Colour {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "#{:06x}", self.0)
    }
}

impl Serialize for Colour {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

impl Oklch {
    fn of(colour: Colour) -> Self {
        let [red, green, blue] = colour.channels().map(|c| if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) });
        let l = (0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue).cbrt();
        let m = (0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue).cbrt();
        let s = (0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue).cbrt();
        let a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
        let b = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
        Self { lightness: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, chroma: a.hypot(b), hue: b.atan2(a) }
    }

    /// Its light by channel, which a screen may not have (outside of 0 to 1).
    fn linear(self) -> Channels {
        let (sin, cos) = self.hue.sin_cos();
        let (a, b) = (self.chroma * cos, self.chroma * sin);
        let l = (self.lightness + 0.3963377774 * a + 0.2158037573 * b).powi(3);
        let m = (self.lightness - 0.1055613458 * a - 0.0638541728 * b).powi(3);
        let s = (self.lightness - 0.0894841775 * a - 1.291485548 * b).powi(3);
        [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s]
    }

    /// The colour with as much of its chroma as a screen has at this lightness.
    fn colour(self) -> Colour {
        let shown = |chroma: f64| Self { chroma, ..self }.linear().iter().all(|c| (-1e-6..=1.0 + 1e-6).contains(c));
        let mut chroma = self.chroma;
        if !shown(chroma) {
            let (mut most, mut too_much) = (0.0, chroma);
            for _ in 0..24 {
                let middle = (most + too_much) / 2.0;
                *if shown(middle) { &mut most } else { &mut too_much } = middle;
            }
            chroma = most;
        }
        let gamma = |c: f64| if c <= 0.0031308 { 12.92 * c } else { 1.055 * c.powf(1.0 / 2.4) - 0.055 };
        Colour::nearest(Self { chroma, ..self }.linear().map(|c| gamma(c.clamp(0.0, 1.0))))
    }
}
