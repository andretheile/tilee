//! What a tile is told about its cover. At rest a tile shows what matters most, its lead figure or line and a
//! few items; what somebody types into belongs in the opened tile (`t-detail`). These are warnings: nothing is
//! refused for them. The page is read as it is written, so a field that a script makes is not seen.

use tilee_rules::{say, text};

use crate::html::{Mark, Tag, is_space, marks};
use crate::problem::{Lines, Problem, Reason};

/// A page that has more fields outside than this needs no longer list of them.
const FIELDS_NAMED: usize = 5;

regex!(CHART_LIBRARY, r"(?i)chart\.js|chartjs|/d3@|/d3/|echarts|apexcharts|plotly|uplot|vega|highcharts|frappe-charts");

/// What would make the cover of a tile better: no field or form outside `t-detail`, and a size of at most 4 by 4,
/// or 6 by 4 for a chart. `size` is the one it has at first, in columns and rows.
pub(crate) fn cover_warnings(page: &str, size: Option<(u32, u32)>) -> Vec<Problem> {
    let cover = Cover::read(page);
    let fields = cover.fields.into_iter().map(|(line, element)| Problem::new("index.html", line, Reason::CoverField, say!("library.warning.cover_field", element = element)));
    let most = if cover.has_chart { 6 } else { 4 };
    let too_large = size.filter(|(w, h)| *w > most || *h > 4).map(|(w, h)| Problem::new("widget.json", None, Reason::CoverSize, say!("library.warning.cover_size", w = w, h = h)));
    fields.chain(too_large).collect()
}

struct Cover {
    /// The first fields and forms outside `t-detail`: the line and the element.
    fields: Vec<(usize, String)>,
    has_chart: bool,
}

impl Cover {
    fn read(page: &str) -> Self {
        let lines = Lines::of(page);
        let mut cover = Self { fields: Vec::new(), has_chart: false };
        // The element with `t-detail` that is open, and how many of its name are, one in the other.
        let mut detail: Option<(String, usize)> = None;
        for (at, mark) in marks(page) {
            match (mark, &mut detail) {
                (Mark::End(name), Some((open, count))) if *open == name => {
                    *count -= 1;
                    if *count == 0 {
                        detail = None;
                    }
                }
                (Mark::End(_), _) => {}
                (Mark::Start(tag), Some((open, count))) => {
                    cover.has_chart |= is_chart(&tag);
                    *count += usize::from(*open == tag.name);
                }
                (Mark::Start(tag), None) => {
                    cover.has_chart |= is_chart(&tag);
                    if tag.attribute("class").is_some_and(|class| class.split(is_space).any(|name| name == "t-detail")) {
                        detail = tag.has_end().then_some((tag.name, 1));
                    } else if cover.fields.len() < FIELDS_NAMED {
                        cover.fields.extend(field(&tag).map(|element| (lines.line(at), element)));
                    }
                }
            }
        }
        cover
    }
}

/// An element that somebody types into or chooses with, as the warning names it.
fn field(tag: &Tag) -> Option<String> {
    match tag.name.as_str() {
        "select" | "textarea" | "form" => Some(format!("<{}>", tag.name)),
        "input" => {
            let kind = tag.attribute("type").unwrap_or("text").to_lowercase();
            (!matches!(kind.as_str(), "checkbox" | "radio" | "hidden")).then(|| format!("<input type=\"{}\">", text::first_units(&kind, 20)))
        }
        _ => None,
    }
}

fn is_chart(tag: &Tag) -> bool {
    match tag.name.as_str() {
        "canvas" => true,
        "svg" => tag.attribute("role").is_some_and(|role| role.split(is_space).any(|role| role.eq_ignore_ascii_case("img"))),
        "script" => tag.attribute("src").is_some_and(|src| CHART_LIBRARY.is_match(src)),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fields(page: &str) -> Vec<(usize, String)> {
        Cover::read(page).fields
    }

    #[test]
    fn finds_fields_outside_the_opened_tile_and_leaves_checkboxes_alone() {
        let page = [
            r#"<p class="lead">3 open</p>"#,
            r#"<input type="checkbox" aria-label="Done"><input type=radio name=a><input type="hidden" name="x">"#,
            r#"<form class="add"><input placeholder="a > b"></form>"#,
            r#"<div class="t-muted t-detail"><form><input type="date"><select><option>a</option></select><textarea>a <input></div> in text</textarea></form></div>"#,
            r#"<section class="t-detail"><section><p>deep</p><input></section><SELECT></SELECT></SECTION>"#,
            r#"<input class="t-detail"><select id="s"></select>"#,
            "<textarea>",
        ];
        let expected = [(3, "<form>"), (3, r#"<input type="text">"#), (6, "<select>"), (7, "<textarea>")];
        assert_eq!(fields(&page.join("\n")), expected.map(|(line, element)| (line, element.to_owned())));
    }

    #[test]
    fn does_not_look_into_scripts_styles_and_comments_and_survives_stray_end_tags() {
        let page = [
            r#"<script>const s = "<input>"; document.body.innerHTML = "<form></form>";</script>"#,
            "<!-- <select>\n</select> --><style>input { color: red }</style>",
            r#"<div class="t-detail"><p>open <b>bold</div></p></span>"#,
            r#"<input type="EMAIL"> 1 < 2"#,
        ];
        assert_eq!(fields(&page.join("\n")), [(5, r#"<input type="email">"#.to_owned())]);
    }

    #[test]
    fn a_chart_may_be_wider() {
        let too_large = |page: &str, size| cover_warnings(page, Some(size)).iter().any(|problem| problem.reason == Reason::CoverSize);
        for page in
            [r#"<svg role="img" aria-label="Rain"></svg>"#, "<canvas></canvas>", r#"<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script>"#]
        {
            assert_eq!([(6, 4), (7, 4), (6, 5)].map(|size| too_large(page, size)), [false, true, true], "{page}");
        }
        for page in ["<p>7</p>", r#"<svg aria-hidden="true"></svg>"#, r#"<script src="x.js">"canvas"</script>"#] {
            assert_eq!([(3, 2), (4, 4), (5, 3), (4, 5)].map(|size| too_large(page, size)), [false, false, true, true], "{page}");
        }
    }

    #[test]
    fn names_the_first_five_fields_and_the_size() {
        let warnings = cover_warnings(&"<input>\n".repeat(40), Some((12, 7)));
        let lines: Vec<_> = warnings.iter().map(|warning| (warning.file.as_str(), warning.line)).collect();
        assert_eq!(lines, [("index.html", Some(1)), ("index.html", Some(2)), ("index.html", Some(3)), ("index.html", Some(4)), ("index.html", Some(5)), ("widget.json", None)]);
        assert!(warnings[5].message.starts_with("The default size 12x7 is larger than 4x4."));
        assert_eq!(cover_warnings("<p>7</p>", None), []);
    }

    #[test]
    fn takes_little_time_whatever_the_page_is() {
        for page in [
            "<a ".repeat(80_000),
            format!("<script src=\"{}", "\"".repeat(80_000)),
            format!("<div class=\"{}", "t-detail ".repeat(20_000)),
            format!("<div class=t-detail>{}", "<div>".repeat(100_000)),
            "<!--".repeat(50_000),
            "<title>".repeat(50_000),
            "</div>".repeat(100_000),
            format!("<p {}>", (0..50_000).map(|n| format!("a{n} ")).collect::<String>()),
        ] {
            let started = std::time::Instant::now();
            Cover::read(&page);
            assert!(started.elapsed().as_secs() < 2, "{} took {:?}", &page[..20], started.elapsed());
        }
    }
}
