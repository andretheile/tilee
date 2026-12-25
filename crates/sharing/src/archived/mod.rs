//! Who sees what, in an account's archive: its lists, whom its tiles are shared with, the log of that, its page, and the
//! hosts whose pages its tiles may show.
//!
//! What is in an archive, what the account has now and what is put into it are all the same thing, [`Shared`]. So an import
//! works out what goes in ([`Shared::let_in`]), and says what is another than now. [`kept`] alone knows the tables.
//!
//! The account comes back as it was only where it was. Anywhere else a handle may be another person's, so nothing goes in
//! that names somebody or lets anybody in.

mod kept;
mod says;

use std::collections::{HashMap, HashSet};
use std::{fmt, mem};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tilee_kit::archive::{About, Archive, Archived, How, Says, With};
use tilee_kit::{Answer, Everyone, Own, Time, secrets};
use tilee_rules::addresses::{AccountNumber, Handle};
use tilee_rules::manifest::Embed;
use tilee_rules::names::TileName;
use tilee_rules::text::{first_units, units};
use tilee_storage::sharing::{Access, LISTS, MEMBERS, PERSONS};

use crate::own::ListName;
use crate::pages::{self, HOSTS};

/// The most shares of one way.
const SHARES: usize = 10_000;
/// The most lines of the log.
const LINES: usize = 200;
/// The longest of those lines, and of what the page makes one of.
const LINE: usize = 2000;
const SAID: usize = 8192;
/// How much of a line tells what became of an archive.
const TOLD: usize = 500;

