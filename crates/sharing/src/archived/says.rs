//! What an import tells the person whose archive it is, before it does anything: a sentence for each thing that will not be
//! as it was, and for each that will be again although they ended it since.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use tilee_kit::archive::{How, Item};
use tilee_kit::{Answer, Everyone};
use tilee_storage::sharing::Access;

use super::{Here, Shared};

fn about(tile: &str, text: String) -> Item {
    Item { tile: Some(tile.to_owned()), text }
}

fn general(text: String) -> Item {
    Item { tile: None, text }
}

fn may(access: Access) -> &'static str {
    match access {
        Access::View => "view",
        Access::Edit => "edit",
    }
}

impl Shared {
    /// In another place than it was: whom it names, and whom it let in.
    pub(crate) fn stays_behind(&self) -> Vec<Item> {
        let shares = &self.shares;
        let mut out = Vec::new();
        for list in shares.lists.iter().filter(|list| !list.members.is_empty()) {
            let handles: Vec<&str> = list.members.iter().map(|member| &*member.handle).collect();
            out.push(general(format!("the list \"{}\" comes without its members ({}): handles here may be other people", list.name, handles.join(", "))));
        }
        out.extend(
            shares
                .person_shares
                .iter()
                .map(|share| about(&share.widget, format!("\"{}\" was shared with {} ({}): handles here may be other people", share.widget, share.handle, may(share.access)))),
        );
        let with_everyone = shares.instance_shares.iter();
        out.extend(with_everyone.map(|share| about(&share.widget, format!("\"{}\" was shared with everyone on its server ({}): not here", share.widget, may(share.access)))));
        if let Some(page) = self.page.as_ref().filter(|page| page.enabled) {
            out.push(general(format!("the page was on{}: it comes back off", if page.listed { " and listed" } else { "" })));
        }
        out.extend(shares.public_links.iter().map(|link| about(&link.widget, format!("the public link of \"{}\" is left out", link.widget))));
        out.extend(self.embed_hosts.iter().map(|host| general(format!("embeds on {} are no longer allowed", host.host))));
        out
    }

    /// In the place where it was: people who are others by now, and secrets that are not in the archive.
    pub(crate) fn is_not_again(&self, everyone: &Everyone<'_>, how: &How) -> Answer<Vec<Item>> {
        let mut out = Vec::new();
        for list in &self.shares.lists {
            let mut others: Vec<&str> = Vec::new();
            for member in &list.members {
                if Here::of(everyone, &how.account, &member.id, &member.handle)? == Here::Other {
                    others.push(&member.handle);
                }
            }
            if !others.is_empty() {
                let are = if others.len() == 1 { "that handle is another account" } else { "those handles are other accounts" };
                out.push(general(format!("the list \"{}\" comes back without {}: {are} now", list.name, others.join(", "))));
            }
        }
        for share in &self.shares.person_shares {
            if Here::of(everyone, &how.account, &share.id, &share.handle)? == Here::Other {
                out.push(about(&share.widget, format!("\"{}\" is not shared with {} again: that handle is another account now", share.widget, share.handle)));
            }
        }
        for link in self.shares.public_links.iter().filter(|link| link.token.believed(how.with).is_none()) {
            let why = "is made anew (the archive was not encrypted, so no token is taken from it): the old link no longer works";
            out.push(about(&link.widget, format!("the public link of \"{}\" {why}", link.widget)));
        }
        Ok(out)
    }

