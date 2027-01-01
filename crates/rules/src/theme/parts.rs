//! The parts of a look beyond its colours: how an edge, a title, a button, a window and the page itself are drawn.
//!
//! Every part is drawn from the same few things: what fills it, rings around it, corners and shadows. They are values, as
//! everything of a look is, and a text that is written on a part is always one that reads there: the text is moved until it
//! does, and a fill on which neither black nor white reads is moved first. So no part can be wrong in what it shows.
//! The page draws all of them (`shell/src/shared/parts.ts`); a tile is given those that are inside it, as CSS.

use std::fmt::Write;

use schemars::JsonSchema;
use serde::de::{DeserializeOwned, Error};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};

use super::colour::{BLACK, Colour, Toward, WHITE};
use super::looks::Both;
use super::values::CONTRAST;
use super::{OPACITY_MIN, Scheme};
use crate::json;

/// Of all parts of a look together, as JSON writes them.
const MAX_BYTES: usize = 4 * 1024;

#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
#[schemars(rename = "LookParts")]
pub struct Parts {
    #[serde(skip_serializing_if = "Option::is_none")]
    page: Option<Page>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tile: Option<Frame>,
    /// The bar over a tile.
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<Title>,
    /// The small buttons in that bar.
    #[serde(skip_serializing_if = "Option::is_none")]
    title_buttons: Option<Shape>,
    #[serde(skip_serializing_if = "Option::is_none")]
    button: Option<Shape>,
    /// The one button of a place that stands out. Left out, it is as the others are.
    #[serde(skip_serializing_if = "Option::is_none")]
    main: Option<Shape>,
    #[serde(skip_serializing_if = "Option::is_none")]
    field: Option<Shape>,
    /// What is ticked. Left out, it is as a field is.
    #[serde(skip_serializing_if = "Option::is_none")]
    tick: Option<Shape>,
    #[serde(skip_serializing_if = "Option::is_none")]
    meter: Option<Shape>,
    /// A window over the board, a menu, the chat. Left out, it is as a tile is.
    #[serde(skip_serializing_if = "Option::is_none")]
    window: Option<Frame>,
    /// The bar over the board.
    #[serde(skip_serializing_if = "Option::is_none")]
    top: Option<Shape>,
    #[serde(skip_serializing_if = "Option::is_none")]
    full: Option<Full>,
    /// Pixels between two tiles.
    #[serde(skip_serializing_if = "Option::is_none")]
    gap: Option<Whole<0, 40>>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(default, deny_unknown_fields)]
#[schemars(inline)]
struct Page {
    #[serde(skip_serializing_if = "Option::is_none")]
    fill: Option<Fill>,
}

/// A part that holds others, each with a colour of its own.
#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(default, deny_unknown_fields)]
#[schemars(rename = "LookFrame")]
struct Frame {
    #[serde(skip_serializing_if = "Option::is_none")]
    edge: Option<Edge>,
    #[serde(skip_serializing_if = "Option::is_none")]
    corners: Option<Corners>,
    #[serde(skip_serializing_if = "Option::is_none")]
    shadow: Option<Shadows>,
    /// Per cent: how solid a tile is over the page's own fill.
    #[serde(skip_serializing_if = "Option::is_none")]
    opacity: Option<Whole<60, 100>>,
}

/// A part with one text on it.
#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(default, deny_unknown_fields)]
#[schemars(rename = "LookShape")]
struct Shape {
    #[serde(skip_serializing_if = "Option::is_none")]
    fill: Option<Fill>,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<Paint>,
    #[serde(skip_serializing_if = "Option::is_none")]
    edge: Option<Edge>,
    #[serde(skip_serializing_if = "Option::is_none")]
    corners: Option<Corners>,
    #[serde(skip_serializing_if = "Option::is_none")]
    shadow: Option<Shadows>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(default, deny_unknown_fields)]
#[schemars(rename = "LookTitle")]
struct Title {
    #[serde(skip_serializing_if = "Option::is_none")]
    fill: Option<Fill>,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<Paint>,
    /// Between the bar and the tile's page.
    #[serde(skip_serializing_if = "Option::is_none")]
    line: Option<Line>,
    #[serde(skip_serializing_if = "Option::is_none")]
    align: Option<Align>,
    #[serde(skip_serializing_if = "Option::is_none")]
    weight: Option<Whole<300, 800>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    caps: Option<bool>,
    /// Pixels. Under a finger it is never lower than a finger needs.
    #[serde(skip_serializing_if = "Option::is_none")]
    height: Option<Whole<22, 56>>,
    /// On which side the tile's menu is.
    #[serde(skip_serializing_if = "Option::is_none")]
    menu: Option<Side>,
    /// What is drawn on the buttons.
    #[serde(skip_serializing_if = "Option::is_none")]
    signs: Option<Signs>,
}

