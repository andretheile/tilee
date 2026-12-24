//! What tiles hold, in an account's archive. The board itself is in the archive's files of the workspace.

use std::collections::HashSet;

use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use tilee_kit::archive::{About, Archive, Archived, How, Says, With};
use tilee_kit::{Account, Answer, Everyone, Own, Refusal, Time};
use tilee_rules::json;
use tilee_rules::names::TileName;
use tilee_storage::tiles;

use crate::contents::Data;
use crate::origins;

/// What all tiles of an account hold. What they held before, and what waits for a yes, is in no archive.
#[must_use]
pub fn archive() -> Archive {
    Archive::new().with::<Contents>()
}

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Contents {
    widget_data: Vec<tiles::Archived>,
}

impl Contents {
    fn bytes(&self) -> i64 {
        self.widget_data.iter().map(tiles::Archived::bytes).sum()
    }
}

impl Archived for Contents {
    const FIELDS: &'static [&'static str] = &["widgetData"];

    fn take_own(&mut self, own: &Account<'_>, _: With) -> Answer<()> {
        self.widget_data = own.export_contents()?;
        Ok(())
    }

    fn is_right(&self) -> Result<(), String> {
        let mut seen = HashSet::new();
        for (number, tile) in self.widget_data.iter().enumerate() {
            let wrong = |field, why: &str| Err(format!("widgetData.{number}.{field}: {why}"));
            if TileName::try_from(tile.widget.as_str()).is_err() {
                return wrong("widget", "not a widget name");
            }
            if tile.json.len() > Data::MOST {
                return wrong("json", &format!("longer than {} bytes", Data::MOST));
            }
            if json::parse(&tile.json).is_err() {
                return wrong("json", "not JSON");
            }
            if !seen.insert(&tile.widget) {
                return Err(format!("the data of the widget \"{}\" twice", tile.widget));
            }
        }
        Ok(())
    }

    fn about(&self, _: With, _: Time) -> About {
        let counts = vec![("widgetData", self.widget_data.len().into()), ("dataBytes", self.bytes().into())];
        About { counts, is_content: !self.widget_data.is_empty(), ..About::default() }
    }

    fn says(&self, _: &Everyone<'_>, how: &How) -> Answer<Says> {
        let (bytes, limit) = (self.bytes(), how.data_limit);
        if u64::try_from(bytes).is_ok_and(|bytes| bytes <= limit) {
            return Ok(Says::default());
        }
        let message = format!("the archive's stored widget data ({bytes} bytes) exceeds this server's data limit ({limit} bytes, DATA_LIMIT_MB)");
        Err(Refusal::new(StatusCode::PAYLOAD_TOO_LARGE, "storage_full", message))
    }

    fn put_between(&self, everyone: &Everyone<'_>, how: &How) -> Answer<()> {
        // A restore finds what is known of the tiles' origins where it was. Otherwise another board comes in place of the
        // account's, and what is known of the old tiles is never shown for its.
        if how.is_restore { Ok(()) } else { origins::forget_all(everyone, &how.account) }
    }

    fn put_own(&self, own: &Own<'_>, how: &How) -> Answer<()> {
        how.tell("keptNewer", own.import_contents(&self.widget_data, how.keep_since)?);
        Ok(())
    }
}
