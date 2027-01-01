use std::borrow::Cow;

use serde::Serialize;

use super::colour::{Colour, Toward, WHITE};
use super::looks::{Palette, Setting};
use super::paints::{self, Painted};
use super::parts::{Inks, Parts};
use super::{Background, Density, Font, FontSize, Mode, Scheme, Style, Theme, Variant};

/// What a tile is given of its board's look, for light and for dark, so that its document is drawn right before anybody
/// says which of the two it is.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Tokens {
    mode: Mode,
    light: Shown,
    dark: Shown,
}

/// The look in one of the two. These fields and no others: every tile can read them, so nothing here says more of the
/// person than what the board looks like.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Shown {
    mode: Scheme,
    style: Style,
    #[serde(skip_serializing_if = "Option::is_none")]
    variant: Option<Variant>,
    bg: Colour,
    surface: Colour,
    #[serde(flatten)]
    text: Text,
    border: Colour,
    /// Pixels.
    radius: f64,
    /// As CSS writes a `font-family`.
    font: &'static str,
    /// Pixels between two tiles.
    gap: u8,
    density: Density,
    font_size: FontSize,
    zoom: f64,
    shadow: Cow<'static, str>,
    glow: String,
    /// Below 1 over a background, and 0 in a tile of another account that the page paints.
    tile_opacity: f64,
    /// A tile is given these as CSS.
    #[serde(skip)]
    parts: Option<Parts>,
}

/// The colours that are read.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Text {
    pub fg: Colour,
    pub muted: Colour,
    pub accent: Colour,
    /// What is written on the accent.
    pub accent_fg: Colour,
    pub danger: Colour,
    pub warning: Colour,
    pub success: Colour,
}

/// The contrast of text on what may be behind it, where a style asks for none of its own (WCAG AA).
pub(super) const READABLE: f64 = 4.5;
/// So much of the ink is in the thin tints of the page and the tiles that text stands on too: behind a figure, a tag, a row.
pub(super) const TINT: f64 = 0.08;

const INK: Colour = Colour(0x0b0b10);
/// The ink on a light accent of `clean`.
const CLEAN_INK: Colour = Colour(0x111113);

impl Tokens {
    /// `tile`: the one that they are for; without it they are the board's.
    pub(super) fn of(theme: &Theme, tile: Option<&str>) -> Self {
        let mode = if theme.mode == Mode::Auto && theme.preset().glows { Mode::Dark } else { theme.mode };
        let shown = |scheme| Shown::of(theme, scheme).in_its_paint(theme, tile, scheme);
        match mode {
            Mode::Auto => Self { mode, light: shown(Scheme::Light), dark: shown(Scheme::Dark) },
            Mode::Light => Self { mode, light: shown(Scheme::Light), dark: shown(Scheme::Light) },
            Mode::Dark => Self { mode, light: shown(Scheme::Dark), dark: shown(Scheme::Dark) },
        }
    }

    /// The CSS that the look has for its tiles, for a document that is drawn before anybody says whether it is light or dark;
    /// empty for a look that has none.
    pub fn tile_css(&self) -> String {
        let dark = self.dark.parts.as_ref().filter(|_| self.mode == Mode::Auto).map(|parts| parts.tile_variables(&self.dark.inks(), self.dark.mode)).unwrap_or_default();
        let dark = if dark.is_empty() { dark } else { format!("\n@media (prefers-color-scheme: dark) {{\n@layer board {{\n{dark}}}\n}}") };
        self.tile_css_in(false) + &dark
    }

    /// The same for one of light and dark.
    pub fn tile_css_in(&self, is_dark: bool) -> String {
        let shown = if is_dark { &self.dark } else { &self.light };
        let look = self.light.style.look();
        // A look that is printed says today in its red, or in the accent the person chose.
        let second = look.prints && self.light.text.accent != self.light.text.fg;
        let parts = shown.parts.as_ref().map(|parts| parts.tile_css(&shown.inks(), shown.mode)).unwrap_or_default();
        format!("{}{}{parts}", look.tile, if second { "\n@layer board { :root { --t-second: var(--board-accent); } }" } else { "" })
    }
}

#[cfg(test)]
impl Tokens {
    /// Panics when a text of either reads worse than `least` on something that may be behind it.
    pub(super) fn check_contrast(&self, least: f64) {
        for shown in [&self.light, &self.dark] {
            let text = &shown.text;
            let behind = shown.surface.over_grey(shown.tile_opacity, shown.mode.worst_behind_tile());
            for colour in [text.fg, text.muted, text.accent, text.danger, text.warning, text.success] {
                for ground in [shown.surface, shown.bg, behind] {
                    assert!(colour.contrast(ground) >= least, "{colour} on {ground}: {shown:?}");
                }
            }
            assert!(text.accent_fg.contrast(text.accent) >= least, "{shown:?}");
        }
    }

