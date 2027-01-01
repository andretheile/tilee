//! The tables of the looks: what every style, variant and colour plate is made of. All of it is a decision of design;
//! what has to hold for each of them (how well its text reads) is checked in the tests.
//!
//! The page has the same tables (`shell/src/shared/theme.ts`, `looks.ts`): the cases in `docs/test-vectors/theme.json` keep
//! the two alike.

use std::borrow::Cow;

use schemars::JsonSchema;
use serde::Serialize;

use super::colour::Colour;
use super::parts::Parts;
use super::{Font, Plate, Scheme, Style, Variant};

/// Something there is once for light and once for dark.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(inline)]
pub struct Both<T> {
    pub light: T,
    pub dark: T,
}

#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
pub struct Palette {
    pub bg: Colour,
    pub surface: Colour,
    pub fg: Colour,
    pub muted: Colour,
    pub border: Colour,
    pub danger: Colour,
    pub warning: Colour,
    pub success: Colour,
    /// The shadow of a tile, or `none`.
    pub shadow: Cow<'static, str>,
}

/// What a look is drawn from. As JSON it is what the page is given of a look of a person's own, which it has no table for.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(inline)]
pub struct Preset {
    #[serde(flatten)]
    pub palette: Both<Palette>,
    pub accent: Both<Colour>,
    /// Pixels.
    pub radius: f64,
    pub font: Font,
    /// What all its text keeps: 4.5 (AA) or 7 (AAA). None for `clean`, whose colours are never moved.
    #[serde(skip)]
    pub contrast: Option<f64>,
    /// It is made for the dark: `auto` shows it so, and its accent glows.
    #[serde(skip)]
    pub glows: bool,
    /// How its parts are drawn. None of Tilee's own looks says it here: those have CSS.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parts: Option<Parts>,
}

/// A setting of theme.json that a look can bring itself: what the file holds of it does not show while the look does.
#[derive(PartialEq, Eq)]
pub enum Setting {
    Palette,
    Accent,
    Font,
    Radius,
    Density,
    Background,
}

/// What a style is besides its name.
pub struct Look {
    pub preset: Preset,
    pub variants: &'static [(Variant, &'static Preset)],
    pub brings: &'static [Setting],
    /// The fonts of its text where the person chose none, if not those of the preset.
    pub font: Option<&'static str>,
    /// CSS for its tiles, in the same lowest layer as the base's, so that a tile's own rules win over it.
    pub tile: &'static str,
    /// Its accent is the ink until the person chooses one, which is then the second colour of the print.
    pub prints: bool,
    /// Each tile has a colour of its own ([`super::paints`]).
    pub paints: bool,
}

impl<T> Both<T> {
    pub const fn get(&self, scheme: Scheme) -> &T {
        match scheme {
            Scheme::Light => &self.light,
            Scheme::Dark => &self.dark,
        }
    }
}

impl Style {
    pub const fn look(self) -> &'static Look {
        match self {
            Self::Tilee => &TILEE,
            Self::Day => &DAY,
            Self::Glaze => &GLAZE,
            Self::Leaf => &LEAF,
            Self::Lines => &LINES,
            Self::Terminal => &TERMINAL,
            Self::Calm => &CALM,
            Self::Atelier => &ATELIER,
            Self::Clean => &CLEAN,
            Self::Paper => &PAPER,
            Self::Contrast => &CONTRAST,
            Self::Soft => &SOFT,
            Self::Neon => &NEON,
        }
    }
}

impl Plate {
    pub const fn palette(self) -> &'static Both<Palette> {
        match self {
            Self::Travertine => &TRAVERTINE,
            Self::Alabaster => &ALABASTER,
            Self::Linen => &LINEN,
            Self::Sage => &SAGE,
            Self::Slate => &SLATE,
            Self::Clay => &CLAY,
        }
    }
}

