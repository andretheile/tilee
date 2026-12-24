//! What a board looks like: `theme.json`, and the colours, fonts and measures that a tile is given of it.
//!
//! The file names a style and may choose some things besides; whatever it leaves out is the style's own. A tile
//! gets the outcome alone, once for light and once for dark ([`Tokens`]): there all text reads on what is behind it,
//! whatever accent the person chose. The page decides the same in TypeScript (`hub/src/shared/theme.ts`), and both
//! are held to `docs/test-vectors/theme.json`.

mod colour;
mod looks;
mod tokens;
mod words;

use std::fmt::Display;

use serde::{Serialize, Serializer};
use serde_json::{Map, Value};

use crate::json;
use crate::problems::Problems;
use crate::said::Sentence;
use colour::Colour;
use looks::Preset;

pub use tokens::Tokens;
use words::{Chat, Density, Font, FontSize, Gradient, Mode, Pattern, Plate, Style, Today, Variant};

const FILE: &str = "theme.json";

const DIM_MAX: f64 = 0.7;
const BLUR_MAX: f64 = 24.0;
const RADIUS_MAX: f64 = 24.0;
const OPACITY_MIN: f64 = 0.6;

/// The theme of a board. As JSON it is the theme.json that says it.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Theme {
    version: Version,
    mode: Mode,
    style: Style,
    font_size: FontSize,
    density: Density,
    background: Background,
    tile_opacity: f64,
    // What the file chose in the place of the style's own.
    #[serde(skip_serializing_if = "Option::is_none")]
    variant: Option<Variant>,
    #[serde(skip_serializing_if = "Option::is_none")]
    today: Option<Today>,
    #[serde(skip_serializing_if = "Option::is_none")]
    chat: Option<Chat>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pattern: Option<Pattern>,
    #[serde(skip_serializing_if = "Option::is_none")]
    palette: Option<Plate>,
    #[serde(skip_serializing_if = "Option::is_none")]
    accent: Option<Colour>,
    #[serde(skip_serializing_if = "Option::is_none")]
    radius: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    font: Option<Font>,
}

/// Which of the two a look is drawn in.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Scheme {
    Light,
    Dark,
}

/// The one version there is of the file.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Version;

/// What is behind the tiles.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Background {
    None,
    Gradient {
        preset: Gradient,
        #[serde(flatten)]
        softened: Softened,
    },
    /// The person's own picture.
    Image(Softened),
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
struct Softened {
    #[serde(skip_serializing_if = "Option::is_none")]
    dim: Option<f64>,
    /// Pixels.
    #[serde(skip_serializing_if = "Option::is_none")]
    blur: Option<f64>,
}

impl Default for Theme {
    /// The standard look: it shows where nobody chose one.
    fn default() -> Self {
        let background = Background::Gradient { preset: Gradient::Mist, softened: Softened::default() };
        Self { mode: Mode::Light, background, ..Self::of(Style::Day) }
    }
}

impl Theme {
    /// A style with everything its own.
    fn of(style: Style) -> Self {
        Self {
            version: Version,
            mode: Mode::Auto,
            style,
            font_size: FontSize::Medium,
            density: Density::Comfortable,
            background: Background::None,
            tile_opacity: 1.0,
            variant: None,
            today: None,
            chat: None,
            pattern: None,
            palette: None,
            accent: None,
            radius: None,
            font: None,
        }
    }

    /// The text of a theme.json. What is wrong in it is said, and is then as if it were left out; a file that names
    /// no style is laid over the standard look.
    pub fn read(text: &str, problems: &mut Problems) -> Self {
        problems.json(FILE, text).map(|value| Self::checked(&value, problems)).unwrap_or_default()
    }

    /// The theme that the page sends: right in everything, or a sentence that says what is not.
    pub fn from_page(value: &Value) -> Result<Self, String> {
        let mut problems = Problems::default();
        let theme = Self::checked(value, &mut problems);
        problems.first().map_or(Ok(theme), |what| Err(what.to_owned()))
    }

    /// Whether the person's own picture is behind the tiles.
    pub fn shows_picture(&self) -> bool {
        matches!(self.background, Background::Image(_))
    }

    /// What others get of it: the background never leaves its owner's board.
    pub fn without_background(&self) -> Self {
        Self { background: Background::None, tile_opacity: 1.0, ..self.clone() }
    }