/// A tile that fills the screen.
#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(default, deny_unknown_fields)]
#[schemars(inline)]
struct Full {
    #[serde(skip_serializing_if = "Option::is_none")]
    corners: Option<Whole<0, 32>>,
    /// Pixels of the page that show around it.
    #[serde(skip_serializing_if = "Option::is_none")]
    margin: Option<Whole<0, 32>>,
    /// It keeps the edge that a window has.
    #[serde(skip_serializing_if = "Option::is_none")]
    edge: Option<bool>,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
enum Align {
    Left,
    Center,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
enum Side {
    Left,
    Right,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
enum Signs {
    Lines,
    Triangles,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(inline)]
struct Line {
    width: Whole<1, 6>,
    colour: Paint,
}

/// A whole number.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(try_from = "Value")]
#[schemars(inline, with = "i32")]
struct Whole<const MIN: i32, const MAX: i32>(i32);

/// A colour that the look has anyway, a shade of one, or any other. Once for light and once for dark, if it is not the same.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[serde(untagged)]
#[schemars(rename = "LookPaint")]
enum Paint {
    Same(Shade),
    Each(Both<Shade>),
}

/// `#c0c0c0`, `accent`, or `bg-12`: twelve hundredths of the way to black; with a plus it is to white.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, JsonSchema)]
#[serde(into = "String")]
#[schemars(inline, with = "String")]
struct Shade {
    of: Of,
    by: i32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Of {
    Any(Colour),
    Named(&'static str),
}

#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[serde(untagged)]
#[schemars(rename = "LookFill")]
enum Fill {
    Paint(Paint),
    Gradient(Gradient),
    Pixels(Pixels),
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(inline)]
struct Gradient {
    /// Two or three.
    gradient: Vec<Paint>,
    /// Degrees; 180 is from the top down.
    #[serde(skip_serializing_if = "Option::is_none")]
    angle: Option<Whole<0, 360>>,
}

/// A small picture that is repeated, drawn dot by dot.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(inline)]
struct Pixels {
    /// Rows of digits: which of the colours a dot has. The first colour is also behind them all.
    pixels: Vec<String>,
    colours: Vec<Paint>,
    /// Pixels of one dot.
    #[serde(skip_serializing_if = "Option::is_none")]
    size: Option<Whole<1, 8>>,
}

/// From outside to inside.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(try_from = "Vec<Ring>")]
#[schemars(inline)]
struct Edge(Vec<Ring>);

/// A line in one colour; or a bevel, which is lit from the upper left.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "LookRing")]
struct Ring {
    width: Whole<1, 12>,
    #[serde(skip_serializing_if = "Option::is_none")]
    colour: Option<Paint>,
    #[serde(skip_serializing_if = "Option::is_none")]
    lit: Option<Paint>,
    #[serde(skip_serializing_if = "Option::is_none")]
    shade: Option<Paint>,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(try_from = "Vec<Shadow>")]
#[schemars(inline)]
struct Shadows(Vec<Shadow>);

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "LookShadow")]
struct Shadow {
    #[serde(default, skip_serializing_if = "Whole::is_zero")]
    x: Whole<-40, 40>,
    #[serde(default, skip_serializing_if = "Whole::is_zero")]
    y: Whole<-40, 40>,
    #[serde(default, skip_serializing_if = "Whole::is_zero")]
    blur: Whole<0, 60>,
    #[serde(default, skip_serializing_if = "Whole::is_zero")]
    spread: Whole<-20, 20>,
    colour: Paint,
    /// Per cent.
    #[serde(skip_serializing_if = "Option::is_none")]
    strength: Option<Whole<1, 100>>,
}

/// Pixels: of all four, or from the upper left on.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[serde(untagged)]
#[schemars(inline)]
enum Corners {
    All(Whole<0, 99>),
    Each([Whole<0, 99>; 4]),
}

/// The colours that a shade can be of, as the look shows them in one of light and dark.
pub(super) struct Inks {
    pub bg: Colour,
    pub surface: Colour,
    pub fg: Colour,
    pub muted: Colour,
    pub border: Colour,
    pub accent: Colour,
}

impl Inks {
    const NAMES: [&str; 6] = ["bg", "surface", "fg", "muted", "border", "accent"];

