//! The fonts that the board hands to its tiles in the looks that bring some, as a frame may load none itself. The page has
//! the same in `shell/src/shared/looks.ts`.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};

/// A family, its weights as CSS has them, and the file.
type Font = (&'static str, &'static str, &'static [u8]);

macro_rules! fonts {
    ($($family:literal $weight:literal $file:literal),+) => {
        &[$(($family, $weight, include_bytes!(concat!("../../../../shell/src/looks/fonts/", $file)))),+]
    };
}

const TILEE: &[Font] = fonts!["Rubik Tilee" "400 700" "rubik-tilee.woff2", "Rubik Tilee Ext" "400 700" "rubik-tilee-ext.woff2"];
const GLAZE: &[Font] = fonts!["Familjen Grotesk" "400 700" "familjen-grotesk.woff2", "Familjen Grotesk Ext" "400 700" "familjen-grotesk-ext.woff2"];
const LEAF: &[Font] = fonts![
    "Libre Franklin Tilee" "400 700" "libre-franklin-tilee.woff2",
    "Besley Tilee" "100 900" "besley-tilee.woff2",
    "Libre Franklin Tilee Ext" "400 700" "libre-franklin-tilee-ext.woff2",
    "Besley Tilee Ext" "100 900" "besley-tilee-ext.woff2"
];
const LINES: &[Font] = fonts!["Atkinson Tilee" "400 700" "atkinson-tilee.woff2", "Atkinson Tilee Ext" "400 700" "atkinson-tilee-ext.woff2"];
const TERMINAL: &[Font] = fonts![
    "Iosevka Tilee" "400" "iosevka-tilee-400.woff2",
    "Iosevka Tilee" "700" "iosevka-tilee-700.woff2",
    "Tilee Blocks" "100 900" "tilee-blocks.woff2"
];

fn of(style: &str) -> &'static [Font] {
    match style {
        "tilee" => TILEE,
        "glaze" => GLAZE,
        "leaf" => LEAF,
        "lines" => LINES,
        "terminal" => TERMINAL,
        _ => &[],
    }
}

/// What the board says of them to a tile, in a look that has any.
pub fn told(style: &str) -> Option<Value> {
    let font = |(family, weight, file): &Font| json!({ "family": family, "weight": weight, "data": STANDARD.encode(file) });
    let fonts: Vec<_> = of(style).iter().map(font).collect();
    (!fonts.is_empty()).then(|| json!({ "type": "board:fonts", "fonts": fonts }))
}

#[cfg(test)]
mod tests {
    use regex::Regex;

    use super::*;

    #[test]
    fn they_are_the_ones_of_the_page() {
        const PAGE: &str = include_str!("../../../../shell/src/shared/looks.ts");
        const FONTS: [(&str, &str); 5] = [
            ("tilee", include_str!("../../../../shell/src/shared/looks/tilee.ts")),
            ("glaze", include_str!("../../../../shell/src/shared/looks/glaze.ts")),
            ("leaf", include_str!("../../../../shell/src/shared/looks/leaf.ts")),
            ("lines", include_str!("../../../../shell/src/shared/looks/lines.ts")),
            ("terminal", include_str!("../../../../shell/src/shared/looks/terminal.ts")),
        ];
        let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../../shell/src/looks/fonts/");
        let font = Regex::new(r"family: '([^']+)', file: '([^']+)', weight: '([^']+)'").unwrap();
        for (style, page) in FONTS {
            let has: Vec<_> = of(style).iter().map(|(family, weight, file)| (*family, *weight, file.to_vec())).collect();
            let of_page = font.captures_iter(page).map(|found| found.extract().1);
            let of_page: Vec<_> = of_page.map(|[family, file, weight]| (family, weight, std::fs::read(format!("{folder}{file}")).unwrap())).collect();
            assert!(has == of_page && !has.is_empty(), "{style}");
        }
        assert_eq!(PAGE.matches("\n    fonts:").count(), FONTS.len(), "no other look has some");
    }
}