/// A palette: page, tile, text, second text, line, danger, warning, success; and the shadow.
const fn palette([bg, surface, fg, muted, border, danger, warning, success]: [u32; 8], shadow: &'static str) -> Palette {
    Palette {
        bg: Colour(bg),
        surface: Colour(surface),
        fg: Colour(fg),
        muted: Colour(muted),
        border: Colour(border),
        danger: Colour(danger),
        warning: Colour(warning),
        success: Colour(success),
        shadow: Cow::Borrowed(shadow),
    }
}

const fn accent(light: u32, dark: u32) -> Both<Colour> {
    Both { light: Colour(light), dark: Colour(dark) }
}

/// Warm stone and porcelain, `atelier`'s own.
static TRAVERTINE: Both<Palette> = travertine();

const fn travertine() -> Both<Palette> {
    Both {
        light: palette([0xeeebe4, 0xfaf8f3, 0x1b1917, 0x655f56, 0xdbd5ca, 0xb43225, 0x8c5a12, 0x256c49], "0 1px 0 rgb(27 25 23 / 0.06), 0 4px 14px -6px rgb(27 25 23 / 0.10)"),
        dark: palette([0x141311, 0x1d1b18, 0xf2ede4, 0xa49b8f, 0x2f2b25, 0xf28374, 0xeab964, 0x6cc494], "0 1px 0 rgb(0 0 0 / 0.45), 0 8px 20px -8px rgb(0 0 0 / 0.55)"),
    }
}

/// Cool white of a gallery, and graphite.
static ALABASTER: Both<Palette> = Both {
    light: palette([0xeceef1, 0xf9fafb, 0x14171c, 0x59616d, 0xd6dbe2, 0xba2d42, 0x8c5a12, 0x1c734b], "0 1px 0 rgb(18 22 28 / 0.05), 0 4px 12px -6px rgb(18 22 28 / 0.09)"),
    dark: palette([0x101214, 0x181b1f, 0xedf0f4, 0x98a1ae, 0x292e36, 0xff7d91, 0xebb85e, 0x5ece96], "0 1px 0 rgb(0 0 0 / 0.5), 0 8px 20px -8px rgb(0 0 0 / 0.55)"),
};

/// Unbleached cotton and warm ink.
static LINEN: Both<Palette> = Both {
    light: palette([0xf4f0e6, 0xfdfbf6, 0x211d18, 0x665d50, 0xdfd7c6, 0xad3227, 0x875710, 0x2d6d43], "0 1px 0 rgb(60 46 24 / 0.06), 0 4px 12px -6px rgb(60 46 24 / 0.09)"),
    dark: palette([0x171512, 0x211e1a, 0xf2ece0, 0xaba08e, 0x353028, 0xf28779, 0xebbc68, 0x7bc992], "0 1px 0 rgb(0 0 0 / 0.45), 0 8px 20px -8px rgb(0 0 0 / 0.55)"),
};

/// Quiet green, and deep moss.
static SAGE: Both<Palette> = Both {
    light: palette([0xe9ece6, 0xf7f8f5, 0x171e18, 0x566257, 0xd3d9ce, 0xb4342d, 0x865b12, 0x1f6d46], "0 1px 0 rgb(20 32 22 / 0.05), 0 4px 12px -6px rgb(20 32 22 / 0.09)"),
    dark: palette([0x111512, 0x191f1a, 0xebf0ea, 0x95a396, 0x2a332b, 0xf4857c, 0xe8bc66, 0x6cc895], "0 1px 0 rgb(0 0 0 / 0.48), 0 8px 20px -8px rgb(0 0 0 / 0.55)"),
};

/// Slate at dusk, and at midnight.
static SLATE: Both<Palette> = Both {
    light: palette([0xe8ebf1, 0xf6f8fb, 0x151923, 0x555e70, 0xd2d8e4, 0xb83049, 0x8a5912, 0x1d714f], "0 1px 0 rgb(18 24 40 / 0.06), 0 4px 14px -6px rgb(18 24 40 / 0.10)"),
    dark: palette([0x0f1218, 0x171c24, 0xecf0f8, 0x95a0b4, 0x28303e, 0xff7d95, 0xecbc64, 0x61cb9c], "0 1px 0 rgb(0 0 0 / 0.5), 0 8px 20px -8px rgb(0 0 0 / 0.58)"),
};