    fn named(&self, name: &str) -> Colour {
        match name {
            "bg" => self.bg,
            "surface" => self.surface,
            "muted" => self.muted,
            "border" => self.border,
            "accent" => self.accent,
            _ => self.fg,
        }
    }
}

/// A shape in one of light and dark.
struct Drawn {
    /// What its colours were chosen as, and how they are shown.
    fills: Vec<(Colour, Colour)>,
    text: Colour,
}

impl Parts {
    /// Every part that is one, or the first thing that is wrong, with the field that has it.
    pub fn read(value: &Value) -> Result<Self, String> {
        let parts: Self = serde_path_to_error::deserialize(value).map_err(|error| {
            let (path, inner) = (error.path().to_string(), error.inner().to_string());
            if path == "." { inner } else { format!("{path}: {inner}") }
        })?;
        let bytes = json::stringify(&serde_json::to_value(&parts).unwrap_or_default()).len();
        if bytes > MAX_BYTES { Err(format!("have {bytes} bytes; they may have at most {MAX_BYTES}")) } else { Ok(parts) }
    }

    /// These over others: what these say of a part takes the place of what the others say of the same.
    pub(super) fn over(&self, under: &Self) -> Self {
        let fields = |parts: &Self| serde_json::to_value(parts).ok().and_then(|value| if let Value::Object(fields) = value { Some(fields) } else { None }).unwrap_or_default();
        let mut all: Map<String, Value> = fields(under);
        for (name, part) in fields(self) {
            match (all.get_mut(&name), part) {
                (Some(Value::Object(under)), Value::Object(part)) => under.extend(part),
                (_, part) => drop(all.insert(name, part)),
            }
        }
        serde_json::from_value(Value::Object(all)).unwrap_or_else(|_| self.clone())
    }

    /// How solid the tiles are, from 0 to 1, where the page has a fill that can be seen through them.
    pub(super) fn tile_opacity(&self) -> f64 {
        let is_filled = self.page.as_ref().is_some_and(|page| page.fill.is_some());
        let opacity = self.tile.as_ref().and_then(|tile| tile.opacity).filter(|_| is_filled);
        opacity.map_or(1.0, |opacity| f64::from(opacity.0) / 100.0).max(OPACITY_MIN)
    }

    /// The CSS of the parts that are inside a tile. Empty where none is.
    pub(super) fn tile_css(&self, inks: &Inks, scheme: Scheme) -> String {
        let rules: String = self.in_tiles().into_iter().filter(|(part, _, _)| part.is_some()).map(|(_, _, rules)| rules).chain(self.title.is_some().then_some(TITLE)).collect();
        if rules.is_empty() { rules } else { format!("\n@layer board {{\n{}{rules}}}", self.tile_variables(inks, scheme)) }
    }

    /// What those rules are drawn with, for a tile that may be drawn in the dark as well.
    pub(super) fn tile_variables(&self, inks: &Inks, scheme: Scheme) -> String {
        let variables: String = self.in_tiles().into_iter().filter_map(|(part, name, _)| Some(part?.variables(name, inks, scheme))).collect();
        if variables.is_empty() { variables } else { format!("  :root {{{variables} }}\n") }
    }

    fn in_tiles(&self) -> [(Option<&Shape>, &'static str, &'static str); 5] {
        [
            (self.button.as_ref(), "button", BUTTON),
            (self.main.as_ref().or(self.button.as_ref()), "main", MAIN),
            (self.field.as_ref(), "field", FIELD),
            (self.tick.as_ref().or(self.field.as_ref()), "tick", TICK),
            (self.meter.as_ref(), "meter", METER),
        ]
    }

    /// The fills that are shown in another shade, because no text would read on them.
    pub(super) fn moved(&self, inks: &Inks, scheme: Scheme) -> Vec<(&'static str, Colour, Colour)> {
        let title = self.title.as_ref().map(|title| Shape { fill: title.fill.clone(), text: title.text.clone(), ..Shape::default() });
        let shapes = [
            ("title", title.as_ref()),
            ("titleButtons", self.title_buttons.as_ref()),
            ("button", self.button.as_ref()),
            ("main", self.main.as_ref()),
            ("field", self.field.as_ref()),
            ("tick", self.tick.as_ref()),
            ("meter", self.meter.as_ref()),
            ("top", self.top.as_ref()),
        ];
        let moved = |(name, shape): (&'static str, Option<&Shape>)| {
            let fills = shape.map(|shape| shape.drawn(inks.surface, inks, scheme).fills).unwrap_or_default();
            fills.into_iter().filter(|(from, to)| from != to).map(move |(from, to)| (name, from, to))
        };
        shapes.into_iter().flat_map(moved).collect()
    }
}

impl Shape {
    /// `ground`: what it is on where it has no fill.
    fn drawn(&self, ground: Colour, inks: &Inks, scheme: Scheme) -> Drawn {
        let chosen: Vec<_> = self.fill.iter().flat_map(Fill::paints).map(|paint| paint.colour(inks, scheme)).collect();
        let wanted = self.text.as_ref().map(|text| text.colour(inks, scheme));
        let first = chosen.first().copied().unwrap_or(ground);
        let is_light = wanted.map_or_else(|| WHITE.contrast(first) > BLACK.contrast(first), |text| text.is_lighter_than(first));
        let (end, text_toward, fill_toward) = if is_light { (WHITE, Toward::Light, Toward::Dark) } else { (BLACK, Toward::Dark, Toward::Light) };
        let fills: Vec<_> = chosen.into_iter().map(|colour| (colour, colour.readable_on(&[end], CONTRAST, fill_toward))).collect();
        let grounds: Vec<_> = if fills.is_empty() { vec![ground] } else { fills.iter().map(|(_, shown)| *shown).collect() };
        let reads = |colour: &Colour| grounds.iter().all(|ground| colour.contrast(*ground) >= CONTRAST);
        let text = wanted.unwrap_or_else(|| Some(inks.fg).filter(reads).unwrap_or(end));
        Drawn { fills, text: text.readable_on(&grounds, CONTRAST, text_toward) }
    }

