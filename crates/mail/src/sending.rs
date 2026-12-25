//! What waits to be sent, in `mail_waiting`. The table is all there is of it: a hub that starts goes on where the last
//! one ended.

use std::collections::HashSet;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use rusqlite::{Row, params};
use tilee_kit::{Answer, Everyone, Going, Kit, Round, Time};
use tilee_net::{Against, Mail, MailFailure, Relay, RelayAnswer};
use tilee_rules::email::EmailAddress;
use tilee_storage::Result;
use tokio::select;
use tokio::sync::mpsc;
use tokio::time::sleep;

use crate::status::{Status, Tried};

/// How long after it was asked for a mail is tried, each time.
const TRIES: [i64; 3] = [0, 10_000, 60_000];
/// How long after it was asked for a mail is of no use any more.
const LATE: i64 = 5 * 60_000;
/// How many go to the relay at once, each with a connection of its own, so that none waits for another.
const PLACES: usize = 20;

/// Sends what waits.
pub struct Sending {
    kit: Arc<Kit>,
    relay: Relay,
    /// The relay, for the log.
    at: String,
    status: Status,
    /// Those that the relay is given now.
    under_way: Mutex<HashSet<i64>>,
    /// How many waited when it was looked last, for whoever runs the server.
    waiting: AtomicUsize,
    /// Asks for a look whether the relay is there.
    doubts: mpsc::UnboundedSender<Going>,
}

/// A mail that is to be tried.
struct Waiting {
    id: i64,
    kind: String,
    /// It answers whoever asked for a code. The log says the same of all of these, also of one that goes to nobody.
    is_code: bool,
    /// `None` for one that goes to nobody.
    to: Option<String>,
    reference: String,
    subject: String,
    text: String,
    asked_at: Time,
    /// Which try this one is, from 1.
    number: i64,
}

impl Waiting {
    fn read(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get("id")?,
            kind: row.get("kind")?,
            is_code: row.get("code")?,
            to: row.get("recipient")?,
            reference: row.get("ref")?,
            subject: row.get("subject")?,
            text: row.get("body")?,
            asked_at: Time(row.get("queued_at")?),
            number: row.get::<_, i64>("tries")? + 1,
        })
    }

    fn due_at(&self) -> i64 {
        self.asked_at.0 + TRIES[(self.number as usize).min(TRIES.len()) - 1]
    }
}

/// A mail that is asked for.
pub struct Asked<'a> {
    pub kind: &'a str,
    pub is_code: bool,
    pub to: Option<&'a str>,
    pub reference: &'a str,
    pub subject: &'a str,
    pub text: &'a str,
}

impl Asked<'_> {
    /// Puts it among those that wait, if the step is kept.
    pub fn wait(&self, everyone: &Everyone<'_>) -> Result<()> {
        let mut waits = everyone
            .db()
            .prepare_cached("INSERT INTO mail_waiting (kind, code, recipient, ref, subject, body, queued_at, tries, delivering) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0)")?;
        waits.execute(params![self.kind, self.is_code, self.to, self.reference, self.subject, self.text, everyone.now().0])?;
        Ok(())
    }
}

/// Deletes what waits for an address, in whatever case it was written, except for mails of these kinds.
pub fn forget(everyone: &Everyone<'_>, address: &str, except: &[&str]) -> Result<()> {
    let mut forgets = everyone.db().prepare_cached("DELETE FROM mail_waiting WHERE lower(recipient) = lower(?) AND kind NOT IN (SELECT value FROM json_each(?))")?;
    forgets.execute(params![address, serde_json::json!(except).to_string()])?;
    Ok(())
}

/// Whether something waits for an address, in whatever case it was written.
pub fn has_for(everyone: &Everyone<'_>, address: &str) -> Result<bool> {
    Ok(everyone.db().prepare_cached("SELECT 1 FROM mail_waiting WHERE lower(recipient) = lower(?)")?.exists([address])?)
}

/// What a round finds.
#[derive(Default)]
struct Found {
    due: Vec<Waiting>,
    /// Too late, and deleted.
    late: Vec<Waiting>,
    /// The hub ended while the relay may have had them. They are deleted too, since one that arrived would arrive twice.
    unknown: Vec<Waiting>,
    /// How many there are now, with those under way.
    waiting: usize,
}