    /// What a tile of another account gets of it: light or dark, the style, and the size of the text, which the person
    /// may need to read it. A tile can tell its owner what it is given, and the free values (an accent, a radius)
    /// would tell those who look at it apart, and make one known again in every tile.
    pub fn for_another_account(&self) -> Self {
        Self { mode: self.mode, variant: self.variant, font_size: self.font_size, ..Self::of(self.style) }
    }

    pub fn tokens(&self) -> Tokens {
        Tokens::of(self)
    }

    fn preset(&self) -> &'static Preset {
        let look = self.style.look();
        look.variants.iter().find(|(name, _)| Some(*name) == self.variant).map_or(&look.preset, |(_, preset)| preset)
    }

    fn checked(value: &Value, problems: &mut Problems) -> Self {
        let Value::Object(object) = value else {
            problems.error(FILE, crate::say!("problem.theme_not_object"), "; using the default theme");
            return Self::default();
        };
        let mut theme = object.get("style").and_then(|style| word(&Style::ALL)(style).ok()).map_or_else(Self::default, Self::of);
        problems.unknown_fields(
            FILE,
            "",
            object,
            &["version", "mode", "style", "variant", "today", "chat", "pattern", "palette", "accent", "radius", "font", "fontSize", "density", "background", "tileOpacity"],
        );
        problems.version(FILE, object);

        let mut fields = Fields { object, problems };
        fields.set("mode", &mut theme.mode, word(&Mode::ALL));
        fields.set("style", &mut theme.style, word(&Style::ALL));
        let (own, preset) = ("using the style's own", &theme.style.look().preset);
        fields.choose("variant", &mut theme.variant, own, |value| of_style(word(&Variant::ALL)(value)?, theme.style));
        fields.choose("today", &mut theme.today, own, word(&Today::ALL));
        fields.choose("chat", &mut theme.chat, own, word(&Chat::ALL));
        fields.choose("pattern", &mut theme.pattern, own, word(&Pattern::ALL));
        fields.choose("palette", &mut theme.palette, own, word(&Plate::ALL));
        fields.choose("accent", &mut theme.accent, &format!("{own}, {}", quoted(preset.accent.get(Scheme::Light))), |value| {
            value.as_str().and_then(Colour::read).ok_or_else(|| "must be a hex colour such as \"#4f7cff\"".to_owned().into())
        });
        fields.choose("radius", &mut theme.radius, &format!("{own}, {}", quoted(&preset.radius)), |value| from_to(value, 0.0, RADIUS_MAX));
        fields.choose("font", &mut theme.font, &format!("{own}, {}", quoted(&preset.font)), word(&Font::ALL));
        fields.set("fontSize", &mut theme.font_size, word(&FontSize::ALL));
        fields.set("density", &mut theme.density, word(&Density::ALL));
        fields.set("background", &mut theme.background, Background::read);
        fields.set("tileOpacity", &mut theme.tile_opacity, |value| from_to(value, OPACITY_MIN, 1.0));
        theme
    }
}

/// A variant, when the style has it.
fn of_style(variant: Variant, style: Style) -> Result<Variant, Fault> {
    let has: Vec<_> = style.look().variants.iter().map(|(name, _)| *name).collect();
    if has.contains(&variant) {
        return Ok(variant);
    }
    let has = if has.is_empty() { String::new() } else { format!(" (it has {})", one_of(&has)) };
    Err(format!("is \"{variant}\", which \"{style}\" does not have{has}").into())
}

impl Background {
    fn read(value: &Value) -> Result<Self, Fault> {
        let what = "must be { \"kind\": \"none\" }, { \"kind\": \"gradient\", \"preset\" } or { \"kind\": \"image\" }";
        let object = value.as_object().ok_or_else(|| Fault::from(what.to_owned()))?;
        let (background, fields, what): (_, &[&str], _) = match object.get("kind").and_then(Value::as_str) {
            Some("none") => (Self::None, &["kind"], "none takes no other fields"),
            Some("gradient") => {
                let preset = word(&Gradient::ALL)(object.get("preset").unwrap_or_default()).map_err(|fault| fault.in_part("preset"))?;
                (
                    Self::Gradient { preset, softened: Softened::read(object)? },
                    &["kind", "preset", "dim", "blur"],
                    "a gradient is { \"kind\": \"gradient\", \"preset\", \"dim\", \"blur\" }",
                )
            }
            Some("image") => (Self::Image(Softened::read(object)?), &["kind", "dim", "blur"], "an image is { \"kind\": \"image\", \"dim\", \"blur\" }"),
            _ => return Err(Fault::from(what.to_owned()).in_part("kind")),
        };
        if object.keys().all(|key| fields.contains(&key.as_str())) { Ok(background) } else { Err(what.to_owned().into()) }
    }
}

