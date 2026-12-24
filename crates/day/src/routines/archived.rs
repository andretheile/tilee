//! The routines in their person's account's archive.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_kit::archive::{About, Archived, How, Item, Says, With};
use tilee_kit::{Account, Answer, Everyone, Own, Refusal, Time};

use super::MOST;
use super::routine::Routine;
use super::wanted::Place;

/// They stay as they are written in the file until something is asked of them, so that whatever is wrong with one can be
/// said of that one.
#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Routines {
    routines: Vec<Value>,
}

impl Routines {
    /// Each with the id that `new_id` gives it for the one it has.
    fn read(&self, new_id: impl Fn(&str) -> String) -> Result<Vec<Routine>, String> {
        let read = |(number, written): (usize, &Value)| {
            let text = |name: &str| written[name].as_str().unwrap_or("?");
            let place = Place { at: format!("routines.{number}"), value: written };
            Routine::of_archive(&place, new_id(text("id"))).map_err(|why| format!("{why} (the routine \"{}\": change it on the page first)", text("title")))
        };
        self.routines.iter().enumerate().map(read).collect()
    }
}

fn was_right(_: String) -> Refusal {
    Refusal::impossible("the routines of an archive were right when it was read")
}

impl Archived for Routines {
    const FIELDS: &'static [&'static str] = &["routines"];

    fn take_own(&mut self, own: &Account<'_>, _: With) -> Answer<()> {
        self.routines = own.all::<Routine>()?.iter().map(Routine::archived).collect();
        Ok(())
    }

    fn is_right(&self) -> Result<(), String> {
        if self.routines.len() > MOST {
            return Err(format!("routines: more than {MOST}"));
        }
        let (mut ids, mut tiles) = (HashSet::new(), HashSet::new());
        self.read(str::to_owned)?.into_iter().try_for_each(|Routine { id, does, .. }| match does.widget {
            _ if ids.contains(&id) => Err(format!("the routine \"{id}\" twice")),
            Some(tile) if tiles.contains(&tile) => Err(format!("a routine of the widget \"{tile}\" twice")),
            tile => {
                ids.insert(id);
                tiles.extend(tile);
                Ok(())
            }
        })
    }

    fn about(&self, _: With, _: Time) -> About {
        About { counts: vec![("routines", self.routines.len().into())], is_content: !self.routines.is_empty(), ..About::default() }
    }

    fn says(&self, _: &Everyone<'_>, how: &How) -> Answer<Says> {
        if how.is_restore {
            return Ok(Says::default());
        }
        let let_before = self.read(str::to_owned).map_err(was_right)?.into_iter().filter(Routine::is_let);
        let left_out = let_before
            .map(|Routine { does, .. }| Item { text: format!("the routine \"{}\" comes back as a proposal: allow it again", does.title), tile: does.widget.map(Into::into) });
        Ok(Says { left_out: left_out.collect(), ..Says::default() })
    }

    fn put_own(&self, own: &Own<'_>, how: &How) -> Answer<()> {
        for routine in own.all::<Routine>()? {
            own.delete::<Routine>(&routine.id)?;
        }
        let mut one_tidies = false;
        for mut routine in self.read(|id| how.new_id(id)).map_err(was_right)? {
            routine.tidies &= !one_tidies;
            one_tidies |= routine.tidies;
            own.put(&if how.is_restore { routine } else { routine.asks_anew() })?;
        }
        Ok(())
    }
}
