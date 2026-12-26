//! The looks of the galleries.
//!
//! A gallery has all of them in one list, so the hub judges them all whenever it gets that. It keeps each as the gallery
//! has it, and whoever shows one or has it taken reads it by the rules of then ([`StoredLook::read`]).

use std::slice;

use rusqlite::{Row, params};
use tilee_check::Problem;
use tilee_check::gallery::{LICENCE, Look, Looks, NotListed};
use tilee_kit::Answer;
use tilee_rules::names::TileName;

use super::Followed;
use super::kept::{Kept, Kind, Place, Refused, Source, ids};
use crate::ids::{GalleryId, Id};
use crate::tile;

/// A look that a gallery has.
#[derive(Clone)]
pub struct StoredLook {
    pub gallery: GalleryId,
    pub source: Source,
    pub name: TileName,
    pub version: u32,
    /// Its file.
    pub text: String,
    /// How often it was taken.
    pub taken: u32,
    /// An administrator hid it, or its gallery.
    pub hidden: bool,
}

/// What came of a gallery's list.
#[derive(Default)]
pub struct CameLooks {
    /// How many are new, or another version than before.
    pub listed: usize,
    /// Those that were not taken, with what is wrong with each.
    pub refused: Vec<(String, Vec<Problem>)>,
    /// How many have no name.
    pub unnamed: usize,
    /// Whether anybody may be shown others now.
    pub changed: bool,
}

impl StoredLook {
    pub fn id(&self) -> Id {
        Id::Look(self.gallery.clone(), self.name.clone())
    }

    /// What it is, if it is as it should be by the rules of now. This takes a while.
    pub fn read(&self) -> Option<Look> {
        Look::of_file(&format!("{}.json", self.name), self.text.as_bytes(), licence(&self.gallery)).ok()
    }
}

/// The licence that everything in a gallery has to have, if it has to have one.
pub fn licence(gallery: &GalleryId) -> Option<&'static str> {
    gallery.is_product().then_some(LICENCE)
}

impl Kept<'_> {
    /// Lists what a gallery has of looks, each in the place of what was listed of it, and forgets those that it has no
    /// more. One that is not as it should be is not taken, and an earlier version of it stays.
    pub fn take_looks(&self, place: &Place, Looks(looks): &Looks) -> Answer<CameLooks> {
        let mut came = CameLooks::default();
        let names: Vec<_> = looks.iter().filter_map(|look| look.as_ref().map_or_else(|not| not.name.clone(), |look| Some(look.name.clone()))).collect();
        came.unnamed = looks.len() - names.len();
        came.changed = self.keep_only(Kind::Look, place, &names)?;
        let (gallery, source) = (place.gallery.as_str(), place.source.as_str());
        for look in looks {
            let refused = match look {
                Err(NotListed { name: None, .. }) => continue,
                Err(NotListed { name: Some(name), problems }) => {
                    self.refuse(Kind::Look, place, &Refused { name, version: 0, digest: "", title: name, problems })?;
                    (name.clone(), problems.clone())
                }
                Ok(look) => {
                    let sql = "SELECT version, look FROM gallery_looks WHERE gallery = ? AND name = ? AND source = ?";
                    let listed: Vec<(u32, String)> = self.all(sql, [gallery, &look.name, source], |row| Ok((row.get(0)?, row.get(1)?)))?;
                    let Some(problem) = listed.first().and_then(|(version, _)| look.older_than(*version)) else {
                        self.allow(Kind::Look, place, &look.name)?;
                        let text = look.text();
                        if listed.first().is_none_or(|(_, listed)| *listed != text) {
                            let sql = "INSERT OR REPLACE INTO gallery_looks (gallery, name, source, version, look, judged_at) VALUES (?, ?, ?, ?, ?, ?)";
                            self.change(sql, params![gallery, look.name, source, look.version, text, self.now.to_string()])?;
                            came.listed += 1;
                            came.changed = true;
                        }
                        continue;
                    };
                    let refused = Refused { name: &look.name, version: look.version, digest: &look.digest(), title: &look.words.en.title, problems: slice::from_ref(&problem) };
                    self.refuse(Kind::Look, place, &refused)?;
                    (look.name.clone(), vec![problem])
                }
            };
            came.refused.push(refused);
        }
        Ok(came)
    }

    /// All that is listed, from both places, also what an administrator hid: in the order of the galleries and then by name,
    /// each in its highest version first. Or only what has this name in this gallery.
    pub fn looks(&self, followed: &[Followed], only: Option<(&GalleryId, &str)>) -> Answer<Vec<StoredLook>> {
        let sql = "SELECT l.gallery, l.source, l.name, l.version, l.look, COALESCE(mark.taken, 0), mark.hidden_at IS NOT NULL OR of_all.hidden_at IS NOT NULL
                   FROM json_each(?1) followed JOIN gallery_looks l ON l.gallery = followed.value AND (?2 IS NULL OR (l.gallery = ?2 AND l.name = ?3))
                   LEFT JOIN gallery_look_marks mark ON mark.gallery = l.gallery AND mark.name = l.name
                   LEFT JOIN gallery_marks of_all ON of_all.gallery = l.gallery AND of_all.name = ''
                   ORDER BY followed.key, l.name, l.version DESC, l.source";
        let (gallery, name) = only.map(|(gallery, name)| (gallery.as_str(), name)).unzip();
        let read = |row: &Row<'_>| {
            Ok(StoredLook { gallery: row.get(0)?, source: row.get(1)?, name: tile(row, 2)?, version: row.get(3)?, text: row.get(4)?, taken: row.get(5)?, hidden: row.get(6)? })
        };
        Ok(self.all(sql, params![ids(followed)?, gallery, name], read)?)
    }

    /// Those that everybody is shown: all that nobody hid, each in its highest version.
    pub fn shown_looks(&self, followed: &[Followed], only: Option<(&GalleryId, &str)>) -> Answer<Vec<StoredLook>> {
        let mut looks = self.looks(followed, only)?;
        looks.retain(|look| !look.hidden);
        looks.dedup_by(|next, before| next.gallery == before.gallery && next.name == before.name);
        Ok(looks)
    }

    /// Somebody took a look.
    pub fn look_was_taken(&self, gallery: &GalleryId, name: &str) -> Answer<()> {
        let sql = "INSERT INTO gallery_look_marks (gallery, name, taken) VALUES (?, ?, 1) ON CONFLICT (gallery, name) DO UPDATE SET taken = taken + 1";
        self.change(sql, [gallery.as_str(), name])?;
        Ok(())
    }
}
