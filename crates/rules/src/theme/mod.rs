//! What a board looks like: `theme.json`, and the colours, fonts and measures that a tile is given of it.
//!
//! The file names a style and may choose some things besides; whatever it leaves out is the style's own. A tile
//! gets the outcome alone, once for light and once for dark ([`Tokens`]): there all text reads on what is behind it,
//! whatever accent the person chose. The page decides the same in TypeScript (`shell/src/shared/theme.ts`), and both
//! are held to `docs/test-vectors/theme.json`.

mod colour;
mod css;
mod looks;
mod own;
mod paints;
mod parts;
mod tokens;
mod values;
mod words;

use std::borrow::Cow;
use std::fmt::Display;
use std::sync::Arc;

use schemars::JsonSchema;
use serde::Serialize;
use serde_json::{Map, Value};

use crate::fields::{self, Version, one_of};
use crate::json;
use crate::names::TileName;
use crate::problems::Problems;
use crate::said::Sentence;
use colour::Colour;
use css::Css;
use looks::Preset;

use own::Worn;
use paints::Paints;
use parts::Parts;

pub use own::{Looks, MAX_BYTES as LOOK_MAX_BYTES, OwnLook, Taken as LookTaken};
pub use tokens::Tokens;
pub use values::{Moved, Values as LookValues};
use words::{Chat, Density, Font, FontSize, Gradient, Mode, Pattern, Plate, Style, Today, Variant};

const FILE: &str = "theme.json";

const DIM_MAX: f64 = 0.7;
const BLUR_MAX: f64 = 24.0;
const RADIUS_MAX: f64 = 24.0;
const OPACITY_MIN: f64 = 0.6;

/// The theme of a board. As JSON it is the theme.json that says it.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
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
    /// The colours of the tiles, in a look that gives each tile one of its own.
    #[serde(skip_serializing_if = "Option::is_none")]
    paints: Option<Paints>,
    #[serde(skip_serializing_if = "Option::is_none")]
    radius: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    font: Option<Font>,
    #[serde(skip_serializing_if = "Option::is_none")]
    parts: Option<Box<Parts>>,
    /// For its owner alone.
    #[serde(skip_serializing_if = "Option::is_none")]
    css: Option<Css>,
    /// A look of the person's own, which takes the place of a variant. Its name goes to nobody but them.
    #[serde(skip_serializing_if = "Option::is_none")]
    look: Option<TileName>,
    #[serde(skip)]
    wears: Option<Arc<OwnLook>>,
    /// It is for a tile of another account, in such a look: whether that is written on in white while it is light.
    #[serde(skip)]
    another_is_deep: Option<bool>,
}

/// A theme as a page gets it: with what is drawn of a look of the person's own, which is in no table of the page's.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "ThemeFile")]
pub struct ForPage<'a> {
    #[serde(flatten)]
    theme: Cow<'a, Theme>,
    #[serde(skip_serializing_if = "Option::is_none")]
    wears: Option<Cow<'a, Worn>>,
}

/// Which of the two a look is drawn in.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Scheme {
    Light,
    Dark,
}