impl Softened {
    fn read(object: &Map<String, Value>) -> Result<Self, Fault> {
        let part = |name: &'static str, max: f64| object.get(name).map(|value| from_to(value, 0.0, max).map_err(|fault| fault.in_part(name))).transpose();
        Ok(Self { dim: part("dim", DIM_MAX)?, blur: part("blur", BLUR_MAX)? })
    }
}

impl Serialize for Version {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_u8(1)
    }
}

/// The fields of a theme.json while they are read.
struct Fields<'a> {
    object: &'a Map<String, Value>,
    problems: &'a mut Problems,
}

/// What is wrong with a field: in which part of it, if not in all of it, and what is asked for.
struct Fault {
    part: Option<&'static str>,
    what: String,
}

impl Fields<'_> {
    /// A field that always has a value: `target` keeps the one it has when the file's is wrong.
    fn set<T: Serialize>(&mut self, name: &str, target: &mut T, read: impl Fn(&Value) -> Result<T, Fault>) {
        if let Some(value) = self.read(name, &format!("using {}", quoted(target)), read) {
            *target = value;
        }
    }

    /// A field that the style decides when the file does not.
    fn choose<T>(&mut self, name: &str, target: &mut Option<T>, instead: &str, read: impl Fn(&Value) -> Result<T, Fault>) {
        *target = self.read(name, instead, read);
    }

    fn read<T>(&mut self, name: &str, instead: &str, read: impl Fn(&Value) -> Result<T, Fault>) -> Option<T> {
        let Fault { part, what } = match read(self.object.get(name)?) {
            Ok(value) => return Some(value),
            Err(fault) => fault,
        };
        let part = part.map(|part| format!(".{part}")).unwrap_or_default();
        let outcome = format!("; {instead}");
        self.problems.error(FILE, Sentence::plain(format!("{name}{part} {what}{outcome}")), &outcome);
        None
    }
}

impl From<String> for Fault {
    fn from(what: String) -> Self {
        Self { part: None, what }
    }
}

impl Fault {
    fn in_part(self, part: &'static str) -> Self {
        Self { part: Some(part), ..self }
    }
}

/// Reads one of `all` words.
fn word<T: Copy + Display>(all: &[T]) -> impl Fn(&Value) -> Result<T, Fault> {
    |value| {
        let found = value.as_str().and_then(|text| all.iter().find(|word| word.to_string() == text));
        found.copied().ok_or_else(|| format!("must be {}", one_of(all)).into())
    }
}

fn from_to(value: &Value, min: f64, max: f64) -> Result<f64, Fault> {
    let number = value.as_f64().ok_or_else(|| format!("must be a number from {min} to {max}"))?;
    if (min..=max).contains(&number) { Ok(number) } else { Err(format!("must be from {min} to {max}").into()) }
}

/// `"a", "b" or "c"`.
fn one_of<T: Display>(words: &[T]) -> String {
    let mut words: Vec<_> = words.iter().map(|word| format!("\"{word}\"")).collect();
    let last = words.pop().unwrap_or_default();
    if words.is_empty() { last } else { format!("{} or {last}", words.join(", ")) }
}

