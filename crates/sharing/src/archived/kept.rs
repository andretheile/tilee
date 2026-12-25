//! The tables of an account's sharing, read and written in the form of an archive.

use rusqlite::params;
use serde::de::DeserializeOwned;
use tilee_kit::archive::How;
use tilee_kit::{Answer, Everyone, secrets};

use super::{Besides, LINES, Shared, Shares};

/// What an account shares and has shared, all of it of an owner.
const OF_OWNER: [&str; 11] = [
    "audience_lists",
    "person_shares",
    "lists",
    "instance_shares",
    "page_shares",
    "public_links",
    "share_log",
    // The notes it showed: an archive names nobody who saw any. What people answered to being shown some stays, as a "never"
    // is theirs.
    "entry_shares",
    // The questions about its tiles, what others wanted to be asked no more of them, and when somebody looked at them last.
    "asks",
    "ask_tile_stops",
    "tile_looks",
];
/// The people of its tiles. They are in no archive, and a restore finds them where they were.
const OF_PEOPLE: [&str; 3] = ["people_marks", "people_answers", "people_switches"];

/// Each fills one table from the archive's own text. The secrets of links are not among them.
const PUT: [&str; 8] = [
    "INSERT INTO lists (id, owner_id, name, created_at)
     SELECT value ->> 'id', ?1, value ->> 'name', value ->> 'createdAt' FROM json_each(?2, '$.shares.lists')",
    "INSERT INTO list_members (list_id, user_id, added_at)
     SELECT list.value ->> 'id', member.value ->> 'id', member.value ->> 'addedAt'
     FROM json_each(?2, '$.shares.lists') list, json_each(list.value, '$.members') member WHERE member.value ->> 'id' <> ?1",
    "INSERT INTO audience_lists (owner_id, widget, list_id, access)
     SELECT ?1, value ->> 'widget', value ->> 'listId', value ->> 'access' FROM json_each(?2, '$.shares.audienceLists')",
    "INSERT INTO person_shares (owner_id, widget, person_id, access, shared_at)
     SELECT ?1, value ->> 'widget', value ->> 'id', value ->> 'access', value ->> 'sharedAt' FROM json_each(?2, '$.shares.personShares')",
    "INSERT INTO instance_shares (owner_id, widget, access)
     SELECT ?1, value ->> 'widget', value ->> 'access' FROM json_each(?2, '$.shares.instanceShares')",
    "INSERT INTO page_shares (owner_id, widget)
     SELECT ?1, value ->> 'widget' FROM json_each(?2, '$.shares.pageShares')",
    "INSERT INTO share_log (owner_id, at, widget, change, said)
     SELECT ?1, value ->> 'at', value ->> 'widget', value ->> 'change', value ->> 'said' FROM json_each(?2, '$.shares.shareLog') ORDER BY key",
    "INSERT INTO embed_hosts (user_id, host, added_at)
     SELECT ?1, value ->> 'host', value ->> 'addedAt' FROM json_each(?2, '$.embedHosts')",
];

/// The rows that a statement gives, each as one JSON object.
fn all<T: DeserializeOwned>(everyone: &Everyone<'_>, account: &str, sql: &str) -> Answer<Vec<T>> {
    let mut rows = everyone.db().prepare_cached(sql)?;
    let rows = rows.query_map([account], |row| row.get::<_, String>(0))?;
    rows.map(|row| Ok(serde_json::from_str(&row?)?)).collect()
}