    /// Panics when a text of either reads worse than `least` on the tile that the page paints behind it.
    pub(super) fn check_on(&self, painted: &Self, least: f64) {
        for (shown, behind) in [(&self.light, &painted.light), (&self.dark, &painted.dark)] {
            let text = &shown.text;
            for colour in [text.fg, text.muted, text.accent, text.danger, text.warning, text.success] {
                assert!(colour.contrast(behind.surface) >= least, "{colour} on {}: {shown:?}", behind.surface);
            }
        }
    }

    /// Panics when a text of either reads worse than `least` on something that may be behind it, or on a thin tint of that.
    pub(super) fn check_tinted(&self, least: f64) {
        self.check_contrast(least);
        for shown in [&self.light, &self.dark] {
            let text = &shown.text;
            let behind = shown.surface.over_grey(shown.tile_opacity, shown.mode.worst_behind_tile());
            for ground in [shown.surface, shown.bg, behind].map(|ground| text.fg.over(TINT, ground)) {
                for colour in [text.fg, text.muted, text.accent, text.danger, text.warning, text.success] {
                    assert!(colour.contrast(ground) >= least, "{colour} on the tint {ground}: {shown:?}");
                }
            }
        }
    }
}

impl Shown {
    fn of(theme: &Theme, scheme: Scheme) -> Self {
        let (look, preset) = (theme.style.look(), theme.preset());
        // What the look brings itself hides what the file holds of it.
        let free = |setting: Setting| !look.brings.contains(&setting);
        let plate = theme.palette.filter(|_| free(Setting::Palette));
        let palette = plate.map_or(&preset.palette, |plate| plate.palette()).get(scheme);
        let accent = theme.accent.filter(|_| free(Setting::Accent)).unwrap_or(*preset.accent.get(scheme));
        let of_the_mix = look.paints.then(|| (paints::palette(theme.mix(), scheme, palette), paints::accent(theme.mix(), scheme)));
        let (palette, accent) = of_the_mix.as_ref().map_or((palette, accent), |(palette, accent)| (palette, *accent));
        let font = theme.font.filter(|_| free(Setting::Font));
        let density = if free(Setting::Density) { theme.density } else { Density::Comfortable };
        let parts = theme.parts().map(Cow::into_owned);
        let tile_opacity = match &parts {
            _ if theme.background != Background::None && free(Setting::Background) => theme.tile_opacity,
            Some(parts) => parts.tile_opacity(),
            None => 1.0,
        };

        let grounds = grounds(palette, tile_opacity, scheme);
        let toward = scheme.toward_ink();
        let text = match preset.contrast {
            None if plate.is_none() => {
                let neutral = |colour: Colour| if tile_opacity < 1.0 { colour.readable_on(&grounds, READABLE, toward) } else { colour };
                Text {
                    fg: neutral(palette.fg),
                    muted: neutral(palette.muted),
                    accent,
                    // White as long as it keeps 3:1, which is what people expect on a colour.
                    accent_fg: if WHITE.contrast(accent) >= 3.0 { WHITE } else { CLEAN_INK },
                    danger: palette.danger,
                    warning: palette.warning,
                    success: palette.success,
                }
            }
            contrast => Text::on(grounds, palette, accent, contrast.unwrap_or(READABLE), toward, theme.wears.is_some()),
        };
        let glow = |line: f64, far: &str, light: f64| format!("0 0 0 1px {}, {far} {}", text.accent.with_alpha(line), text.accent.with_alpha(light));
        Self {
            mode: scheme,
            style: theme.style,
            variant: theme.variant,
            bg: palette.bg,
            surface: palette.surface,
            border: palette.border,
            radius: theme.radius.filter(|_| free(Setting::Radius)).unwrap_or(preset.radius),
            font: font.map(Font::stack).or(look.font).unwrap_or(preset.font.stack()),
            gap: match density {
                Density::Comfortable => 16,
                Density::Compact => 10,
            },
            density,
            font_size: theme.font_size,
            zoom: match theme.font_size {
                FontSize::Small => 0.9,
                FontSize::Medium => 1.0,
                FontSize::Large => 1.12,
                FontSize::Xlarge => 1.25,
            },
            shadow: palette.shadow.clone(),
            glow: match scheme {
                _ if !preset.glows => "none".into(),
                Scheme::Light => glow(0.22, "0 10px 26px -12px", 0.5),
                Scheme::Dark => glow(0.32, "0 0 24px -6px", 0.55),
            },
            tile_opacity,
            text,
            parts,
        }
    }