    /// `--look-button-fill: …;` and so on, for what it says. The rest stays as the style has it.
    fn variables(&self, name: &str, inks: &Inks, scheme: Scheme) -> String {
        let Drawn { fills, text } = self.drawn(if name == "main" { inks.accent } else { inks.surface }, inks, scheme);
        let mut all = Vec::new();
        if let Some(fill) = &self.fill {
            all.push(("fill", fill.css(&fills.iter().map(|(_, shown)| *shown).collect::<Vec<_>>())));
        }
        if self.fill.is_some() || self.text.is_some() {
            all.push(("text", text.to_string()));
        }
        if let Some(edge) = &self.edge {
            all.extend([("border", "0".to_owned()), ("edge", format!("{}px", edge.width()))]);
        }
        if self.edge.is_some() || self.shadow.is_some() {
            let rings = |is_pressed| self.edge.iter().flat_map(move |edge| edge.css(inks, scheme, is_pressed));
            let outside = self.shadow.iter().flat_map(|shadows| &shadows.0).map(|shadow| shadow.css(inks, scheme));
            all.extend([("drawn", one_shadow(rings(false).chain(outside))), ("pressed", one_shadow(rings(true)))]);
        }
        all.extend(self.corners.as_ref().map(|corners| ("corners", corners.css())));
        all.into_iter().map(|(what, value)| format!(" --look-{name}-{what}: {value};")).collect()
    }
}

fn one_shadow(all: impl IntoIterator<Item = String>) -> String {
    let all: Vec<_> = all.into_iter().collect();
    if all.is_empty() { "none".into() } else { all.join(", ") }
}

impl Edge {
    fn width(&self) -> i32 {
        self.0.iter().map(|ring| ring.width.0).sum()
    }

    /// The ring further out is drawn above, so each has its whole reach from the edge. Pressed, a bevel turns round.
    fn css(&self, inks: &Inks, scheme: Scheme, is_pressed: bool) -> Vec<String> {
        let (mut to, mut all) = (0, Vec::new());
        for ring in &self.0 {
            to += ring.width.0;
            if let Some(colour) = &ring.colour {
                all.push(format!("inset 0 0 0 {to}px {}", colour.colour(inks, scheme)));
            } else if let (Some(lit), Some(shade)) = (&ring.lit, &ring.shade) {
                let (lit, shade) = if is_pressed { (shade, lit) } else { (lit, shade) };
                all.push(format!("inset {to}px {to}px 0 0 {}", lit.colour(inks, scheme)));
                all.push(format!("inset -{to}px -{to}px 0 0 {}", shade.colour(inks, scheme)));
            }
        }
        all
    }
}

impl Shadow {
    fn css(&self, inks: &Inks, scheme: Scheme) -> String {
        let colour = self.colour.colour(inks, scheme);
        let colour = self.strength.map_or_else(|| colour.to_string(), |strength| colour.with_alpha(f64::from(strength.0) / 100.0));
        format!("{}px {}px {}px {}px {colour}", self.x.0, self.y.0, self.blur.0, self.spread.0)
    }
}

impl Corners {
    fn css(&self) -> String {
        match self {
            Self::All(all) => format!("{}px", all.0),
            Self::Each(each) => each.map(|corner| format!("{}px", corner.0)).join(" "),
        }
    }
}

impl Fill {
    fn paints(&self) -> &[Paint] {
        match self {
            Self::Paint(paint) => std::slice::from_ref(paint),
            Self::Gradient(gradient) => &gradient.gradient,
            Self::Pixels(pixels) => &pixels.colours,
        }
    }