/// What is behind the tiles.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "lowercase")]
#[schemars(rename = "ThemeBackground")]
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

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, JsonSchema)]
#[schemars(inline)]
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
        Self { mode: Mode::Light, ..Self::of(Style::Tilee) }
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
            paints: None,
            radius: None,
            font: None,
            parts: None,
            css: None,
            look: None,
            wears: None,
            another_is_deep: None,
        }
    }

    /// The text of a theme.json. What is wrong in it is said, and is then as if it were left out; a file that names
    /// no style is laid over the standard look. `looks`: those that the person has of their own.
    pub fn read(text: &str, looks: &Looks, problems: &mut Problems) -> Self {
        problems.json(FILE, text).map(|value| Self::checked(&value, looks, problems)).unwrap_or_default()
    }

    /// The theme that the page sends: right in everything, or a sentence that says what is not.
    pub fn from_page(value: &Value, looks: &Looks) -> Result<Self, String> {
        let mut problems = Problems::default();
        let theme = Self::checked(value, looks, &mut problems);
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

    /// The same board in the standard look, with what is no part of a look: light or dark, the size of the text, the spacing,
    /// the tiles' colours and a picture of the person's own. A gradient goes, since the look before had one that nobody
    /// chose. `None` for a board that has the standard look.
    pub fn in_standard_look(&self) -> Option<Self> {
        let Self { mode, font_size, density, tile_opacity, ref paints, .. } = *self;
        let background = if let Background::Image(_) = self.background { self.background } else { Background::None };
        let standard = Self { mode, font_size, density, background, tile_opacity, paints: paints.clone(), ..Self::default() };
        (self.style != standard.style).then_some(standard)
    }

    /// What a tile of another account gets of it: light or dark, the style, and the size of the text, which the person
    /// may need to read it. A tile can tell its owner what it is given, and the free values (an accent, a radius)
    /// would tell those who look at it apart, and make one known again in every tile. In a look whose tiles have colours of
    /// their own, the tile learns only whether it is written on in ink or in white, and lets through what the board paints
    /// behind it. `tile`: what the board calls it, `@sam/chores`.
    pub fn for_another_account(&self, tile: &str) -> Self {
        let another_is_deep = self.style.look().paints.then(|| paints::painted(self.mix(), self.paint_of(tile), Scheme::Light).deep);
        Self { mode: self.mode, variant: self.variant, font_size: self.font_size, another_is_deep, ..Self::of(self.style) }
    }

    /// What the board itself is drawn in.
    pub fn tokens(&self) -> Tokens {
        Tokens::of(self, None)
    }

    /// What the tile of this name is drawn in, which has a colour of its own in some looks.
    pub fn tokens_of(&self, tile: &str) -> Tokens {
        Tokens::of(self, Some(tile))
    }

    fn mix(&self) -> &paints::Mix {
        self.paints.as_ref().map_or(&paints::STANDARD, Paints::mix)
    }

    /// The number of a tile's colour in the mix.
    fn paint_of(&self, tile: &str) -> u8 {
        self.paints.as_ref().map_or_else(|| paints::own(tile), |paints| paints.number(tile))
    }

    /// For its owner's page.
    pub fn for_page(&self) -> ForPage<'_> {
        ForPage { theme: Cow::Borrowed(self), wears: self.wears.as_deref().map(|look| Cow::Borrowed(look.wears())) }
    }

    /// For somebody else's page, who sees the look and does not learn what its owner calls it, nor the names of tiles that
    /// are not `shown` there. CSS is for its owner's page alone.
    pub fn for_visitors(&self, shown: impl Fn(&str) -> bool) -> ForPage<'static> {
        let paints = self.paints.as_ref().and_then(|paints| paints.without_hidden(shown));
        let wears = self.wears.as_deref().map(|look| Cow::Owned(Worn { preset: look.wears().preset.clone(), css: None }));
        ForPage { theme: Cow::Owned(Self { look: None, css: None, paints, ..self.clone() }), wears }
    }

    /// The same for the page of a public link, which shows one tile and is not told its name: its colour has the empty one.
    pub fn for_link(&self, tile: &str) -> ForPage<'static> {
        let paints = self.style.look().paints.then(|| Paints::of_one(self.paints.as_ref(), self.paint_of(tile)));
        Self { paints, ..self.clone() }.for_visitors(str::is_empty)
    }

    /// The CSS that the person's own tiles get on their board, after that of the look. A tile that anybody else sees gets none.
    pub fn css_for_own_tiles(&self) -> &str {
        let of_the_look = || self.wears.as_deref().and_then(|look| look.wears().css.as_ref());
        self.css.as_ref().or_else(of_the_look).map(Css::tiles).unwrap_or_default()
    }

    /// The parts that show: those of the look, with what the file says of them. A style that is drawn in its own way has none.
    fn parts(&self) -> Option<Cow<'_, Parts>> {
        let of_the_look = self.preset().parts.as_ref().map(Cow::Borrowed);
        match (&self.parts, of_the_look) {
            _ if !self.style.look().brings.is_empty() => None,
            (Some(parts), Some(under)) => Some(Cow::Owned(parts.over(&under))),
            (Some(parts), None) => Some(Cow::Borrowed(&**parts)),
            (None, under) => under,
        }
    }

    fn preset(&self) -> &Preset {
        if let Some(look) = &self.wears {
            return &look.wears().preset;
        }
        let look = self.style.look();
        look.variants.iter().find(|(name, _)| Some(*name) == self.variant).map_or(&look.preset, |(_, preset)| preset)
    }

    fn checked(value: &Value, looks: &Looks, problems: &mut Problems) -> Self {
        let Value::Object(object) = value else {
            problems.error(FILE, crate::say!("problem.theme_not_object"), "; using the default theme");
            return Self::default();
        };
        let named = object.get("look").and_then(Value::as_str).and_then(|name| looks.named(name).ok());
        let style = named.as_ref().map(|(_, look)| look.base()).or_else(|| word(&Style::ALL)(object.get("style")?).ok());
        let mut theme = style.map_or_else(Self::default, Self::of);
        problems.unknown_fields(
            FILE,
            "",
            object,
            &[
                "version",
                "mode",
                "style",
                "variant",
                "today",
                "chat",
                "pattern",
                "palette",
                "accent",
                "paints",
                "radius",
                "font",
                "parts",
                "css",
                "look",
                "fontSize",
                "density",
                "background",
                "tileOpacity",
            ],
        );
        problems.version(FILE, object);

        let mut fields = Fields { object, problems };
        fields.set("mode", &mut theme.mode, word(&Mode::ALL));
        fields.set("style", &mut theme.style, |value| match (word(&Style::ALL)(value)?, &named) {
            (style, Some((name, look))) if style != look.base() => Err(format!("is \"{style}\", and the look \"{name}\" is made from \"{}\"", look.base()).into()),
            (style, _) => Ok(style),
        });
        let own = "using the style's own";
        let mut look = None;
        fields.choose("look", &mut look, own, |value| looks.named(fields::text(Some(value), "a text")?).map_err(Fault::from));
        let preset = look.as_ref().map_or(&theme.style.look().preset, |(_, look)| &look.wears().preset);
        fields.choose("variant", &mut theme.variant, own, |value| match &look {
            Some((name, _)) => Err(format!("has no place beside the look \"{name}\"").into()),
            None => of_style(word(&Variant::ALL)(value)?, theme.style),
        });
        fields.choose("today", &mut theme.today, own, word(&Today::ALL));
        fields.choose("chat", &mut theme.chat, own, word(&Chat::ALL));
        fields.choose("pattern", &mut theme.pattern, own, word(&Pattern::ALL));
        fields.choose("palette", &mut theme.palette, own, word(&Plate::ALL));
        fields.choose("accent", &mut theme.accent, &format!("{own}, {}", quoted(preset.accent.get(Scheme::Light))), |value| {
            value.as_str().and_then(Colour::read).ok_or_else(|| "must be a hex colour such as \"#4f7cff\"".to_owned().into())
        });
        fields.choose("paints", &mut theme.paints, own, Paints::read);
        fields.choose("radius", &mut theme.radius, &format!("{own}, {}", quoted(&preset.radius)), |value| from_to(value, 0.0, RADIUS_MAX));
        fields.choose("font", &mut theme.font, &format!("{own}, {}", quoted(&preset.font)), word(&Font::ALL));
        fields.choose("parts", &mut theme.parts, own, |value| Parts::read(value).map(Box::new).map_err(Fault::from));
        fields.choose("css", &mut theme.css, own, |value| Css::read(value).map_err(Fault::from));
        fields.set("fontSize", &mut theme.font_size, word(&FontSize::ALL));
        fields.set("density", &mut theme.density, word(&Density::ALL));
        fields.set("background", &mut theme.background, Background::read);
        fields.set("tileOpacity", &mut theme.tile_opacity, |value| from_to(value, OPACITY_MIN, 1.0));
        (theme.look, theme.wears) = look.unzip();
        theme
    }
}

