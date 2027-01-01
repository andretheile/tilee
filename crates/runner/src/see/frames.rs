//! How large a tile's frame is on a board, for each look: on a computer whose window is 1280 by 800 pixels, and on a phone's
//! of 360 by 720. The page's own CSS says it (`shell/src/tile/tile.css`, `shell/src/looks/`); `frames.json` has what a real
//! board gives, which e2e/tests/tile-frames.spec.ts measures.

use tilee_rules::manifest::{Opens, Size};
use tilee_workspace::fenced::{Shows, View};

/// Of a grid, in pixels. A tile of so many columns and rows has the frame `columns * width - sides` by `rows * height - above`.
struct Grid {
    /// A twelfth of the board's width with one gap more, and a row with the gap below it.
    column: f64,
    row: f64,
    /// What the gap and the tile's borders take of that, and above it its bar.
    sides: f64,
    above: f64,
    /// Every tile is as wide on a phone.
    phone: u32,
    row_on_a_phone: f64,
    above_on_a_phone: f64,
    opened: (u32, u32),
    opened_on_a_phone: (u32, u32),
}

const GLAZE: Grid = Grid {
    column: 1283.0 / 12.0,
    row: 1247.0 / 12.0 + 3.0,
    sides: 3.0,
    above: 47.0,
    phone: 360,
    row_on_a_phone: 91.0,
    above_on_a_phone: 51.0,
    opened: (760, 588),
    opened_on_a_phone: (360, 582),
};
const LEAF: Grid = Grid {
    column: 1232.0 / 12.0,
    row: 112.0,
    sides: 0.0,
    above: 76.0,
    phone: 352,
    row_on_a_phone: 112.0,
    above_on_a_phone: 82.0,
    opened: (756, 564),
    opened_on_a_phone: (360, 562),
};
const TERMINAL: Grid = Grid {
    column: 1253.04 / 12.0,
    row: 102.0,
    sides: 16.0,
    above: 42.0,
    phone: 334,
    row_on_a_phone: 102.0,
    above_on_a_phone: 60.0,
    opened: (748, 592),
    opened_on_a_phone: (360, 618),
};
/// A list with a line for each tile, beside which some stand open.
const LIST_ROW: f64 = 54.0;
const LIST_BAR: u32 = 48;
const LINE: u32 = 52;
/// By how much a tile that opens wide is wider, opened on a computer: 1180 pixels in place of 760. Beside a list it is not.
const WIDER: u32 = 420;
/// A tile's line on the cover of its folder.
const IN_A_FOLDER: (u32, u32) = (300, 32);

/// The rest of the looks: one grid, but for how thick a tile's edge is and how high its bar.
fn plain(style: &str, compact: bool) -> Grid {
    let (gap, page, phone) = if compact { (10.0, 1224.0, 336) } else { (16.0, 1200.0, 328) };
    let gap = if style == "tilee" { 6.0 } else { gap };
    let edge = match style {
        "tilee" => 0,
        "contrast" => 2,
        _ => 1,
    };
    let bar = match (style, compact) {
        ("tilee" | "day", false) => 40.0,
        ("atelier", _) | ("tilee" | "day", true) => 32.0,
        (_, false) => 36.0,
        (_, true) => 30.0,
    };
    let edges = 2.0 * f64::from(edge);
    Grid {
        column: (page + gap) / 12.0,
        row: 88.0 + gap,
        sides: gap + edges,
        above: gap + bar + edges,
        phone: phone - 2 * edge,
        row_on_a_phone: 88.0 + gap,
        above_on_a_phone: gap + 44.0 + edges,
        opened: (758, 594),
        opened_on_a_phone: (360, 590),
    }
}

/// The frames in which a person meets a tile of this size.
pub fn views(style: &str, compact: bool, Size { w, h }: Size, opens: Option<Opens>) -> Vec<View> {
    let view = |caption: &str, (width, height), is_open, by_finger, shows| View {
        caption: caption.to_owned(),
        width,
        height,
        is_open,
        by_finger,
        shows,
        is_pictured: true,
        says: Vec::new(),
    };
    if style == "lines" {
        let height = f64::from(h) * 104.0 - 16.0;
        let rows = (height * 1.2 / LIST_ROW).ceil();
        return vec![
            view("Phone, as a line", (192, LINE), false, true, Shows::Line),
            view("Phone, on the board", (352, whole(height) - LIST_BAR), false, true, Shows::Band),
            view("Phone, opened", (360, 566), true, true, Shows::Whole),
            view("Computer, as a line", (356, LINE), false, false, Shows::Line),
            view("Computer, on the board", (576, whole(rows * LIST_ROW) - LIST_BAR), false, false, Shows::Whole),
            view("Computer, opened", (576, 724), true, false, Shows::Whole),
        ];
    }
    let grid = match style {
        "glaze" => GLAZE,
        "leaf" if compact => Grid { column: 1256.0 / 12.0, sides: 12.0, phone: 340, ..LEAF },
        "leaf" => LEAF,
        "terminal" => TERMINAL,
        _ => plain(style, compact),
    };
    let height = |row: f64, above: f64| whole(f64::from(h) * row - above);
    let wider = if opens == Some(Opens::Wide) { WIDER } else { 0 };
    vec![
        view("Phone, on the board", (grid.phone, height(grid.row_on_a_phone, grid.above_on_a_phone)), false, true, Shows::Band),
        view("Phone, opened", grid.opened_on_a_phone, true, true, Shows::Whole),
        view("Computer, on the board", (whole(f64::from(w.min(12)) * grid.column - grid.sides), height(grid.row, grid.above)), false, false, Shows::Whole),
        view("Computer, opened", (grid.opened.0 + wider, grid.opened.1), true, false, Shows::Whole),
        // The picture has no room for it, and one line is soon measured.
        View { is_pictured: false, ..view("One line on a folder's cover", IN_A_FOLDER, false, true, Shows::Whole) },
    ]
}

/// A side in whole pixels, of at most as many as are drawn.
fn whole(side: f64) -> u32 {
    side.clamp(1.0, 2000.0) as u32
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use serde::Deserialize;

    use super::*;

    /// What the board has for a tile, in a look with a spacing: `calm` or `calm, compact`.
    #[derive(Deserialize)]
    struct Measured {
        w: u32,
        h: u32,
        opens: Option<Opens>,
        frames: BTreeMap<String, (f64, f64)>,
    }

    #[test]
    fn they_are_as_large_as_on_a_board() {
        let board: BTreeMap<String, Vec<Measured>> = serde_json::from_str(include_str!("frames.json")).unwrap();
        assert!(board.len() >= 12);
        for (look, tiles) in board {
            let (style, spacing) = look.split_once(", ").unwrap_or((&look, ""));
            for Measured { w, h, opens, frames } in tiles {
                let drawn: BTreeMap<String, _> =
                    views(style, spacing == "compact", Size { w, h }, opens).into_iter().map(|view| (view.caption, (view.width, view.height))).collect();
                for (caption, (width, height)) in frames {
                    let (own_width, own_height) = drawn[&caption];
                    let is_as_large = (f64::from(own_width) - width).abs() < 1.0 && (f64::from(own_height) - height).abs() < 1.0;
                    assert!(is_as_large, "{look}, {w} by {h}, {caption}: {width} by {height}, and {own_width} by {own_height} here");
                }
            }
        }
    }
}