    /// With its colours as they are shown.
    fn css(&self, colours: &[Colour]) -> String {
        let first = colours.first().copied().unwrap_or(WHITE);
        match self {
            Self::Paint(_) => first.to_string(),
            Self::Gradient(gradient) => {
                let stops: Vec<_> = colours.iter().map(ToString::to_string).collect();
                format!("linear-gradient({}deg, {}) {first}", gradient.angle.map_or(180, |angle| angle.0), stops.join(", "))
            }
            Self::Pixels(pixels) => pixels.css(colours, first),
        }
    }
}

impl Pixels {
    const SIDE: usize = 16;
    const COLOURS: usize = 4;

    fn css(&self, colours: &[Colour], first: Colour) -> String {
        let mut dots = String::new();
        for (y, row) in self.pixels.iter().enumerate() {
            for (x, digit) in row.bytes().enumerate() {
                let colour = colours.get(usize::from(digit.wrapping_sub(b'0'))).filter(|_| digit != b'0');
                if let Some(colour) = colour {
                    let _ = write!(dots, "%3Crect x='{x}' y='{y}' width='1' height='1' fill='%23{:06x}'/%3E", colour.0);
                }
            }
        }
        let (width, height, size) = (self.pixels.first().map_or(1, String::len), self.pixels.len(), self.size.map_or(2, |size| size.0.unsigned_abs() as usize));
        let (wide, high) = (width * size, height * size);
        format!(
            "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='{wide}' height='{high}' viewBox='0 0 {width} {height}' shape-rendering='crispEdges'%3E{dots}%3C/svg%3E\") 0 0 / {wide}px {high}px {first}"
        )
    }
}

impl Paint {
    fn colour(&self, inks: &Inks, scheme: Scheme) -> Colour {
        let shade = match self {
            Self::Same(shade) => shade,
            Self::Each(both) => both.get(scheme),
        };
        let own = match shade.of {
            Of::Any(colour) => colour,
            Of::Named(name) => inks.named(name),
        };
        let end = if shade.by < 0 { BLACK } else { WHITE };
        end.over(f64::from(shade.by.abs()) / 100.0, own)
    }
}

impl<const MIN: i32, const MAX: i32> TryFrom<Value> for Whole<MIN, MAX> {
    type Error = String;

    fn try_from(value: Value) -> Result<Self, String> {
        let whole = json::whole(&value).and_then(|number| i32::try_from(number).ok()).filter(|number| (MIN..=MAX).contains(number));
        whole.map(Self).ok_or_else(|| format!("must be a whole number from {MIN} to {MAX}"))
    }
}

impl<const MIN: i32, const MAX: i32> Default for Whole<MIN, MAX> {
    fn default() -> Self {
        Self(MIN.max(0))
    }
}

impl<const MIN: i32, const MAX: i32> Whole<MIN, MAX> {
    #[allow(clippy::trivially_copy_pass_by_ref, reason = "serde asks with a reference")]
    fn is_zero(&self) -> bool {
        self.0 == 0
    }
}

impl TryFrom<Vec<Ring>> for Edge {
    type Error = String;

    fn try_from(rings: Vec<Ring>) -> Result<Self, String> {
        let edge = Self(rings);
        if edge.0.len() > 4 || edge.width() > 16 {
            return Err("may have at most 4 rings, which are at most 16 pixels together".into());
        }
        let is_one = |ring: &Ring| ring.colour.is_some() != (ring.lit.is_some() && ring.shade.is_some()) && ring.lit.is_some() == ring.shade.is_some();
        if edge.0.iter().all(is_one) { Ok(edge) } else { Err("a ring has a \"width\" and either a \"colour\", or \"lit\" and \"shade\"".into()) }
    }
}

impl TryFrom<Vec<Shadow>> for Shadows {
    type Error = String;

