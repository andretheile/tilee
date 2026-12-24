//! The rules that a person watches, in their account's archive.

use serde::{Deserialize, Serialize};
use tilee_kit::archive::{About, Archived, How, Item, Says, With};
use tilee_kit::{Account, Answer, Everyone, Own, Time};
use tilee_rules::fits::Rule;
use tilee_rules::text::code_points;

use super::MOST;
use super::kept::{Kept, Reads};

/// The most characters of a tile's title and its owner's name.
const NAME: usize = 400;
const VERSIONS: std::ops::RangeInclusive<u32> = 1..=1_000_000;

#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Rules {
    rules: Vec<Watched>,
    /// Some that were only proposed. They stay out.
    #[serde(skip)]
    has_proposals: bool,
}

/// A rule, without what the checks found.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Watched {
    rule: Rule,
    tiles: Vec<Reads>,
    enabled: bool,
    created_at: Time,
}

impl Watched {
    fn is_right(&self) -> Result<(), &'static str> {
        let is_name = |name: &str| code_points(name) <= NAME && !name.contains(|c: char| c.is_ascii_control());
        if !self.tiles.iter().map(|reads| &*reads.tile).eq(self.rule.tiles()) {
            return Err("names other tiles than its rule reads");
        }
        if !self.tiles.iter().all(|reads| is_name(&reads.title) && reads.owner.as_deref().is_none_or(is_name)) {
            return Err("a title or a name is none");
        }
        if self.tiles.iter().all(|reads| VERSIONS.contains(&reads.version)) { Ok(()) } else { Err("a version is none") }
    }

    /// Whether it reads a tile that somebody else shares.
    fn reads_others(&self) -> bool {
        self.tiles.iter().any(|reads| !reads.tile.is_own())
    }
}

impl Archived for Rules {
    const FIELDS: &'static [&'static str] = &["rules"];

    fn take_own(&mut self, own: &Account<'_>, _: With) -> Answer<()> {
        let (watched, proposed): (Vec<_>, Vec<_>) = own.all::<Kept>()?.into_iter().partition(|rule| rule.watched);
        self.rules = watched.into_iter().map(|Kept { rule, tiles, on, created_at, .. }| Watched { rule, tiles, enabled: on, created_at }).collect();
        self.has_proposals = !proposed.is_empty();
        Ok(())
    }

    fn is_right(&self) -> Result<(), String> {
        if self.rules.len() > MOST {
            return Err(format!("rules: more than {MOST}"));
        }
        self.rules.iter().enumerate().try_for_each(|(number, rule)| rule.is_right().map_err(|why| format!("rules.{number}: {why}")))
    }

    fn about(&self, _: With, _: Time) -> About {
        About { is_content: self.has_proposals || !self.rules.is_empty(), ..About::default() }
    }

    fn says(&self, _: &Everyone<'_>, how: &How) -> Answer<Says> {
        let others = self.rules.iter().filter(|rule| !how.is_restore && rule.reads_others());
        let left_out = others.map(|rule| Item { tile: None, text: format!("the rule \"{}\" is left out: it reads a tile somebody shared", rule.rule.say()) });
        Ok(Says { left_out: left_out.collect(), ..Says::default() })
    }

    fn put_own(&self, own: &Own<'_>, how: &How) -> Answer<()> {
        for rule in own.all::<Kept>()? {
            own.delete::<Kept>(&rule.id)?;
        }
        for Watched { rule, tiles, enabled, created_at } in self.rules.iter().filter(|rule| how.is_restore || !rule.reads_others()) {
            own.put(&Kept::archived(rule.clone(), tiles.clone(), *enabled, *created_at))?;
        }
        Ok(())
    }
}