/// What an account's archive has of this area.
#[must_use]
pub fn archive() -> Archive {
    Archive::new().with::<Shared>()
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Shared {
    shares: Shares,
    page: Option<Page>,
    embed_hosts: Vec<Host>,
    /// What the account has besides, which is in no archive.
    #[serde(skip)]
    besides: Besides,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Shares {
    lists: Vec<List>,
    audience_lists: Vec<WithList>,
    person_shares: Vec<WithPerson>,
    instance_shares: Vec<WithEveryone>,
    page_shares: Vec<OnPage>,
    public_links: Vec<Link>,
    share_log: Vec<Line>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct List {
    id: String,
    name: ListName,
    created_at: Time,
    members: Vec<Member>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Member {
    id: AccountNumber,
    handle: Handle,
    added_at: Time,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WithList {
    widget: TileName,
    list_id: String,
    access: Access,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WithPerson {
    widget: TileName,
    id: AccountNumber,
    handle: Handle,
    access: Access,
    shared_at: Time,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct WithEveryone {
    widget: TileName,
    access: Access,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct OnPage {
    widget: TileName,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Link {
    widget: TileName,
    /// It is only in an archive that is encrypted.
    token: Option<String>,
    created_at: Time,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Line {
    at: Time,
    /// Empty where the line is about no tile.
    widget: String,
    change: String,
    /// What the page makes a sentence of, as JSON.
    said: Option<String>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Page {
    enabled: bool,
    about: pages::About,
    indexing: bool,
    background: bool,
    listed: bool,
    updated_at: Time,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Host {
    host: String,
    added_at: Time,
}

#[derive(Clone, Copy, Default)]
struct Besides {
    /// How many tiles know their people.
    tiles_with_people: u64,
    /// Somebody is shown notes.
    shows_notes: bool,
}

impl Link {
    /// Its secret, as far as it can be believed.
    fn token(&self, with: With) -> Option<&str> {
        self.token.as_deref().filter(|_| with.tokens)
    }
}

impl Line {
    fn is_right(&self) -> bool {
        let is_of_tile = self.widget.is_empty() || TileName::try_from(self.widget.as_str()).is_ok();
        let is_said = self.said.as_ref().is_none_or(|said| said.len() <= SAID && tilee_rules::json::parse(said).is_ok());
        is_of_tile && is_said && units(&self.change) <= LINE
    }
}

fn is_token(token: &str) -> bool {
    token.len() == 43 && token.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn at_most(what: &str, has: usize, most: usize) -> Result<(), String> {
    if has > most { Err(format!("{what}: more than {most}")) } else { Ok(()) }
}

/// Fails when two of them are the same.
fn once<T: fmt::Display>(what: &str, keys: impl IntoIterator<Item = T>) -> Result<HashSet<String>, String> {
    let mut seen = HashSet::new();
    for key in keys {
        let key = key.to_string();
        if seen.contains(&key) {
            return Err(format!("{what} \"{key}\" twice"));
        }
        seen.insert(key);
    }
    Ok(seen)
}

impl Shares {
    fn is_right(&self) -> Result<(), String> {
        let Self { lists, audience_lists, person_shares, instance_shares, page_shares, public_links, share_log } = self;
        at_most("shares.lists", lists.len(), usize::try_from(LISTS).unwrap_or(usize::MAX))?;
        for (what, has) in [
            ("shares.audienceLists", audience_lists.len()),
            ("shares.personShares", person_shares.len()),
            ("shares.instanceShares", instance_shares.len()),
            ("shares.pageShares", page_shares.len()),
            ("shares.publicLinks", public_links.len()),
        ] {
            at_most(what, has, SHARES)?;
        }
        at_most("shares.shareLog", share_log.len(), LINES)?;
        if let Some(number) = share_log.iter().position(|line| !line.is_right()) {
            return Err(format!("shares.shareLog.{number}: not a line of the log"));
        }
        if let Some(number) = public_links.iter().position(|link| link.token.as_deref().is_some_and(|token| !is_token(token))) {
            return Err(format!("shares.publicLinks.{number}.token: not a token"));
        }
        for list in lists {
            at_most(&format!("the members of the list \"{}\"", list.name), list.members.len(), usize::try_from(MEMBERS).unwrap_or(usize::MAX))?;
            once(&format!("a member of the list \"{}\"", list.name), list.members.iter().map(|member| &member.id))?;
        }
        let known = once("the list", lists.iter().map(|list| &list.id))?;
        once("the list name", lists.iter().map(|list| list.name.to_lowercase()))?;
        if let Some(share) = audience_lists.iter().find(|share| !known.contains(&share.list_id)) {
            return Err(format!("a share names the list \"{}\", which is not in it", share.list_id));
        }
        once("the share with a list of", audience_lists.iter().map(|share| format!("{} {}", share.widget, share.list_id)))?;
        once("the share with a person of", person_shares.iter().map(|share| format!("{} {}", share.widget, share.id)))?;
        let mut persons: HashMap<&str, usize> = HashMap::new();
        for WithPerson { widget, .. } in person_shares {
            let has = persons.entry(widget).or_default();
            *has += 1;
            if *has > PERSONS {
                return Err(format!("\"{widget}\" is shared with more than {PERSONS} people one by one"));
            }
        }
        once("the share with everyone of", instance_shares.iter().map(|share| &share.widget))?;
        once("the page share of", page_shares.iter().map(|share| &share.widget))?;
        once("the public link of", public_links.iter().map(|link| &link.widget))?;
        Ok(())
    }
}

/// Whether somebody whom an archive names is here. A handle that was given up can be another person's by now.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Here {
    Same,
    Other,
    Nobody,
}

impl Here {
    fn of(everyone: &Everyone<'_>, owner: &str, id: &AccountNumber, handle: &Handle) -> Answer<Self> {
        Ok(if **id == *owner {
            Self::Nobody
        } else if everyone.account(id)?.is_some() {
            Self::Same
        } else if everyone.called(handle)?.is_some() {
            Self::Other
        } else {
            Self::Nobody
        })
    }
}

impl Shared {
    /// What of it goes into the account, whose own shares are gone already.
    fn let_in(&self, everyone: &Everyone<'_>, how: &How) -> Answer<Self> {
        let mut shared = self.clone();
        if !how.is_restore {
            shared.shares.instance_shares.clear();
            shared.shares.public_links.clear();
            shared.embed_hosts.clear();
            if let Some(page) = &mut shared.page {
                (page.enabled, page.indexing, page.listed) = (false, false, false);
            }
        }
        let is_same = |id: &AccountNumber, handle: &Handle| Ok(how.is_restore && Here::of(everyone, &how.account, id, handle)? == Here::Same);
        let Shares { lists, audience_lists, person_shares, public_links, share_log, .. } = &mut shared.shares;
        for list in lists {
            list.id = how.new_id(&list.id);
            list.members = filtered(mem::take(&mut list.members), |member| is_same(&member.id, &member.handle))?;
        }
        for share in audience_lists {
            share.list_id = how.new_id(&share.list_id);
        }
        *person_shares = filtered(mem::take(person_shares), |share| is_same(&share.id, &share.handle))?;
        // A secret leads to one tile. One that somebody else's link has by now stays theirs.
        let mut taken = HashSet::new();
        for link in public_links {
            let token = match link.token(how.with) {
                Some(token) if !taken.contains(token) && everyone.link(&secrets::hash(token))?.is_none() => token.to_owned(),
                _ => secrets::random_secret(),
            };
            taken.insert(token.clone());
            link.token = Some(token);
        }
        for (what, items) in [("left out", &how.said.left_out), ("brought back", &how.said.brought_back)] {
            share_log.extend(items.iter().map(|item| Line {
                at: how.now,
                widget: item.tile.clone().unwrap_or_default(),
                change: first_units(&format!("From an archive, {what}: {}", item.text), TOLD).to_owned(),
                said: None,
            }));
        }
        Ok(shared)
    }
}

/// Those of them for which the question is answered with yes.
fn filtered<T>(all: Vec<T>, mut is: impl FnMut(&T) -> Answer<bool>) -> Answer<Vec<T>> {
    all.into_iter().filter_map(|one| is(&one).map(|is| is.then_some(one)).transpose()).collect()
}

impl Archived for Shared {
    const FIELDS: &'static [&'static str] = &["shares", "page", "embedHosts"];

    fn take_between(&mut self, everyone: &Everyone<'_>, account: &str, with: With) -> Answer<()> {
        *self = Self::kept(everyone, account)?;
        if !with.tokens {
            self.shares.public_links.iter_mut().for_each(|link| link.token = None);
        }
        Ok(())
    }

    fn is_right(&self) -> Result<(), String> {
        self.shares.is_right()?;
        at_most("embedHosts", self.embed_hosts.len(), HOSTS)?;
        if let Some(number) = self.embed_hosts.iter().position(|Host { host, .. }| Embed::typed_host(host).as_ref() != Some(host)) {
            return Err(format!("embedHosts.{number}.host: not a host"));
        }
        once("the embed host", self.embed_hosts.iter().map(|host| &host.host)).map(drop)
    }

    fn about(&self, _: With, _: Time) -> About {
        let Self { shares, page, embed_hosts, besides } = self;
        let shared = shares.audience_lists.len() + shares.person_shares.len() + shares.instance_shares.len() + shares.page_shares.len();
        let page_is = page.as_ref().map_or("none", |page| if page.enabled { "on" } else { "off" });
        let counts = vec![
            ("lists", json!(shares.lists.len())),
            ("listMembers", json!(shares.lists.iter().map(|list| list.members.len()).sum::<usize>())),
            ("shares", json!(shared)),
            ("publicLinks", json!(shares.public_links.len())),
            ("page", json!(page_is)),
            ("embedHosts", json!(embed_hosts.len())),
        ];
        let has_shares = !shares.lists.is_empty() || shared > 0 || !shares.public_links.is_empty();
        let is_content = has_shares || page.is_some() || !embed_hosts.is_empty() || besides.tiles_with_people > 0 || besides.shows_notes;
        About { counts, stays: vec![("tilePeople", besides.tiles_with_people)], is_content, ..About::default() }
    }

    fn says(&self, everyone: &Everyone<'_>, how: &How) -> Answer<Says> {
        if !how.is_restore {
            return Ok(Says { left_out: self.stays_behind(), ..Says::default() });
        }
        let now = Self::kept(everyone, &how.account)?;
        Ok(Says { left_out: self.is_not_again(everyone, how)?, brought_back: self.is_again(&now, everyone, how)? })
    }

    fn put_between(&self, everyone: &Everyone<'_>, how: &How) -> Answer<()> {
        kept::forget(everyone, how)?;
        self.let_in(everyone, how)?.put(everyone, &how.account)
    }

    /// Whom the account showed notes is forgotten, and so are the copies that were made for them.
    fn put_own(&self, own: &Own<'_>, _: &How) -> Answer<()> {
        Ok(own.set_shown(&[], &[])?)
    }
}