    fn try_from(shadows: Vec<Shadow>) -> Result<Self, String> {
        if shadows.len() > 3 { Err("may be at most 3 shadows".into()) } else { Ok(Self(shadows)) }
    }
}

impl Shade {
    fn read(text: &str) -> Option<Self> {
        if let Some(colour) = Colour::read(text) {
            return Some(Self { of: Of::Any(colour), by: 0 });
        }
        let at = text.find(['+', '-']).unwrap_or(text.len());
        let (name, by) = text.split_at(at);
        let name = Inks::NAMES.into_iter().find(|known| *known == name)?;
        let digits = by.get(1..).unwrap_or_default();
        let is_number = by.is_empty() || (1..=2).contains(&digits.len()) && digits.bytes().all(|byte| byte.is_ascii_digit());
        is_number.then(|| Self { of: Of::Named(name), by: by.parse().unwrap_or(0) })
    }
}

impl From<Shade> for String {
    fn from(Shade { of, by }: Shade) -> Self {
        match of {
            Of::Any(colour) => colour.to_string(),
            Of::Named(name) if by == 0 => name.to_owned(),
            Of::Named(name) => format!("{name}{by:+}"),
        }
    }
}

impl<'de> Deserialize<'de> for Paint {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = Value::deserialize(deserializer)?;
        let shade = |value: &Value| value.as_str().and_then(Shade::read);
        let each = || {
            let both = value.as_object().filter(|both| both.len() == 2)?;
            Some(Self::Each(Both { light: shade(both.get("light")?)?, dark: shade(both.get("dark")?)? }))
        };
        shade(&value).map(Self::Same).or_else(each).ok_or_else(|| {
            D::Error::custom(format!(
                "must be a colour such as \"#4f7cff\", one of the look's own ({}), a shade of one such as \"bg-12\" (darker) or \"accent+30\" (lighter), or {{ \"light\", \"dark\" }} with one of them each",
                Inks::NAMES.join(", ")
            ))
        })
    }
}

impl<'de> Deserialize<'de> for Fill {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = Value::deserialize(deserializer)?;
        if value.get("gradient").is_some() {
            let gradient: Gradient = inner(value)?;
            let is_one = (2..=3).contains(&gradient.gradient.len());
            return if is_one { Ok(Self::Gradient(gradient)) } else { Err(D::Error::custom("\"gradient\" must have 2 or 3 colours")) };
        }
        if value.get("pixels").is_some() {
            let pixels: Pixels = inner(value)?;
            let (rows, colours) = (&pixels.pixels, pixels.colours.len());
            let wide = rows.first().map_or(0, String::len);
            let is_row = |row: &String| row.len() == wide && row.bytes().all(|digit| (b'0'..b'0' + u8::try_from(colours).unwrap_or(0)).contains(&digit));
            if !(2..=Pixels::COLOURS).contains(&colours) {
                return Err(D::Error::custom("\"colours\" must be 2 to 4 colours"));
            }
            let is_one = [rows.len(), wide].iter().all(|side| (1..=Pixels::SIDE).contains(side)) && rows.iter().all(is_row);
            let what = "\"pixels\" must be 1 to 16 rows of 1 to 16 digits, all of one length, each digit one of the colours, which are counted from 0";
            return if is_one { Ok(Self::Pixels(pixels)) } else { Err(D::Error::custom(what)) };
        }
        inner(value).map(Self::Paint)
    }
}

impl<'de> Deserialize<'de> for Corners {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = Value::deserialize(deserializer)?;
        if value.is_array() {
            let each: Vec<Whole<0, 99>> = inner(value)?;
            return each.try_into().map(Self::Each).map_err(|_| D::Error::custom("must be one number, or four from the upper left on"));
        }
        inner(value).map(Self::All)
    }
}

fn inner<T: DeserializeOwned, E: Error>(value: Value) -> Result<T, E> {
    serde_path_to_error::deserialize(value).map_err(|error| {
        let (path, inner) = (error.path().to_string(), error.inner().to_string());
        E::custom(if path == "." { inner } else { format!("{path}: {inner}") })
    })
}

// What each of them draws in a tile, over the SDK's base and the style's own rules, in the same layer. The page sends a tile
// the same text (`shell/src/shared/parts.ts`).

const TITLE: &str = "  @media (min-height: 101px) { :root[data-view='cover'] { --t-top: 12px; } }
";
const BUTTON: &str = "  :root { --t-pill: var(--look-button-corners, 999px); --t-radius: min(7px, var(--look-button-corners, 7px)); }
  .t-button, .t-button:hover { border-width: var(--look-button-border, 1px); padding: calc(5px + var(--look-button-edge, 0px)) calc(12px + var(--look-button-edge, 0px)); background: var(--look-button-fill, var(--board-surface)); box-shadow: var(--look-button-drawn, none); color: var(--look-button-text, var(--board-fg)); }
  .t-button:active { box-shadow: var(--look-button-pressed, none); }
";
const MAIN: &str = "  .t-primary, .t-primary:hover { border-width: var(--look-main-border, 1px); padding: calc(5px + var(--look-main-edge, 0px)) calc(12px + var(--look-main-edge, 0px)); border-radius: var(--look-main-corners, var(--t-pill)); background: var(--look-main-fill, var(--board-accent)); box-shadow: var(--look-main-drawn, none); color: var(--look-main-text, var(--board-accent-fg)); }
  .t-primary:active { box-shadow: var(--look-main-pressed, none); }