impl Found {
    fn look(everyone: &Everyone<'_>, under_way: &HashSet<i64>, places: usize) -> Result<Self> {
        let (mut found, now) = (Self::default(), everyone.now().0);
        let mut all = everyone.db().prepare_cached("SELECT * FROM mail_waiting ORDER BY queued_at, id")?;
        let mut all = all.query([])?;
        while let Some(row) = all.next()? {
            found.waiting += 1;
            if under_way.contains(&row.get("id")?) {
                continue;
            }
            let (mail, delivering) = (Waiting::read(row)?, row.get("delivering")?);
            if delivering {
                found.unknown.push(mail);
            } else if mail.asked_at.0 + LATE <= now {
                found.late.push(mail);
            } else if mail.due_at() <= now {
                found.due.push(mail);
            }
        }
        for mail in found.late.iter().chain(&found.unknown) {
            delete(everyone, mail.id)?;
        }
        found.waiting -= found.late.len() + found.unknown.len();
        found.due.sort_by_key(Waiting::due_at);
        found.due.truncate(places);
        Ok(found)
    }
}

fn delete(everyone: &Everyone<'_>, id: i64) -> Result<()> {
    everyone.db().prepare_cached("DELETE FROM mail_waiting WHERE id = ?")?.execute([id])?;
    Ok(())
}

impl Sending {
    /// Begins with what waits, and with a look whether the relay is there. The round that is given looks at what waits.
    pub fn begin(kit: &Arc<Kit>, relay: Relay, at: String) -> (Arc<Self>, Round) {
        let (doubts, doubted) = mpsc::unbounded_channel();
        let status = Status::new(&kit.settings.data_dir, kit.log.clone());
        let this = Arc::new(Self { kit: Arc::clone(kit), relay, at, status, under_way: Mutex::default(), waiting: AtomicUsize::default(), doubts });
        kit.numbers.level("tilee_mail_waiting", "Outgoing e-mails waiting to be delivered.", &this, |this| this.waiting.load(Ordering::Relaxed) as f64);
        kit.work.stay(Arc::clone(&this).watch(doubted));
        this.doubt();
        let (finds, sends) = (Arc::clone(&this), Arc::clone(&this));
        let next = move |places| Arc::clone(&finds).due(places);
        let round = kit.work.queue("mail", Duration::from_secs(5), PLACES, next, move |mail| Arc::clone(&sends).send(mail));
        round.soon();
        (this, round)
    }

    pub fn is_down(&self) -> bool {
        self.status.is_down()
    }