/// Sand from the kiln, and espresso.
static CLAY: Both<Palette> = Both {
    light: palette([0xefe7e0, 0xfbf7f3, 0x231a16, 0x6b5a52, 0xdecec2, 0xb02e26, 0x8a5610, 0x296c48], "0 1px 0 rgb(56 34 22 / 0.06), 0 4px 14px -6px rgb(56 34 22 / 0.10)"),
    dark: palette([0x181311, 0x221b18, 0xf5ece6, 0xb09d93, 0x382d28, 0xf58478, 0xeebc68, 0x73c898], "0 1px 0 rgb(0 0 0 / 0.48), 0 8px 20px -8px rgb(0 0 0 / 0.56)"),
};

/// The standard look: tiles in colours of their own, without a shadow or a line around them. The page, its lines and the accent
/// are made from the mix (`paints`); here they are those of the standard one.
static TILEE: Look = Look {
    preset: Preset {
        palette: Both {
            light: palette([0xe4e8eb, 0xffffff, 0x171d26, 0x2f3743, 0xc8cfd4, 0x8f1028, 0x5e3c00, 0x0c5233], "none"),
            dark: palette([0x0f1418, 0x1f2429, 0xffffff, 0xd5dae1, 0x3c434a, 0xffb9b0, 0xf3cf62, 0xa5e3bf], "none"),
        },
        accent: accent(0x3b5570, 0xdbe4ed),
        radius: 8.0,
        font: Font::System,
        contrast: Some(7.0),
        glows: false,
        parts: None,
    },
    variants: &[],
    brings: &[Setting::Palette, Setting::Accent, Setting::Radius, Setting::Background],
    font: Some(r#""Rubik Tilee", "Rubik Tilee Ext", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif"#),
    tile: include_str!("tiles/tilee.css"),
    prints: false,
    paints: true,
};

/// The standard before `tilee`: text at 7:1 with a cool ink for an accent, and tiles that stand above the page in the dark too. Its
/// second text level keeps its measure on the gradient `mist`, where the page sets text without a plate.
static DAY: Look = Look {
    preset: Preset {
        palette: Both {
            light: palette(
                [0xf4f5f7, 0xffffff, 0x000000, 0x494949, 0xdcdfe4, 0xa3001b, 0x5e3c00, 0x00592c],
                "0 0 0 1px rgb(17 24 39 / 0.07), 0 1px 2px rgb(17 24 39 / 0.05), 0 8px 20px -12px rgb(17 24 39 / 0.18)",
            ),
            dark: palette(
                [0x0c0d10, 0x17191d, 0xffffff, 0xb9bdc4, 0x2c3037, 0xff9aa8, 0xffd27a, 0x6ff0ae],
                "inset 0 1px 0 rgb(255 255 255 / 0.05), 0 0 0 1px rgb(255 255 255 / 0.06), 0 8px 20px -10px rgb(0 0 0 / 0.6)",
            ),
        },
        accent: accent(0x26303d, 0xe6e9ef),
        radius: 16.0,
        font: Font::System,
        contrast: Some(7.0),
        glows: false,
        parts: None,
    },
    variants: &[
        (Variant::Calm, &CALM.preset),
        (Variant::Atelier, &ATELIER.preset),
        (Variant::Clean, &CLEAN.preset),
        (Variant::Paper, &PAPER.preset),
        (Variant::Soft, &SOFT.preset),
        (Variant::Neon, &NEON.preset),
    ],
    brings: &[],
    font: None,
    tile: include_str!("tiles/day.css"),
    prints: false,
    paints: false,
};

/// White tiles with a line of grout between them. The accent is the glaze, which the page mixes the rest from, so these
/// greys have hardly a hue of their own.
static GLAZE: Look = Look {
    preset: Preset {
        palette: Both {
            light: palette([0xf3f5f3, 0xffffff, 0x131b18, 0x3b4743, 0xc9d1cd, 0x8f1028, 0x6b3d00, 0x0c5233], "none"),
            dark: palette([0x0e1412, 0x17201d, 0xf1f5f2, 0xb8c4be, 0x37443f, 0xffa8b0, 0xf3c468, 0x8fdcb4], "none"),
        },
        accent: accent(0x0b4f3c, 0x8fd3b4),
        radius: 3.0,
        font: Font::System,
        contrast: Some(7.0),
        glows: false,
        parts: None,
    },
    variants: &[],
    brings: &[Setting::Palette, Setting::Radius, Setting::Background],
    font: Some(r#""Familjen Grotesk", "Familjen Grotesk Ext", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif"#),
    tile: include_str!("tiles/glaze.css"),
    prints: false,
    paints: false,
};

/// Printed in black on white, or the other way round, with one red, for today and for what is overdue.
static LEAF: Look = Look {
    preset: Preset {
        palette: Both {
            light: palette([0xffffff, 0xffffff, 0x111111, 0x4a4a4a, 0xbdbdbd, 0x9c0c17, 0x5e3c00, 0x00561d], "none"),
            dark: palette([0x131313, 0x131313, 0xf3f3f0, 0xb8b8b4, 0x4c4c4a, 0xff9d94, 0xf3c468, 0x8fe39a], "none"),
        },
        accent: accent(0x111111, 0xf3f3f0),
        radius: 0.0,
        font: Font::System,
        contrast: Some(7.0),
        glows: false,
        parts: None,
    },
    variants: &[],
    brings: &[Setting::Palette, Setting::Radius, Setting::Background],
    font: Some(r#""Libre Franklin Tilee", "Libre Franklin Tilee Ext", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif"#),
    tile: include_str!("tiles/leaf.css"),
    prints: true,
    paints: false,
};

/// Two colours, blotting paper and ink, which change places in the dark. No third one says a state: a word does.
static LINES: Look = Look {
    preset: Preset {
        palette: Both {
            light: palette([0xf7cdc6, 0xfdeeeb, 0x1b1d52, 0x33355e, 0xcfa3a6, 0x1b1d52, 0x1b1d52, 0x1b1d52], "none"),
            dark: palette([0x171a3d, 0x0f1130, 0xf7cdc6, 0xd9b3b4, 0x54557f, 0xf7cdc6, 0xf7cdc6, 0xf7cdc6], "none"),
        },
        accent: accent(0x1b1d52, 0xf7cdc6),
        radius: 0.0,
        font: Font::System,
        contrast: Some(7.0),
        glows: false,
        parts: None,
    },
    variants: &[(Variant::Mint, &MINT), (Variant::Butter, &BUTTER), (Variant::Sky, &SKY), (Variant::Stone, &STONE)],
    brings: &[Setting::Palette, Setting::Accent, Setting::Radius, Setting::Density, Setting::Background],
    font: Some(r#""Atkinson Tilee", "Atkinson Tilee Ext", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif"#),
    tile: include_str!("tiles/lines.css"),
    prints: false,
    paints: false,
};

/// One ink on one paper. Colour says only a state; the accent is the ink itself until the person chooses one.
static TERMINAL: Look = Look {
    preset: Preset {
        palette: Both {
            light: palette([0xffffff, 0xffffff, 0x111111, 0x444444, 0x8a8a8a, 0xa30000, 0x5e3c00, 0x00561d], "none"),
            dark: palette([0x0a0a0a, 0x0a0a0a, 0xe6e6e6, 0xb2b2b2, 0x6e6e6e, 0xff9c9c, 0xffd75f, 0x8fe39a], "none"),
        },
        accent: accent(0x111111, 0xe6e6e6),
        radius: 0.0,
        font: Font::Mono,
        contrast: Some(7.0),
        glows: false,
        parts: None,
    },
    variants: &[(Variant::Green, &GREEN), (Variant::Amber, &AMBER), (Variant::Blue, &BLUE)],
    brings: &[Setting::Palette, Setting::Font, Setting::Radius, Setting::Background],
    font: Some(r#""Iosevka Tilee", ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace"#),
    tile: include_str!("tiles/terminal.css"),
    prints: false,
    paints: false,
};

/// The standard before `day`: pure page colours, text at 7:1, quiet hairlines and one soft shadow.
static CALM: Look = Look {
    preset: Preset {
        palette: Both {
            light: palette([0xffffff, 0xffffff, 0x000000, 0x494949, 0xcccccc, 0xa3001b, 0x5e3c00, 0x00592c], "0 1px 2px rgb(0 0 0 / 0.06), 0 4px 16px rgb(0 0 0 / 0.05)"),
            dark: palette([0x000000, 0x000000, 0xffffff, 0xb3b3b3, 0x3d3d3d, 0xff9aa8, 0xffd27a, 0x6ff0ae], "0 1px 2px rgb(0 0 0 / 0.5), 0 4px 16px rgb(0 0 0 / 0.4)"),
        },
        accent: accent(0x57534e, 0x57534e),
        radius: 12.0,
        font: Font::System,
        contrast: Some(7.0),
        glows: false,
        parts: None,
    },
    variants: &[],
    brings: &[],
    font: None,
    tile: "",
    prints: false,
    paints: false,
};

/// Travertine, porcelain tiles and terracotta.
static ATELIER: Look = Look {
    preset: Preset { palette: travertine(), accent: accent(0xc44628, 0xc44628), radius: 10.0, font: Font::Atelier, contrast: Some(4.5), glows: false, parts: None },
    variants: &[],
    brings: &[],
    font: None,
    tile: "",
    prints: false,
    paints: false,
};

/// A plainer look. Nothing here is ever changed: a board that names it keeps its look, to the pixel.
static CLEAN: Look = Look {
    preset: Preset {
        palette: Both {
            light: palette([0xf5f5f2, 0xffffff, 0x1c1c1e, 0x6b6b70, 0xe4e4df, 0xd1435b, 0xb7791f, 0x1f9d61], "0 1px 2px rgb(20 20 24 / 0.04), 0 2px 6px -2px rgb(20 20 24 / 0.05)"),
            dark: palette([0x0f0f11, 0x1a1a1d, 0xececef, 0x9a9aa3, 0x2a2a2f, 0xff6b81, 0xe3a944, 0x3ccf8e], "none"),
        },
        accent: accent(0x4f7cff, 0x4f7cff),
        radius: 14.0,
        font: Font::System,
        contrast: None,
        glows: false,
        parts: None,
    },
    variants: &[],
    brings: &[],
    font: None,
    tile: "",
    prints: false,
    paints: false,
};

/// Warm paper and ink, small corners, a serif.
static PAPER: Look = Look {
    preset: Preset {
        palette: Both {
            light: palette([0xf3ede2, 0xfbf8f1, 0x2a241e, 0x6c5f51, 0xe2d9c8, 0xab3128, 0x83570e, 0x3b6e35], "0 1px 0 rgb(80 60 30 / 0.07), 0 4px 12px -8px rgb(80 60 30 / 0.25)"),
            dark: palette([0x1a1713, 0x24201a, 0xefe6d6, 0xb6a891, 0x3b342a, 0xf2907f, 0xe9bb6a, 0xa3cf91], "0 1px 0 rgb(0 0 0 / 0.3), 0 6px 16px -10px rgb(0 0 0 / 0.6)"),
        },
        accent: accent(0xb4532a, 0xb4532a),
        radius: 6.0,
        font: Font::Serif,
        contrast: Some(4.5),
        glows: false,
        parts: None,
    },
    variants: &[],
    brings: &[],
    font: None,
    tile: "",
    prints: false,
    paints: false,
};

/// For reading: pure page colours, strong lines, all text at 7:1.
static CONTRAST: Look = Look {
    preset: Preset {
        palette: Both {
            light: palette([0xffffff, 0xffffff, 0x000000, 0x333333, 0x6b6b6b, 0xa3001b, 0x5e3c00, 0x00592c], "none"),
            dark: palette([0x000000, 0x000000, 0xffffff, 0xd4d4d4, 0xa3a3a3, 0xff9aa8, 0xffd27a, 0x6ff0ae], "none"),
        },
        accent: accent(0x1f4fd8, 0x1f4fd8),
        radius: 8.0,
        font: Font::System,
        contrast: Some(7.0),
        glows: false,
        parts: None,
    },
    variants: &[],
    brings: &[],
    font: None,
    tile: "",
    prints: false,
    paints: false,
};

/// Pastel and calm: a lavender page, tiles without a border that float on soft shadows.
static SOFT: Look = Look {
    preset: Preset {
        palette: Both {
            light: palette(
                [0xf3f1f8, 0xfdfcff, 0x29253a, 0x625c76, 0xe8e4f2, 0xb8304d, 0x8a5a12, 0x1b7a4f],
                "0 1px 2px rgb(60 48 110 / 0.05), 0 12px 32px -14px rgb(60 48 110 / 0.22)",
            ),
            dark: palette([0x17151f, 0x221f2d, 0xeeebf7, 0xaaa4bf, 0x332f42, 0xff8fa3, 0xf2c070, 0x6fd9a5], "0 1px 2px rgb(0 0 0 / 0.25), 0 14px 34px -14px rgb(0 0 0 / 0.65)"),
        },
        accent: accent(0x8b7cf6, 0x8b7cf6),
        radius: 22.0,
        font: Font::System,
        contrast: Some(4.5),
        glows: false,
        parts: None,
    },
    variants: &[],
    brings: &[],
    font: None,
    tile: "",
    prints: false,
    paints: false,
};

/// Dark first: near-black blue, thin lines, and the accent glows.
static NEON: Look = Look {
    preset: Preset {
        palette: Both {
            light: palette(
                [0xf1f2fb, 0xffffff, 0x0e0f24, 0x535773, 0xd9dbee, 0xc8124a, 0x8a5300, 0x00764a],
                "0 1px 2px rgb(14 15 60 / 0.06), 0 10px 28px -14px rgb(14 15 60 / 0.25)",
            ),
            dark: palette([0x07080f, 0x0e1020, 0xf1f3ff, 0x9ea4c9, 0x232744, 0xff5c8d, 0xffcb52, 0x3df0a6], "none"),
        },
        accent: accent(0x24e1f0, 0x24e1f0),
        radius: 12.0,
        font: Font::System,
        contrast: Some(4.5),
        glows: true,
        parts: None,
    },
    variants: &[],
    brings: &[],
    font: None,
    tile: "",
    prints: false,
    paints: false,
};

/// Mint and forest.
static MINT: Preset = Preset {
    palette: Both {
        light: palette([0xcfe6d6, 0xeef7f0, 0x0f3b2e, 0x27493d, 0x9dbfac, 0x0f3b2e, 0x0f3b2e, 0x0f3b2e], "none"),
        dark: palette([0x0e2f24, 0x09211a, 0xcfe6d6, 0xb0cdbc, 0x4b6f61, 0xcfe6d6, 0xcfe6d6, 0xcfe6d6], "none"),
    },
    accent: accent(0x0f3b2e, 0xcfe6d6),
    radius: 0.0,
    font: Font::System,
    contrast: Some(7.0),
    glows: false,
    parts: None,
};

/// Butter and plum.
static BUTTER: Preset = Preset {
    palette: Both {
        light: palette([0xf6e1a6, 0xfdf5df, 0x4a1d2c, 0x5a3340, 0xd0b985, 0x4a1d2c, 0x4a1d2c, 0x4a1d2c], "none"),
        dark: palette([0x3b1623, 0x2a0f19, 0xf6e1a6, 0xdcc38f, 0x7b5059, 0xf6e1a6, 0xf6e1a6, 0xf6e1a6], "none"),
    },
    accent: accent(0x4a1d2c, 0xf6e1a6),
    radius: 0.0,
    font: Font::System,
    contrast: Some(7.0),
    glows: false,
    parts: None,
};

/// Sky and oxblood.
static SKY: Preset = Preset {
    palette: Both {
        light: palette([0xcbdff0, 0xedf4fa, 0x5b1616, 0x692c2c, 0xa6bccd, 0x5b1616, 0x5b1616, 0x5b1616], "none"),
        dark: palette([0x451212, 0x310c0c, 0xcbdff0, 0xb5c8da, 0x815050, 0xcbdff0, 0xcbdff0, 0xcbdff0], "none"),
    },
    accent: accent(0x5b1616, 0xcbdff0),
    radius: 0.0,
    font: Font::System,
    contrast: Some(7.0),
    glows: false,
    parts: None,
};

/// Stone and black.
static STONE: Preset = Preset {
    palette: Both {
        light: palette([0xe4e2dc, 0xf6f5f2, 0x1c1c1a, 0x3d3c38, 0xbebbb2, 0x1c1c1a, 0x1c1c1a, 0x1c1c1a], "none"),
        dark: palette([0x20201e, 0x161614, 0xe4e2dc, 0xc4c1b9, 0x5d5c57, 0xe4e2dc, 0xe4e2dc, 0xe4e2dc], "none"),
    },
    accent: accent(0x1c1c1a, 0xe4e2dc),
    radius: 0.0,
    font: Font::System,
    contrast: Some(7.0),
    glows: false,
    parts: None,
};

/// Green phosphor; in light, green ink.
static GREEN: Preset = Preset {
    palette: Both {
        light: palette([0xf5faf5, 0xf5faf5, 0x0b3d1c, 0x2a5437, 0x86a890, 0xa30000, 0x5e3c00, 0x00561d], "none"),
        dark: palette([0x07100a, 0x07100a, 0x8cf5a4, 0x74c98a, 0x33704a, 0xff9c9c, 0xffd75f, 0x8fe39a], "none"),
    },
    accent: accent(0x0b3d1c, 0x8cf5a4),
    radius: 0.0,
    font: Font::Mono,
    contrast: Some(7.0),
    glows: false,
    parts: None,
};

/// Amber phosphor; in light, brown ink.
static AMBER: Preset = Preset {
    palette: Both {
        light: palette([0xfffaf0, 0xfffaf0, 0x4a2c00, 0x5f420f, 0xb59a6b, 0xa30000, 0x5e3c00, 0x00561d], "none"),
        dark: palette([0x120c04, 0x120c04, 0xffc04d, 0xd6a04a, 0x7d5d28, 0xff9c9c, 0xffd75f, 0x8fe39a], "none"),
    },
    accent: accent(0x4a2c00, 0xffc04d),
    radius: 0.0,
    font: Font::Mono,
    contrast: Some(7.0),
    glows: false,
    parts: None,
};

/// White on blue; in light, blue ink.
static BLUE: Preset = Preset {
    palette: Both {
        light: palette([0xf3f5ff, 0xf3f5ff, 0x14237a, 0x36428a, 0x8f9acb, 0x960000, 0x5e3c00, 0x00561d], "none"),
        dark: palette([0x0b1a5e, 0x0b1a5e, 0xf0f2ff, 0xc3cbf2, 0x6372c4, 0xffa8a8, 0xffd75f, 0x8fe39a], "none"),
    },
    accent: accent(0x14237a, 0xf0f2ff),
    radius: 0.0,
    font: Font::Mono,
    contrast: Some(7.0),
    glows: false,
    parts: None,
};