";
const FIELD: &str = "  .t-field, .t-field:focus { border-width: var(--look-field-border, 1px); padding: calc(6px + var(--look-field-edge, 0px)) calc(8px + var(--look-field-edge, 0px)); border-radius: var(--look-field-corners, var(--t-radius)); background: var(--look-field-fill, var(--board-surface)); box-shadow: var(--look-field-drawn, none); color: var(--look-field-text, var(--board-fg)); }
  .t-field:focus { outline: 2px solid var(--board-fg); outline-offset: 1px; }
  .t-field::placeholder { color: var(--look-field-text, var(--board-muted)); }
";
const TICK: &str = "  .t-check:not(:disabled) { border-width: var(--look-tick-border, 1.5px); border-radius: var(--look-tick-corners, 5px); background: var(--look-tick-fill, none); box-shadow: var(--look-tick-drawn, none); color: var(--look-tick-text, var(--board-accent-fg)); }
  :is([aria-checked='true'], [aria-pressed='true']):not(:disabled) > .t-check, .t-check:is([aria-checked='true'], [aria-pressed='true']):not(:disabled) { background: var(--look-tick-fill, var(--board-accent)); }
";
const METER: &str = "  .t-meter { height: calc(6px + 2 * var(--look-meter-edge, 0px)); padding: var(--look-meter-edge, 0px); border-radius: var(--look-meter-corners, 99px); background: var(--look-meter-fill, color-mix(in srgb, var(--board-fg) 10%, var(--board-surface))); box-shadow: var(--look-meter-drawn, none); }
  .t-meter > * { border-radius: inherit; }
