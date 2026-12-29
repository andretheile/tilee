//! What an account's archive has of the conversations: all of them.

use serde::{Deserialize, Serialize};
use tilee_kit::archive::{About, Archive, Archived, How, With};
use tilee_kit::{Account, Answer, Own, Time};

use crate::is_name;
use crate::store::{self, Line, Listed, TALKS};

#[must_use]
pub fn archive() -> Archive {
    Archive::new().with::<Field>()
}

/// Nothing where the archive is of a hub that had no such conversations.
#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Field {
    talks: Option<Vec<Talk>>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Talk {
    id: String,
    title: String,
    lines: Vec<Line>,
}

impl Archived for Field {
    const FIELDS: &'static [&'static str] = &["talks"];
    const IS_NEWER: bool = true;

    fn take_own(&mut self, own: &Account<'_>, _: With) -> Answer<()> {
        let talks = store::talks(own)?.into_iter().map(|Listed { id, title, .. }| Ok(Talk { lines: store::lines(own, &id)?, id, title }));
        self.talks = Some(talks.collect::<Answer<_>>()?);
        Ok(())
    }

    fn is_right(&self) -> Result<(), String> {
        let talks = self.talks.iter().flatten();
        if i64::try_from(talks.clone().count()).is_ok_and(|count| count > TALKS) {
            return Err(format!("talks: more than {TALKS}"));
        }
        match talks.clone().find(|talk| !is_name(&talk.id) || !talk.lines.iter().all(|line| is_name(&line.id))) {
            Some(talk) => Err(format!("talks: \"{}\" has a name that no conversation has", talk.title)),
            None => Ok(()),
        }
    }

    fn about(&self, _: With, _: Time) -> About {
        let count = self.talks.as_ref().map_or(0, Vec::len);
        About { counts: vec![("talks", count.into())], is_content: count > 0, ..About::default() }
    }

    /// Those that went on since the time from which on what the account wrote stays are not replaced.
    fn put_own(&self, own: &Own<'_>, how: &How) -> Answer<()> {
        let Some(talks) = &self.talks else { return Ok(()) };
        for Listed { id, at, .. } in store::talks(own)? {
            if how.keep_since.is_none_or(|since| at < since) {
                store::delete(own, &id)?;
            }
        }
        for Talk { id, title, lines } in talks {
            if store::title(own, id)?.is_some() {
                continue;
            }
            store::make(own, id, title, lines.last().map_or(how.now, |line| line.at))?;
            for line in lines {
                store::add(own, id, line)?;
            }
        }
        Ok(())
    }
}
