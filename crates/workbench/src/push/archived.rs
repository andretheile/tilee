//! The push addresses in their person's account's archive.

use std::collections::HashSet;

use rusqlite::params;
use serde::{Deserialize, Serialize};
use tilee_kit::archive::{self, About, How, Item, Says, Secret, With};
use tilee_kit::secrets::hash;
use tilee_kit::{Answer, Everyone, Refusal, Time};
use tilee_rules::names::TileName;
use tilee_storage::Text;

use super::addresses;

/// The most in one archive: one of each tile that an account may have, and far more.
const MOST: usize = 10_000;

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Archived {
    push_addresses: Vec<Address>,
}

/// The address of a tile. When something was sent there last is in no archive.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Address {
    widget: TileName,
    token: Secret,
    created_at: Time,
}

impl Archived {
    fn say(&self, what: impl Fn(&Address) -> Option<String>) -> Vec<Item> {
        let said = |address: &Address| Some(Item { tile: Some(address.widget.to_string()), text: format!("the push address of \"{}\" {}", address.widget, what(address)?) });
        self.push_addresses.iter().filter_map(said).collect()
    }
}

impl archive::Archived for Archived {
    const FIELDS: &'static [&'static str] = &["pushAddresses"];

    fn take_between(&mut self, everyone: &Everyone<'_>, account: &str, with: With) -> Answer<()> {
        let archived = |(tile, address): (String, super::Address)| {
            let widget = tile.try_into().map_err(Refusal::broken)?;
            Ok(Address { widget, token: Secret::of(address.url, with), created_at: address.created_at })
        };
        self.push_addresses = addresses(everyone, account)?.into_iter().map(archived).collect::<Answer<_>>()?;
        Ok(())
    }

    fn is_right(&self) -> Result<(), String> {
        if self.push_addresses.len() > MOST {
            return Err(format!("pushAddresses: more than {MOST}"));
        }
        let mut tiles = HashSet::new();
        let twice = self.push_addresses.iter().find(|address| !tiles.insert(&*address.widget));
        twice.map_or(Ok(()), |address| Err(format!("the push address of \"{}\" twice", address.widget)))
    }

    fn secrets(&self) -> Vec<&Secret> {
        self.push_addresses.iter().map(|address| &address.token).collect()
    }

    fn about(&self, _: With, _: Time) -> About {
        About { counts: vec![("pushAddresses", self.push_addresses.len().into())], is_content: !self.push_addresses.is_empty(), ..About::default() }
    }

    fn says(&self, everyone: &Everyone<'_>, how: &How) -> Answer<Says> {
        if !how.is_restore {
            return Ok(Says { left_out: self.say(|_| Some("is left out".into())), ..Says::default() });
        }
        let anew = "is made anew (the archive was not encrypted, so no token is taken from it): whatever sends to the old one must get the new one";
        let left_out = self.say(|address| address.token.believed(how.with).is_none().then(|| anew.into()));
        let now = addresses(everyone, &how.account)?;
        let brought_back = self.say(|address| {
            let secret = address.token.believed(how.with)?;
            match now.get(&*address.widget) {
                Some(now) if now.url == secret => None,
                Some(_) => Some("that the archive holds works again, in place of the one it has now".into()),
                None => Some("that the archive holds works again".into()),
            }
        });
        Ok(Says { left_out, brought_back })
    }

    fn put_between(&self, everyone: &Everyone<'_>, how: &How) -> Answer<()> {
        everyone.db().prepare_cached("DELETE FROM push_addresses WHERE owner_id = ?")?.execute([&*how.account])?;
        if !how.is_restore {
            return Ok(());
        }
        // Also one of an account that is not served now.
        let leads = |secret: &str| Ok(everyone.db().prepare_cached("SELECT 1 FROM push_addresses WHERE hash = ?")?.exists([hash(secret)])?);
        for Address { widget, token, created_at } in &self.push_addresses {
            let secret = token.from_now_on(how, leads)?;
            let mut put = everyone.db().prepare_cached("INSERT INTO push_addresses (owner_id, widget, token, hash, created_at) VALUES (?, ?, ?, ?, ?)")?;
            put.execute(params![&*how.account, &**widget, secret, hash(&secret), Text(*created_at)])?;
        }
        Ok(())
    }
}