    /// In the place where it was: what the account does not have `now`, because it was ended after the archive was made.
    pub(crate) fn is_again(&self, now: &Self, everyone: &Everyone<'_>, how: &How) -> Answer<Vec<Item>> {
        let is_same = |id, handle| Ok::<_, tilee_kit::Refusal>(Here::of(everyone, &how.account, id, handle)? == Here::Same);
        let (then, shares) = (&self.shares, &now.shares);
        let mut out = Vec::new();

        // A list is the same one as long as it is called the same: a restore makes another of it each time.
        let members: HashMap<String, BTreeSet<&str>> =
            shares.lists.iter().map(|list| (list.name.to_lowercase(), list.members.iter().map(|member| &*member.id).collect())).collect();
        for list in &then.lists {
            let on = members.get(&list.name.to_lowercase());
            let mut again: Vec<&str> = Vec::new();
            for member in &list.members {
                if on.is_none_or(|on| !on.contains(&*member.id)) && is_same(&member.id, &member.handle)? {
                    again.push(&member.handle);
                }
            }
            if !again.is_empty() {
                out.push(general(format!("{} {} on the list \"{}\" again", again.join(", "), if again.len() == 1 { "is" } else { "are" }, list.name)));
            }
        }
        let called = |shared: &Self| shared.shares.lists.iter().map(|list| (list.id.clone(), list.name.to_string())).collect::<HashMap<_, _>>();
        let (named, are_named) = (called(self), called(now));
        let with_lists: BTreeSet<(&str, String, Access)> =
            shares.audience_lists.iter().filter_map(|share| Some((&*share.widget, are_named.get(&share.list_id)?.to_lowercase(), share.access))).collect();
        for share in &then.audience_lists {
            let list = named.get(&share.list_id).map_or("", String::as_str);
            if !with_lists.contains(&(&*share.widget, list.to_lowercase(), share.access)) {
                out.push(about(&share.widget, format!("\"{}\" is shared with the list \"{list}\" again ({})", share.widget, may(share.access))));
            }
        }
        let with_persons: BTreeSet<(&str, &str, Access)> = shares.person_shares.iter().map(|share| (&*share.widget, &*share.id, share.access)).collect();
        for share in &then.person_shares {
            if !with_persons.contains(&(&*share.widget, &*share.id, share.access)) && is_same(&share.id, &share.handle)? {
                out.push(about(&share.widget, format!("\"{}\" is shared with {} again ({})", share.widget, share.handle, may(share.access))));
            }
        }
        let with_everyone: BTreeSet<(&str, Access)> = shares.instance_shares.iter().map(|share| (&*share.widget, share.access)).collect();
        for share in then.instance_shares.iter().filter(|share| !with_everyone.contains(&(&*share.widget, share.access))) {
            out.push(about(&share.widget, format!("\"{}\" is shared with everyone on this server again ({})", share.widget, may(share.access))));
        }
        let on_page: HashSet<&str> = shares.page_shares.iter().map(|share| &*share.widget).collect();
        for share in then.page_shares.iter().filter(|share| !on_page.contains(&*share.widget)) {
            out.push(about(&share.widget, format!("\"{}\" is on the page again", share.widget)));
        }

        let is_now = now.page.as_ref().filter(|page| page.enabled);
        if let Some(page) = &self.page {
            if page.enabled && is_now.is_none() {
                out.push(general(format!("the page is on again{}", if page.listed { ", and listed" } else { "" })));
            } else if page.listed && is_now.is_some_and(|page| !page.listed) {
                out.push(general("the page is listed again".to_owned()));
            }
        }
        let links: BTreeMap<&str, Option<&str>> = shares.public_links.iter().map(|link| (&*link.widget, link.token.believed(how.with))).collect();
        for link in &then.public_links {
            let (Some(token), is_now) = (link.token.believed(how.with), links.get(&*link.widget)) else { continue };
            if is_now != Some(&Some(token)) {
                let instead = if is_now.is_some() { ", in place of the one it has now" } else { "" };
                out.push(about(&link.widget, format!("the public link of \"{}\" that the archive holds works again{instead}", link.widget)));
            }
        }
        let hosts: HashSet<&str> = now.embed_hosts.iter().map(|host| host.host.as_str()).collect();
        out.extend(self.embed_hosts.iter().filter(|host| !hosts.contains(&*host.host)).map(|host| general(format!("embeds on {} are allowed again", host.host))));
        Ok(out)
    }
}