impl Shared {
    /// What the account has now.
    pub fn kept(everyone: &Everyone<'_>, account: &str) -> Answer<Self> {
        let shares = Shares {
            lists: all(
                everyone,
                account,
                "SELECT json_object('id', id, 'name', name, 'createdAt', created_at, 'members', json((
                   SELECT json_group_array(json_object('id', u.id, 'handle', u.handle, 'addedAt', m.added_at) ORDER BY u.handle)
                   FROM list_members m JOIN users u ON u.id = m.user_id WHERE m.list_id = lists.id AND u.id <> lists.owner_id)))
                 FROM lists WHERE owner_id = ? ORDER BY created_at, id",
            )?,
            audience_lists: all(
                everyone,
                account,
                "SELECT json_object('widget', widget, 'listId', list_id, 'access', access) FROM audience_lists WHERE owner_id = ? ORDER BY widget, list_id",
            )?,
            person_shares: all(
                everyone,
                account,
                "SELECT json_object('widget', s.widget, 'id', u.id, 'handle', u.handle, 'access', s.access, 'sharedAt', s.shared_at)
                 FROM person_shares s JOIN users u ON u.id = s.person_id WHERE s.owner_id = ? ORDER BY s.widget, u.handle",
            )?,
            instance_shares: all(everyone, account, "SELECT json_object('widget', widget, 'access', access) FROM instance_shares WHERE owner_id = ? ORDER BY widget")?,
            page_shares: all(everyone, account, "SELECT json_object('widget', widget) FROM page_shares WHERE owner_id = ? ORDER BY widget")?,
            public_links: all(
                everyone,
                account,
                "SELECT json_object('widget', widget, 'token', token, 'createdAt', created_at) FROM public_links WHERE owner_id = ? ORDER BY widget",
            )?,
            share_log: all(
                everyone,
                account,
                &format!(
                    "SELECT json_object('at', at, 'widget', widget, 'change', change, 'said', said)
                     FROM (SELECT * FROM share_log WHERE owner_id = ? ORDER BY id DESC LIMIT {LINES}) ORDER BY id"
                ),
            )?,
        };
        let page = all(
            everyone,
            account,
            "SELECT json_object('enabled', json(iif(enabled, 'true', 'false')), 'about', about, 'indexing', json(iif(indexing, 'true', 'false')),
               'background', json(iif(background, 'true', 'false')), 'listed', json(iif(listed, 'true', 'false')), 'updatedAt', updated_at)
             FROM pages WHERE user_id = ?",
        )?;
        let embed_hosts = all(everyone, account, "SELECT json_object('host', host, 'addedAt', added_at) FROM embed_hosts WHERE user_id = ? ORDER BY added_at, host")?;
        let mut besides =
            everyone.db().prepare_cached("SELECT (SELECT COUNT(*) FROM people_switches WHERE owner_id = ?1), EXISTS (SELECT 1 FROM entry_shares WHERE owner_id = ?1)")?;
        let besides = besides.query_one([account], |row| Ok(Besides { tiles_with_people: row.get::<_, u32>(0)?.into(), shows_notes: row.get(1)? }))?;
        Ok(Self { shares, page: page.into_iter().next(), embed_hosts, besides })
    }

    /// Writes all of it into the tables, from which what the account had is gone.
    pub fn put(&self, everyone: &Everyone<'_>, how: &How) -> Answer<()> {
        let account = &*how.account;
        let text = serde_json::to_string(self)?;
        for table in PUT {
            everyone.db().prepare_cached(table)?.execute([account, &text])?;
        }
        if let Some(page) = &self.page {
            let mut put = everyone.db().prepare_cached("INSERT INTO pages (user_id, enabled, about, indexing, background, listed, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")?;
            put.execute(params![account, page.enabled, &*page.about, page.indexing, page.background, page.listed, page.updated_at.to_string()])?;
        }
        let mut put = everyone.db().prepare_cached("INSERT INTO public_links (owner_id, widget, token, hash, created_at) VALUES (?, ?, ?, ?, ?)")?;
        for link in &self.shares.public_links {
            // One that is somebody else's by now stays theirs.
            let token = link.token.from_now_on(how, |token| Ok(everyone.link(&secrets::hash(token))?.is_some()))?;
            put.execute([account, &link.widget, &token, &secrets::hash(&token), &link.created_at.to_string()])?;
        }
        Ok(())
    }
}

/// Deletes what the archive comes in the place of.
pub(super) fn forget(everyone: &Everyone<'_>, how: &How) -> Answer<()> {
    let of_people = if how.is_restore { &[][..] } else { &OF_PEOPLE };
    let of_owner = OF_OWNER.iter().chain(of_people).map(|table| (table, "owner_id"));
    for (table, account) in of_owner.chain([(&"pages", "user_id"), (&"embed_hosts", "user_id")]) {
        everyone.db().prepare_cached(&format!("DELETE FROM {table} WHERE {account} = ?"))?.execute([&*how.account])?;
    }
    Ok(())
}