/// A value as JSON has it.
fn quoted(value: &impl Serialize) -> String {
    json::stringify(&serde_json::to_value(value).unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::colour::{BLACK, WHITE};
    use super::*;
    use crate::hash;

    fn cases() -> Value {
        json::parse(include_str!("../../../../docs/test-vectors/theme.json")).unwrap()
    }

    fn read(file: &Value) -> (Theme, Vec<String>) {
        let mut problems = Problems::default();
        let theme = Theme::read(&file.to_string(), &mut problems);
        (theme, problems.list().into_iter().map(|problem| problem.message).collect())
    }

    #[test]
    fn a_tile_is_given_what_the_page_is_drawn_with() {
        for case in cases()["tokens"].as_array().unwrap() {
            let (theme, problems) = read(&case["file"]);
            assert_eq!(problems, [""; 0], "{}", case["file"]);
            let tokens = theme.tokens();
            assert!(json::same(&json!(tokens), &case["tokens"]), "{}: {}", case["file"], json!(tokens));
            assert_eq!(hash::sha256(tokens.tile_css()), case["css"], "{}", case["file"]);
        }
    }

    #[test]
    fn what_is_wrong_is_said_and_the_rest_is_used() {
        for case in cases()["wrong"].as_array().unwrap() {
            let (theme, problems) = read(&case["file"]);
            assert!(json::same(&json!(theme), &case["theme"]), "{}: {}", case["file"], json!(theme));
            assert_eq!(json!(problems), case["problems"]);
        }
    }

    #[test]
    fn the_page_may_send_nothing_wrong() {
        let theme = json!({ "version": 1, "style": "lines", "variant": "sky", "accent": "#ABC", "background": { "kind": "image", "blur": 3 } });
        assert_eq!(Theme::from_page(&theme).unwrap(), read(&theme).0);
        let refused = |theme: Value| Theme::from_page(&theme).unwrap_err();
        assert_eq!(refused(json!({ "accent": "red", "radius": 99 })), "accent must be a hex colour such as \"#4f7cff\"");
        assert_eq!(refused(json!({ "css": "body {}" })), "css is not a known field");
        assert_eq!(refused(json!([])), "must be a JSON object");
        assert_eq!(refused(json!({ "background": { "kind": "image", "dim": 1 } })), "background.dim must be from 0 to 0.7");
    }

    #[test]
    fn a_file_that_is_no_json_shows_the_standard_look() {
        let mut problems = Problems::default();
        assert_eq!(Theme::read("{", &mut problems), Theme::default());
        assert!(problems.list()[0].message.starts_with("is not valid JSON: "));
        assert_eq!(Theme::read("\u{feff}{\"style\":\"neon\"}", &mut Problems::default()), Theme::of(Style::Neon));
    }

    #[test]
    fn others_get_no_background_and_a_tile_of_theirs_no_choice_of_the_persons() {
        let (theme, _) = read(&json!({
            "style": "day", "variant": "soft", "mode": "dark", "fontSize": "large", "accent": "#123456", "radius": 1, "density": "compact",
            "background": { "kind": "image" }, "tileOpacity": 0.7,
        }));
        assert!(theme.shows_picture() && !theme.without_background().shows_picture());
        assert_eq!(theme.without_background().accent, theme.accent);
        let plain = read(&json!({ "style": "day", "variant": "soft", "mode": "dark", "fontSize": "large" })).0;
        assert_eq!(theme.for_another_account(), plain);
    }

    /// Every style and variant with every plate, light and dark, solid and not, with accents that are hard to read.
    #[test]
    fn all_text_reads_whatever_the_person_chose() {
        let accents = [None, Some(0xffff00), Some(0x0000ff), Some(0x00ff00), Some(0xffffff), Some(0x000000), Some(0x808080), Some(0xff8800), Some(0x4f7cff)];
        let plates: Vec<_> = Plate::ALL.into_iter().map(Some).chain([None]).collect();
        for style in Style::ALL {
            for variant in style.look().variants.iter().map(|(variant, _)| Some(*variant)).chain([None]) {
                for (&palette, tile_opacity) in plates.iter().flat_map(|plate| [(plate, 1.0), (plate, OPACITY_MIN)]) {
                    for accent in accents.map(|accent| accent.map(Colour)) {
                        let background = Background::Image(Softened::default());
                        let theme = Theme { variant, palette, accent, background, tile_opacity, ..Theme::of(style) };
                        let least = theme.preset().contrast.or(palette.map(|_| tokens::READABLE));
                        // `clean` in its own colours is as it was drawn.
                        let Some(least) = least else { continue };
                        theme.tokens().check_contrast(least);
                    }
                }
            }
        }
    }

    #[test]
    fn a_colour_is_moved_no_further_than_it_has_to_be() {
        let yellow = Colour(0xffff00).readable_on(&[WHITE], 4.5, colour::Toward::Dark);
        assert!((4.5..4.6).contains(&yellow.contrast(WHITE)), "{yellow}");
        assert_eq!(Colour(0x111111).readable_on(&[WHITE], 4.5, colour::Toward::Dark), Colour(0x111111));
        assert_eq!(Colour(0x777777).readable_on(&[BLACK, WHITE], 21.0, colour::Toward::Dark), BLACK);
        assert_eq!(Colour::read("#Af0"), Some(Colour(0xaaff00)));
        assert_eq!(Colour(0x00000f).to_string(), "#00000f");
        for no in ["", "#", "#12", "#12345", "#1234567", "123456", "#+12345", "#12345\u{e9}"] {
            assert_eq!(Colour::read(no), None, "{no}");
        }
    }
}
