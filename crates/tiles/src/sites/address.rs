//! Where a site is found: at an address for who has it on their board, and at one for everybody.

use std::time::Duration;

use tilee_kit::secrets::Key;
use tilee_kit::settings::Origin;
use tilee_kit::{Clock, Kit};

use super::kept::Which;

/// The address on one's own board holds at least so long.
const HOLDS: Duration = Duration::from_hours(7 * 24);
/// In milliseconds.
const DAY: i64 = 24 * 60 * 60 * 1000;

pub struct Addresses {
    tiles: Origin,
    clock: Clock,
    key: Key,
}

impl Addresses {
    pub fn of(kit: &Kit) -> Self {
        Self { tiles: kit.settings.tiles.clone(), clock: kit.clock.clone(), key: kit.secret.key("site addresses v1") }
    }

    /// Where whoever has the site on their own board sees this version of it. It is the same all day, so that a browser
    /// can keep the files.
    pub fn own(&self, which: &Which, version: &str) -> String {
        let until = (self.clock.now() + HOLDS).0.saturating_add(DAY - 1) / DAY * (DAY / 1000);
        let signature = self.key.sign_text(&text(which, version, &until.to_string()));
        let Which { account, view, name } = which;
        format!("{}/site/{account}/{name}/{}/{version}.{until}.{signature}/", self.tiles, view.name())
    }

    /// The version that such an address is for, from its last part. None when it was not made here for this site, or holds
    /// no longer.
    pub fn version<'a>(&self, which: &Which, signed: &'a str) -> Option<&'a str> {
        let (what, signature) = signed.rsplit_once('.')?;
        let (version, until) = what.split_once('.')?;
        let holds = self.key.signed(&text(which, version, until), signature) && until.parse::<i64>().is_ok_and(|until| until.saturating_mul(1000) > self.clock.now().0);
        holds.then_some(version)
    }

    /// Where everybody sees a site, as long as everybody does.
    pub fn public(&self, handle: &str, name: &str) -> String {
        format!("{}/sites/{handle}/{name}/", self.tiles)
    }
}

fn text(Which { account, view, name }: &Which, version: &str, until: &str) -> String {
    format!("site\n{account}\n{name}\n{}\n{version}\n{until}", view.name())
}