";

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const INKS: Inks = Inks { bg: Colour(0xc0c0c0), surface: WHITE, fg: BLACK, muted: Colour(0x3c3c3c), border: Colour(0x808080), accent: Colour(0x000080) };

    fn read(value: Value) -> Parts {
        Parts::read(&value).unwrap()
    }

    #[test]
    fn what_is_wrong_is_said_with_its_place() {
        let fault = |value: Value| Parts::read(&value).unwrap_err();
        for (parts, starts) in [
            (json!({ "door": {} }), "door: unknown field `door`, expected one of `page`, "),
            (json!({ "tile": { "fill": "bg" } }), "tile.fill: unknown field `fill`, expected one of `edge`, "),
            (json!({ "tile": { "edge": [{ "width": 20, "colour": "bg" }] } }), "tile.edge[0].width: must be a whole number from 1 to 12"),
            (json!({ "tile": { "edge": [{ "width": 2, "lit": "bg" }] } }), "tile.edge: a ring has a \"width\" and either"),
            (json!({ "tile": { "edge": [{ "width": 2, "colour": "fg", "lit": "bg", "shade": "fg" }] } }), "tile.edge: a ring has a \"width\" and either"),
            (json!({ "tile": { "edge": vec![json!({ "width": 5, "colour": "bg" }); 4] } }), "tile.edge: may have at most 4 rings"),
            (json!({ "button": { "text": "red" } }), "button.text: must be a colour such as \"#4f7cff\", one of the look's own (bg, surface, "),
            (json!({ "button": { "text": "bg-120" } }), "button.text: must be a colour"),
            (json!({ "button": { "fill": "url(//example.org)" } }), "button.fill: must be a colour"),
            (json!({ "page": { "fill": { "gradient": ["bg"] } } }), "page.fill: \"gradient\" must have 2 or 3 colours"),
            (json!({ "page": { "fill": { "gradient": ["bg", "fg"], "angle": 400 } } }), "page.fill: angle: must be a whole number from 0 to 360"),
            (json!({ "page": { "fill": { "pixels": ["01", "1"], "colours": ["bg", "fg"] } } }), "page.fill: \"pixels\" must be 1 to 16 rows"),
            (json!({ "page": { "fill": { "pixels": ["02"], "colours": ["bg", "fg"] } } }), "page.fill: \"pixels\" must be 1 to 16 rows"),
            (json!({ "button": { "corners": [1, 2] } }), "button.corners: must be one number, or four"),
            (json!({ "button": { "shadow": [{ "blur": 1.5, "colour": "fg" }] } }), "button.shadow[0].blur: must be a whole number from 0 to 60"),
        ] {
            let fault = fault(parts);
            assert!(fault.starts_with(starts), "{fault}");
        }
        let many = json!({ "page": { "fill": { "pixels": vec!["0101010101010101"; 16], "colours": [{ "light": "#123456", "dark": "#123456" }, "fg"], "size": 1 } } });
        let large: Map<_, _> = ["button", "main", "field", "tick", "meter", "top", "titleButtons"]
            .into_iter()
            .map(|part| {
                (
                    part.to_owned(),
                    json!({ "fill": many["page"]["fill"], "shadow": vec![json!({ "x": 10, "y": 10, "blur": 10, "spread": 10, "colour": "#123456", "strength": 10 }); 3] }),
                )
            })
            .collect();
        assert!(fault(large.into()).contains("they may have at most 4096"));
    }

    #[test]
    fn it_is_written_as_it_was_read() {
        let parts = json!({
            "page": { "fill": { "pixels": ["01", "10"], "colours": ["bg", "bg-8"], "size": 1 } },
            "title": { "fill": { "gradient": ["#000080", { "light": "accent+30", "dark": "#101010" }], "angle": 90 }, "align": "center", "caps": false },
            "titleButtons": { "corners": [0, 4, 0, 4] },
            "button": { "edge": [{ "width": 1, "colour": "fg" }, { "width": 2, "lit": "surface", "shade": "border" }], "shadow": [{ "y": 2, "colour": "fg", "strength": 35 }] },
            "gap": 12,
        });
        assert_eq!(json!(read(parts.clone())), parts);
    }

    #[test]
    fn what_is_said_of_a_part_takes_the_place_of_the_same_alone() {
        let under = read(json!({ "title": { "fill": "accent", "align": "center" }, "gap": 4, "button": { "text": "fg" } }));
        let over = read(json!({ "title": { "fill": "bg" }, "gap": 9, "tile": { "corners": 3 } }));
        assert_eq!(over.over(&under), read(json!({ "title": { "fill": "bg", "align": "center" }, "gap": 9, "button": { "text": "fg" }, "tile": { "corners": 3 } })));
    }

    /// Whatever the fills and the text are, in a look whose ink is dark and in one where it is light.
    #[test]
    fn a_text_reads_on_its_part() {
        let some = ["#ffffff", "#000000", "#808080", "#777777", "#ff0000", "#00ff00", "#0000ff", "#ffff00", "#c0c0c0", "#d2691e", "fg", "bg", "surface-40"];
        let dark = Inks { bg: Colour(0x1b1b1b), surface: BLACK, fg: WHITE, muted: Colour(0xc8c8c8), border: Colour(0x6a6a6a), accent: Colour(0xa9b8ff) };
        for (one, other) in some.iter().flat_map(|one| some.iter().map(move |other| (one, other))) {
            for text in some.iter().map(|text| json!({ "fill": { "gradient": [one, other] }, "text": text })).chain([json!({ "fill": { "gradient": [one, other] } })]) {
                let shape: Shape = serde_json::from_value(text.clone()).unwrap();
                for (inks, scheme) in [(&INKS, Scheme::Light), (&dark, Scheme::Dark)] {
                    let Drawn { fills, text: shown } = shape.drawn(inks.surface, inks, scheme);
                    for (_, ground) in fills {
                        assert!(shown.contrast(ground) >= CONTRAST, "{shown} on {ground}: {text}");
                    }
                }
            }
        }
    }

    #[test]
    fn a_shade_is_of_the_colour_that_shows() {
        let colour = |text: &str| Paint::Same(Shade::read(text).unwrap()).colour(&INKS, Scheme::Light).to_string();
        assert_eq!(["bg", "bg-50", "accent+50", "#ABC"].map(colour), ["#c0c0c0", "#606060", "#8080c0", "#aabbcc"]);
        for no in ["", "bg-", "bg+100", "bg-1x", "bgs", "Bg", "bg--4", "bg 4"] {
            assert!(Shade::read(no).is_none(), "{no}");
        }
    }

    #[test]
    fn a_tile_is_told_only_of_what_is_in_it() {
        let css = |parts: Value| read(parts).tile_css(&INKS, Scheme::Light);
        assert_eq!(css(json!({ "page": { "fill": "bg" }, "window": { "corners": 4 }, "top": { "fill": "fg" } })), "");
        let button = css(json!({ "button": { "fill": "#c0c0c0", "edge": [{ "width": 2, "lit": "surface", "shade": "border" }] } }));
        assert!(
            button.contains(
                "--look-button-drawn: inset 2px 2px 0 0 #ffffff, inset -2px -2px 0 0 #808080; --look-button-pressed: inset 2px 2px 0 0 #808080, inset -2px -2px 0 0 #ffffff;"
            ),
            "{button}"
        );
        assert!(button.contains("--look-main-fill: #c0c0c0;") && !button.contains("t-field"), "the button that stands out is as the others are: {button}");
    }
}
