//! CSS of the person's own, in a look or over one. It can draw anything, and hide anything too, a warning or a button. So it is
//! for the board of whoever has it there: no visitor, no other account and no gallery is given any of it. The page leaves it
//! out while it asks the person for something (`shell/src/look/OwnCss.tsx`).

use schemars::JsonSchema;
use serde::Serialize;
use serde_json::Value;

use crate::fields;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, JsonSchema)]
#[schemars(rename = "LookCss")]
pub struct Css {
    /// For the board's page.
    #[serde(skip_serializing_if = "Option::is_none")]
    page: Option<String>,
    /// For the inside of the person's own tiles.
    #[serde(skip_serializing_if = "Option::is_none")]
    tiles: Option<String>,
}

impl Css {
    /// Of both together.
    pub const MAX_BYTES: usize = 16 * 1024;

    pub(super) fn read(value: &Value) -> Result<Self, String> {
        let what = "must be { \"page\", \"tiles\" }, each of them CSS, or one of the two";
        let parts = value.as_object().filter(|parts| parts.keys().all(|part| ["page", "tiles"].contains(&part.as_str()))).ok_or(what)?;
        let text = |part| parts.get(part).map(|css| fields::text(Some(css), "CSS").map(str::to_owned).map_err(|_| what.to_owned())).transpose();
        let css = Self { page: text("page")?, tiles: text("tiles")? };
        let bytes = [&css.page, &css.tiles].into_iter().flatten().map(String::len).sum::<usize>();
        if bytes > Self::MAX_BYTES { Err(format!("has {bytes} bytes; it may have at most {}", Self::MAX_BYTES)) } else { Ok(css) }
    }

    pub(super) fn tiles(&self) -> &str {
        self.tiles.as_deref().unwrap_or_default()
    }
}
