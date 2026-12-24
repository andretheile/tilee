//! What a tile's page names at the two code hosts, and where the hub serves it instead. A tile names a script
//! by its full address at `cdn.jsdelivr.net` or `cdnjs.cloudflare.com`, as it always has. The hub serves such a
//! script from the tiles' origin at the same path, so that the absolute paths by which a module of jsDelivr
//! names its parts (`/npm/d3-array@3.2.4/+esm`) are found at the hub unchanged, and it puts its own address in
//! the place of the host's wherever the page names one.
//!
//! `/npm/…` and `/gh/…` of the tiles' origin are jsDelivr's paths and `/ajax/libs/…` is cdnjs's, each exactly as
//! the host has it. They do not overlap, and nothing else of the tiles' origin lies under them. A site's own
//! host name is answered with that site before anything of the tiles' origin, so there are no scripts at it.

mod page;

pub(crate) use page::with_own_address;

/// The paths of the tiles' origin that are a host's.
const PATHS: [&str; 3] = ["/npm/", "/gh/", "/ajax/libs/"];

/// Where a tile's scripts come from (the setting `TILE_LIBRARIES`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ScriptsFrom {
    /// From the hub, at the tiles' origin (`hub`).
    #[default]
    Hub,
    /// From the code hosts, which the browser then asks itself (`direct`).
    CodeHosts,
}

/// The sources that a document's policy names in `script-src` beside `'unsafe-inline'`: the only places that its
/// scripts may come from. A source with a path that ends in `/` allows that path and what lies under it, and
/// nothing under these paths ever answers with a redirect, after which a browser would compare the origin alone.
pub(crate) fn script_sources(tiles_origin: &str, from: ScriptsFrom) -> String {
    match from {
        ScriptsFrom::Hub => PATHS.map(|path| format!("{tiles_origin}{path}")).join(" "),
        ScriptsFrom::CodeHosts => "https://cdn.jsdelivr.net https://cdnjs.cloudflare.com".into(),
    }
}
