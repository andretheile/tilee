//! The words of a theme.json.

use crate::checked::words;

words! {
    #[schemars(rename = "ThemeMode")]
    Mode, "a way to choose light or dark" { Auto = "auto", Light = "light", Dark = "dark" }
}
words! {
    #[schemars(rename = "ThemeStyle")]
    Style, "a style" {
        Tilee = "tilee", Day = "day", Glaze = "glaze", Leaf = "leaf", Lines = "lines", Terminal = "terminal", Calm = "calm", Atelier = "atelier",
        Clean = "clean", Paper = "paper", Contrast = "contrast", Soft = "soft", Neon = "neon",
    }
}
words! {
    /// A look in other colours. Which style has which, its look says.
    #[schemars(rename = "ThemeVariant")]
    Variant, "a variant" {
        Calm = "calm", Atelier = "atelier", Clean = "clean", Paper = "paper", Soft = "soft", Neon = "neon", Mint = "mint",
        Butter = "butter", Sky = "sky", Stone = "stone", Green = "green", Amber = "amber", Blue = "blue",
    }
}
words! {
    /// Where the day stands on the board.
    #[schemars(rename = "ThemeToday")]
    Today, "a place for the day" { Headline = "headline", Card = "card" }
}
words! {
    /// Where the button of the chat is.
    #[schemars(rename = "ThemeChat")]
    Chat, "a place for the chat" { Bar = "bar", Float = "float" }
}
words! {
    /// What the free places show in a look with a pattern.
    #[schemars(rename = "ThemePattern")]
    Pattern, "a pattern" { Arches = "arches", Leaves = "leaves", Diamonds = "diamonds", Checks = "checks", None = "none" }
}
words! {
    /// Colours in the place of the style's: some of a fixed list, never free ones.
    #[schemars(rename = "ThemePalette")]
    Plate, "a colour plate" { Travertine = "travertine", Alabaster = "alabaster", Linen = "linen", Sage = "sage", Slate = "slate", Clay = "clay" }
}
words! {
    #[schemars(rename = "ThemeFont")]
    Font, "a font" { Atelier = "atelier", System = "system", Serif = "serif", Mono = "mono", Rounded = "rounded", Plain = "plain" }
}
words! {
    #[schemars(rename = "ThemeFontSize")]
    FontSize, "a size of text" { Small = "small", Medium = "medium", Large = "large", Xlarge = "xlarge" }
}
words! {
    #[schemars(rename = "ThemeDensity")]
    Density, "a spacing" { Comfortable = "comfortable", Compact = "compact" }
}
words! {
    #[schemars(rename = "GradientPreset")]
    Gradient, "a gradient" {
        Travertine = "travertine", Terracotta = "terracotta", Moss = "moss", Mist = "mist", Ember = "ember", Meadow = "meadow",
        Dusk = "dusk", Aurora = "aurora",
    }
}