    /// The same in the colour of the tile that it is for, in a look that gives each tile one.
    fn in_its_paint(self, theme: &Theme, tile: Option<&str>, scheme: Scheme) -> Self {
        if let Some(is_deep) = theme.another_is_deep {
            let deep = is_deep && scheme == Scheme::Light;
            // What reads on the colour that is hardest to write on, the sage or the red, reads on the others too.
            let surface = paints::painted(&paints::STANDARD, if deep { 3 } else { 2 }, scheme).surface;
            let shown = self.on(theme, paints::painted(&paints::STANDARD, if deep { 7 } else { 4 }, scheme));
            return Self { bg: surface, surface, text: Text { accent_fg: surface, ..shown.text.clone() }, tile_opacity: 0.0, ..shown };
        }
        match tile {
            Some(tile) if theme.style.look().paints => self.on(theme, paints::painted(theme.mix(), theme.paint_of(tile), scheme)),
            _ => self,
        }
    }

    /// The same on a colour of its own, with each that is written with moved to where it reads there.
    fn on(self, theme: &Theme, paint: Painted) -> Self {
        let Painted { deep, surface, fg, muted, border } = paint;
        let mode = if deep { Scheme::Dark } else { Scheme::Light };
        let Palette { danger, warning, success, .. } = theme.preset().palette.get(mode);
        let reads = |colour: &Colour| colour.readable_on(&[surface], paints::READS, mode.toward_ink());
        let text = Text { fg, muted, accent: fg, accent_fg: surface, danger: reads(danger), warning: reads(warning), success: reads(success) };
        Self { mode, bg: surface, surface, border, text, ..self }
    }

    fn inks(&self) -> Inks {
        Inks { bg: self.bg, surface: self.surface, fg: self.text.fg, muted: self.text.muted, border: self.border, accent: self.text.accent }
    }
}

/// What text stands on: the tiles and the page, and the worst that shows through a tile that is not solid.
pub(super) fn grounds(palette: &Palette, tile_opacity: f64, scheme: Scheme) -> Vec<Colour> {
    let behind = (tile_opacity < 1.0).then(|| palette.surface.over_grey(tile_opacity, scheme.worst_behind_tile()));
    [palette.surface, palette.bg].into_iter().chain(behind).collect()
}

impl Text {
    /// The colours of a palette, each moved until it reads on all grounds. For a palette that nobody at Tilee chose that holds
    /// `on_tints` of them too, which come from the ink: it is moved first, and then everything is measured on what it gives.
    pub(super) fn on(mut grounds: Vec<Colour>, palette: &Palette, accent: Colour, contrast: f64, toward: Toward, on_tints: bool) -> Self {
        let mut ink = palette.fg.readable_on(&grounds, contrast, toward);
        if on_tints {
            let plain = grounds.clone();
            let tinted = |ink: Colour| plain.iter().copied().chain(plain.iter().map(|ground| ink.over(TINT, *ground))).collect::<Vec<_>>();
            // Another ink makes other tints. It moves one way only, so this comes to an end.
            loop {
                grounds = tinted(ink);
                let moved = ink.readable_on(&grounds, contrast, toward);
                if moved == ink {
                    break;
                }
                ink = moved;
            }
        }
        let read = |colour: Colour| colour.readable_on(&grounds, contrast, toward);
        let accent = read(accent);
        let (accent_fg, away) = if WHITE.contrast(accent) >= INK.contrast(accent) { (WHITE, Toward::Dark) } else { (INK, Toward::Light) };
        Self {
            fg: read(ink),
            muted: read(palette.muted),
            accent: accent.readable_on(&[accent_fg], contrast, away),
            accent_fg,
            danger: read(palette.danger),
            warning: read(palette.warning),
            success: read(palette.success),
        }
    }
}

impl Scheme {
    /// As the files say it.
    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Light => "light",
            Self::Dark => "dark",
        }
    }

    /// Text moves away from the page: darker on a light one.
    pub(super) fn toward_ink(self) -> Toward {
        match self {
            Self::Light => Toward::Dark,
            Self::Dark => Toward::Light,
        }
    }

    /// The grey, from 0 to 1, that reads worst behind a tile which is not solid. The page squeezes whatever is there
    /// into a band near its own lightness (`TILE_BACKDROP` in `shell/src/shared/theme.ts`): 0.406 to 0.994 in light, 0.174 to 0.426 in dark.
    fn worst_behind_tile(self) -> f64 {
        match self {
            Self::Light => 0.406,
            Self::Dark => 0.426,
        }
    }
}

impl Font {
    /// Fonts that the person has: none is loaded from anywhere.
    const fn stack(self) -> &'static str {
        match self {
            Self::Atelier => r#""Plus Jakarta Sans", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif"#,
            Self::System => r#"ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif"#,
            Self::Serif => r#"ui-serif, "New York", "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif"#,
            Self::Mono => r#"ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace"#,
            Self::Rounded => {
                r#"ui-rounded, "SF Pro Rounded", "Hiragino Maru Gothic ProN", Quicksand, Comfortaa, Manjari, "Arial Rounded MT", "Arial Rounded MT Bold", Calibri, source-sans-pro, sans-serif"#
            }
            Self::Plain => r#""MS Sans Serif", "Microsoft Sans Serif", Arial, "Liberation Sans", Helvetica, sans-serif"#,
        }
    }
}