/// The text of a theme.json that wears this look no more, for when the look goes; `None` when it does not wear it. All else that
/// it says stays, and the look's base shows, which stands beside the name.
pub fn take_off(text: &str, look: &TileName) -> Option<String> {
    let mut theme = json::parse(text.strip_prefix('\u{feff}').unwrap_or(text)).ok()?;
    let fields = theme.as_object_mut()?;
    fields.get("look").filter(|worn| worn.as_str() == Some(look))?;
    fields.shift_remove("look");
    json::file_text(&theme, Some(text))
}

/// A variant, when the style has it.
fn of_style(variant: Variant, style: Style) -> Result<Variant, Fault> {
    let has: Vec<_> = style.look().variants.iter().map(|(name, _)| *name).collect();
    if has.contains(&variant) {
        return Ok(variant);
    }
    let has = if has.is_empty() { String::new() } else { format!(" (it has {})", one_of(has)) };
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
    move |value| {
        let found = value.as_str().and_then(|text| all.iter().find(|word| word.to_string() == text));
        found.copied().ok_or_else(|| format!("must be {}", one_of(all)).into())
    }
}

fn from_to(value: &Value, min: f64, max: f64) -> Result<f64, Fault> {
    let number = value.as_f64().ok_or_else(|| format!("must be a number from {min} to {max}"))?;
    if (min..=max).contains(&number) { Ok(number) } else { Err(format!("must be from {min} to {max}").into()) }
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
        wearing(file, &Value::Null)
    }

    /// The theme on a board that has these looks, by their names.
    fn wearing(file: &Value, looks: &Value) -> (Theme, Vec<String>) {
        let files: Vec<_> = looks.as_object().into_iter().flatten().map(|(name, look)| (TileName::try_from(name.as_str()).unwrap(), look.to_string())).collect();
        let mut problems = Problems::default();
        let looks = Looks::read(files.iter().map(|(name, text)| (name, text.as_str())), &mut problems);
        let theme = Theme::read(&file.to_string(), &looks, &mut problems);
        (theme, problems.list().into_iter().map(|problem| if problem.file == FILE { problem.message } else { format!("{}: {}", problem.file, problem.message) }).collect())
    }

    #[test]
    fn in_the_standard_look_a_board_keeps_what_is_no_part_of_a_look() {
        let to = |file: Value| read(&file).0.in_standard_look().map(|theme| json!(theme));
        let before = json!({ "version": 1, "mode": "light", "style": "day", "fontSize": "medium", "density": "comfortable", "background": { "kind": "gradient", "preset": "mist" }, "tileOpacity": 1 });
        assert_eq!(to(before), Some(json!(Theme::default())));
        let adjusted = json!({
            "style": "day", "mode": "dark", "fontSize": "large", "density": "compact", "background": { "kind": "image", "dim": 0.2 }, "tileOpacity": 0.8,
            "variant": "lines", "palette": "sage", "accent": "#4f7cff", "radius": 4, "font": "serif",
        });
        let kept =
            json!({ "version": 1, "style": "tilee", "mode": "dark", "fontSize": "large", "density": "compact", "background": { "kind": "image", "dim": 0.2 }, "tileOpacity": 0.8 });
        assert_eq!(to(adjusted), Some(kept));
        assert_eq!(to(json!({ "style": "tilee", "accent": "#4f7cff" })), None);
    }

    #[test]
    fn a_tile_is_given_what_the_page_is_drawn_with() {
        for case in cases()["tokens"].as_array().unwrap() {
            let (theme, problems) = wearing(&case["file"], &case["looks"]);
            assert_eq!(problems, [""; 0], "{}", case["file"]);
            assert!(json::same(&json!(theme.for_page()), &case["theme"]), "{}: {}", case["file"], json!(theme.for_page()));
            let tokens = theme.tokens();
            assert!(json::same(&json!(tokens), &case["tokens"]), "{}: {}", case["file"], json!(tokens));
            assert_eq!(hash::sha256(tokens.tile_css_in(false)), case["css"], "{}", case["file"]);
            let in_the_dark = case.get("cssDark").unwrap_or(&case["css"]);
            assert_eq!(hash::sha256(tokens.tile_css_in(true)), *in_the_dark, "{}", case["file"]);
            for (tile, given) in case.get("tiles").and_then(Value::as_object).into_iter().flatten() {
                let [own, anothers] = [theme.tokens_of(tile), theme.for_another_account(tile).tokens()].map(|tokens| json!(tokens));
                assert!(json::same(&json!({ "own": own, "anothers": anothers }), given), "{tile} of {}: {own} {anothers}", case["file"]);
            }
        }
    }

    #[test]
    fn what_is_wrong_is_said_and_the_rest_is_used() {
        for case in cases()["wrong"].as_array().unwrap() {
            let (theme, problems) = wearing(&case["file"], &case["looks"]);
            assert!(json::same(&json!(theme.for_page()), &case["theme"]), "{}: {}", case["file"], json!(theme.for_page()));
            assert_eq!(json!(problems), case["problems"]);
        }
    }

    #[test]
    fn the_page_may_send_nothing_wrong() {
        let theme = json!({ "version": 1, "style": "lines", "variant": "sky", "accent": "#ABC", "background": { "kind": "image", "blur": 3 } });
        assert_eq!(Theme::from_page(&theme, &Looks::default()).unwrap(), read(&theme).0);
        let refused = |theme: Value| Theme::from_page(&theme, &Looks::default()).unwrap_err();
        assert_eq!(refused(json!({ "accent": "red", "radius": 99 })), "accent must be a hex colour such as \"#4f7cff\"");
        assert_eq!(refused(json!({ "css": "body {}" })), "css must be { \"page\", \"tiles\" }, each of them CSS, or one of the two");
        assert_eq!(refused(json!({ "css": { "page": " ".repeat(Css::MAX_BYTES), "tiles": "a" } })), "css has 16385 bytes; it may have at most 16384");
        assert_eq!(refused(json!({ "parts": { "gap": 99 } })), "parts gap: must be a whole number from 0 to 40");
        assert_eq!(refused(json!({ "styles": "body {}" })), "styles is not a known field");
        assert_eq!(refused(json!([])), "must be a JSON object");
        assert_eq!(refused(json!({ "background": { "kind": "image", "dim": 1 } })), "background.dim must be from 0 to 0.7");
    }

    #[test]
    fn a_file_that_is_no_json_shows_the_standard_look() {
        let mut problems = Problems::default();
        assert_eq!(Theme::read("{", &Looks::default(), &mut problems), Theme::default());
        assert!(problems.list()[0].message.starts_with("is not valid JSON: "));
        assert_eq!(Theme::read("\u{feff}{\"style\":\"neon\"}", &Looks::default(), &mut Problems::default()), Theme::of(Style::Neon));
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
        assert_eq!(theme.for_another_account("@sam/chores"), plain);
    }

    #[test]
    fn a_look_that_goes_is_taken_off() {
        let look: TileName = "cookbook".try_into().unwrap();
        let theme = r##"{"style": "day", "look": "cookbook", "mine": 1, "accent": "#123456"}"##;
        assert_eq!(take_off(theme, &look).unwrap(), "{\n  \"style\": \"day\",\n  \"mine\": 1,\n  \"accent\": \"#123456\"\n}\n");
        for other in [r#"{"style":"day","look":"harbour"}"#, r#"{"style":"day"}"#, "[]", "{"] {
            assert_eq!(take_off(other, &look), None, "{other}");
        }
    }

    #[test]
    fn a_look_of_ones_own_is_drawn_for_visitors_and_named_only_for_its_owner() {
        let cases = cases();
        let case = &cases["tokens"].as_array().unwrap().iter().find(|case| case["looks"].is_object()).unwrap();
        let (theme, _) = wearing(&case["file"], &case["looks"]);
        assert_eq!(json!(theme)["look"], "cookbook");
        assert!(json!(theme).get("wears").is_none(), "the file has the name alone");
        let (own, visitors) = (json!(theme.for_page()), json!(theme.for_visitors(|_| true)));
        assert_eq!((&own["look"], &own["wears"]), (&json!("cookbook"), &visitors["wears"]));
        assert!(visitors.get("look").is_none() && !visitors.to_string().to_lowercase().contains("cook"), "{visitors}");
        // A tile of another account could tell its owner whose look this is.
        assert_eq!(theme.for_another_account("@sam/chores"), Theme::of(Style::Day));
    }

    #[test]
    fn css_is_for_its_owner_alone() {
        let case = &cases()["tokens"].as_array().unwrap().iter().find(|case| case["looks"].is_object()).unwrap().clone();
        let mut looks = case["looks"].clone();
        looks["cookbook"]["css"] = json!({ "page": "body { color: teal }", "tiles": "p { color: teal }" });
        let of_the_look = json!({ "style": "day", "look": "cookbook" });
        let over_it = json!({ "style": "day", "look": "cookbook", "css": { "tiles": "p { color: olive }" } });
        let taken_out = json!({ "style": "day", "look": "cookbook", "css": {} });
        for (file, tiles) in [(of_the_look, "p { color: teal }"), (over_it, "p { color: olive }"), (taken_out, "")] {
            let (theme, problems) = wearing(&file, &looks);
            assert_eq!((theme.css_for_own_tiles(), problems), (tiles, vec![]), "{file}");
            assert_eq!(json!(theme.for_page())["wears"]["css"]["page"], "body { color: teal }");
            // Somebody else's page, a tile that they see, and the tile of another account on the person's own.
            let seen = json!([
                theme.for_visitors(|_| true),
                theme.tokens(),
                theme.tokens().tile_css(),
                theme.for_another_account("@sam/chores"),
                theme.for_another_account("@sam/chores").css_for_own_tiles()
            ]);
            assert!(!seen.to_string().contains("teal") && !seen.to_string().contains("olive"), "{seen}");
        }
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

    /// Whatever seven colours a person mixes, their own tiles and those of others, which see none of them, can be read.
    #[test]
    fn a_tile_reads_on_every_colour_of_a_mix() {
        let channels = [0x00, 0x40, 0x80, 0xa0, 0xc0, 0xff];
        let channel = |n: usize| channels[n % channels.len()];
        let colours: Vec<_> = (0..216).map(|n| format!("#{:02x}{:02x}{:02x}", channel(n / 36), channel(n / 6), channel(n))).collect();
        for mix in colours.chunks_exact(7) {
            for number in 1..=7 {
                let (theme, problems) = read(&json!({ "style": "tilee", "paints": { "mix": mix, "of": { "todo": number, "@sam/chores": number } } }));
                assert_eq!(problems, [""; 0]);
                theme.tokens().check_contrast(7.0);
                theme.tokens_of("todo").check_contrast(7.0);
                // The page paints this one: what it is written in has to read on that.
                theme.for_another_account("@sam/chores").tokens().check_on(&theme.tokens_of("todo"), 4.5);
            }
        }
    }

    #[test]
    fn a_visitor_learns_of_no_tile_that_they_do_not_see() {
        let (theme, _) = read(&json!({ "style": "tilee", "paints": { "of": { "todo": 3, "therapy": 7 } } }));
        assert_eq!(json!(theme.for_visitors(|name| name == "todo"))["paints"], json!({ "of": { "todo": 3 } }));
        assert!(json!(theme.for_visitors(|_| false)).get("paints").is_none());
        assert_eq!(json!(theme.for_link("therapy"))["paints"], json!({ "of": { "": 7 } }));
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