    fn under_way(&self) -> MutexGuard<'_, HashSet<i64>> {
        self.under_way.lock().unwrap_or_else(PoisonError::into_inner)
    }

    async fn due(self: Arc<Self>, places: usize) -> Answer<Vec<Waiting>> {
        // Only this adds to them, and it is done once at a time.
        let under_way = self.under_way().clone();
        let found = self.kit.change_all(move |everyone| Ok(Found::look(everyone, &under_way, places)?)).await?;
        for mail in found.late {
            self.kit.log.warn("mail.dropped", &[("kind", &mail.kind), ("ref", &mail.reference), ("after_s", &(LATE / 1000))]);
        }
        for mail in found.unknown {
            let unknown = RelayAnswer { code: "unknown".into(), words: Vec::new() };
            self.tell(&mail, &Err(MailFailure { step: "message", answer: unknown, against: Against::Mail }), "given up").await;
        }
        self.waiting.store(found.waiting, Ordering::Relaxed);
        self.under_way().extend(found.due.iter().map(|mail| mail.id));
        Ok(found.due)
    }

    async fn send(self: Arc<Self>, mail: Waiting) {
        self.attempt(&mail).await;
        self.under_way().remove(&mail.id);
    }

    async fn attempt(&self, mail: &Waiting) {
        let result = match mail.to.as_deref().map(EmailAddress::read) {
            None => self.relay.send_nothing().await.map(|()| RelayAnswer { code: "ok".into(), words: Vec::new() }),
            Some(Some(to)) => {
                // Its date is when it was asked for: a later one would say how long the relay was busy with others.
                let sent = Mail { to: &to, subject: &mail.subject, text: &mail.text, date: mail.asked_at.into() };
                self.relay.send(&sent, self.keep(mail, "UPDATE mail_waiting SET delivering = 1")).await
            }
            Some(None) => Err(MailFailure { step: "rcpt", answer: RelayAnswer { code: "address".into(), words: Vec::new() }, against: Against::Recipient }),
        };
        let then = match &result {
            Ok(_) => "",
            Err(MailFailure { against: Against::Recipient, .. }) => "recipient refused",
            Err(_) if mail.number as usize >= TRIES.len() => "given up",
            Err(_) => "again",
        };
        self.keep(mail, if then == "again" { "UPDATE mail_waiting SET tries = tries + 1, delivering = 0" } else { "DELETE FROM mail_waiting" }).await;
        self.tell(mail, &result, then).await;
        if matches!(result, Err(MailFailure { against: Against::Relay, .. })) {
            self.doubt();
        }
    }

    /// Notes something of a mail that is under way. When its account went meanwhile it is not there any more, and one that
    /// was asked for since may have its number.
    async fn keep(&self, mail: &Waiting, how: &'static str) {
        let (id, kind, reference, asked_at) = (mail.id, mail.kind.clone(), mail.reference.clone(), mail.asked_at.0);
        let kept = self.kit.change_all(move |everyone| {
            let mut kept = everyone.db().prepare_cached(&format!("{how} WHERE id = ? AND kind = ? AND ref = ? AND queued_at = ?"))?;
            Ok(kept.execute(params![id, kind, reference, asked_at])?)
        });
        if let Err(error) = kept.await {
            self.kit.log.warn("mail.not-kept", &[("error", &error)]);
        }
    }

    /// Says in the log and in the status what became of a try. An answer to somebody who asked for a code is told in the
    /// same words whether it was a mail or went to nobody. What only a mail can meet is told without its reference.
    async fn tell(&self, mail: &Waiting, result: &std::result::Result<RelayAnswer, MailFailure>, then: &str) {
        let (log, number) = (&self.kit.log, mail.number);
        let code = match result {
            Ok(_) if mail.is_code => "ok".to_owned(),
            Ok(answer) => answer.code.clone(),
            Err(failure) => failure.to_string(),
        };
        let is_secret = mail.is_code && matches!(result, Err(failure) if failure.against != Against::Relay);
        let reference = if is_secret { "" } else { &mail.reference };
        // How a code's mail went has a name of its own, for a try that sent nothing is told like one that did.
        let (sent, failed) = if mail.is_code { ("mail.code", "mail.code") } else { ("mail.sent", "mail.failed") };
        match result {
            Ok(_) => log.info(sent, &[("kind", &mail.kind), ("ref", &reference), ("reply", &code)]),
            Err(_) if is_secret => log.warn("mail.refused", &[("kind", &mail.kind), ("reply", &code), ("try", &number), ("then", &then)]),
            Err(_) => log.warn(failed, &[("kind", &mail.kind), ("ref", &reference), ("reply", &code), ("try", &number), ("then", &then)]),
        }
        let tried = Tried { at: self.kit.clock.now(), kind: mail.kind.clone(), reference: reference.to_owned(), number, ok: result.is_ok(), result: code };
        self.status.tried(tried).await;
    }

    /// Has somebody look whether the relay is there. Mail is down only when that fails: a relay that refuses one mail
    /// refuses only that, or a few made-up addresses would take mail away from everybody.
    fn doubt(&self) {
        // Whoever looks is there for as long as the hub.
        let _ = self.doubts.send(self.kit.work.going());
    }

    /// Looks whether the relay is there whenever somebody doubts it, and every five minutes while it is away.
    async fn watch(self: Arc<Self>, mut doubted: mpsc::UnboundedReceiver<Going>) {
        let away = self.kit.tuning.wait("mail-down", Duration::from_secs(5 * 60));
        loop {
            let _going = select! {
                Some(going) = doubted.recv() => going,
                () = sleep(away), if self.is_down() => self.kit.work.going(),
            };
            // All who doubt it by now share one look.
            while doubted.try_recv().is_ok() {}
            let (at, log, was_down) = (self.kit.clock.now(), &self.kit.log, self.is_down());
            let checked = self.relay.check().await.map_err(|failure| failure.to_string());
            match &checked {
                Ok(()) => log.info("mail.ready", &[("relay", &self.at)]),
                Err(why) => log.warn("mail.unreachable", &[("relay", &self.at), ("why", why)]),
            }
            if checked.is_err() && !was_down {
                log.warn("mail.down", &[("until", &(at + away)), ("checked_every_s", &away.as_secs())]);
            }
            let down_until = checked.is_err().then_some(at + away);
            self.status.checked(at, checked, down_until).await;
        }
    }
}
