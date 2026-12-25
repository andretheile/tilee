use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::hash::{BuildHasher, BuildHasherDefault, DefaultHasher};
use std::path::{Path, PathBuf};
use std::sync::mpsc;

use rusqlite::ErrorCode;
use rustix::process::{Resource, getrlimit};
use tilee_clock::Time;

use crate::error::{Error, Result};
use crate::file::File;
use crate::question::{Account, Answer, Own, Question, said};
use crate::records::Due;
use crate::store::{Asked, Options};
use crate::worker::{Reply, Watch, Worker};

/// The threads that have the files: each account is one of theirs.
pub struct Shards(Vec<Worker<Shard>>);

impl Shards {
    pub fn start(threads: usize, users: &Path, options: &Options) -> Self {
        let shard = || Shard {
            users: users.to_owned(),
            options: options.clone(),
            most: (most_open(options.budgets.open_files) / threads).max(1),
            open: HashMap::new(),
            uses: 0,
            empty: None,
            due: HashMap::new(),
            running: HashSet::new(),
            gone: HashSet::new(),
        };
        Self((0..threads).map(|_| Worker::start(shard(), |shard| shard.open.clear())).collect())
    }

    /// Has the account's thread do `work` once it did all it was given before. After the end it is dropped.
    pub fn of(&self, account: &str, work: impl FnOnce(&mut Shard) + Send + 'static) {
        let hash = BuildHasherDefault::<DefaultHasher>::default().hash_one(account);
        self.0[(hash % self.0.len() as u64) as usize].give(work);
    }

    /// Does `work` with an account's file, if there is one that is this store's, and waits for it.
    pub fn passing<T: Send + 'static>(&self, account: &str, now: Time, work: impl FnOnce(&Account<'_>) -> Result<T> + Send + 'static) -> Result<Option<T>> {
        let (done, answer) = mpsc::channel();
        let (reply, account) = (Reply::new(move |answer| _ = done.send(answer)), account.to_owned());
        self.of(&account.clone(), move |shard| reply.with(shard.passing(&account, now, work)));
        answer.recv().unwrap_or(Err(Error::Closed))
    }

    /// The records of this kind that are to be looked at by then, each with its account, of all accounts whose
    /// file was read before.
    pub fn due(&self, kind: &str, until: Time) -> Result<Vec<(String, Due)>> {
        let kind = kind.to_owned();
        self.each(move |shard| shard.due(&kind, until))
    }

    /// The accounts with a run that waits or goes, of all whose file was read before.
    pub fn running(&self) -> Result<Vec<String>> {
        self.each(|shard| shard.running.iter().cloned().collect())
    }

    /// Asks every thread, and waits for what they know together.
    fn each<T: Send + 'static>(&self, known: impl Fn(&Shard) -> Vec<T> + Clone + Send + 'static) -> Result<Vec<T>> {
        let answers = self.0.iter().map(|worker| {
            let ((done, answer), known) = (mpsc::channel(), known.clone());
            worker.give(move |shard| _ = done.send(known(shard)));
            answer
        });
        let answers: Vec<_> = answers.collect();
        let mut found = Vec::new();
        for answer in answers {
            found.extend(answer.recv().map_err(|_| Error::Closed)?);
        }
        Ok(found)
    }

    /// Lets the threads end once they did all they were given.
    pub fn end(&self) {
        self.0.iter().for_each(Worker::end);
    }

    pub fn watched(&self, watch: &Watch) {
        self.0.iter().for_each(|worker| worker.watched(Watch::clone(watch)));
    }

    /// Waits until they have ended, which closes their files.
    pub fn ended(&self) {
        self.0.iter().for_each(Worker::ended);
    }
}

/// How many files may be open, of so many that are wanted: they leave three quarters of what the program may open to the
/// connections. Each takes three: SQLite's file, its log, and the index of that.
fn most_open(wanted: usize) -> usize {
    let allowed = getrlimit(Resource::Nofile).current.map_or(usize::MAX, |allowed| allowed.try_into().unwrap_or(usize::MAX));
    wanted.min(allowed / 4 / 3)
}

/// What one of the threads has.
pub struct Shard {
    users: PathBuf,
    options: Options,
    /// At most this many files are open: the one used longest ago is closed for another.
    most: usize,
    /// Each open file with the use that was its last.
    open: HashMap<String, (u64, File)>,
    uses: u64,
    /// What accounts without a file are read from.
    empty: Option<File>,
    /// The records that are to be looked at, of each account that has some, as of the last look at its file.
    due: HashMap<String, Vec<Due>>,
    /// The accounts with a run that waits or goes, as of the last look at their files.
    running: HashSet<String>,
    /// The accounts that were deleted. Their ids are never given again.
    gone: HashSet<String>,
}

impl Shard {
    pub fn ask(&mut self, Asked { account: id, stands, now, question, contents }: Asked) -> Result<Answer> {
        if !is_account(&id) {
            return Err(Error::Account(id));
        }
        let question: Question = serde_json::from_str(&question)?;
        if matches!(question, Question::Forget) {
            self.forget(&id)?;
            return said(());
        }
        let (records, chat) = (matches!(question, Question::Records(_)), matches!(question, Question::Chat(_)));
        let options = self.options.clone();
        let nowhere;
        let file = if stands && (question.writes() || self.has(&id)) {
            self.file(&id)?
        } else if question.writes() {
            nowhere = File::nowhere()?;
            &nowhere
        } else {
            self.empty()?
        };
        let account = Account { id: &id, file, now, options: &options };
        let answer = account.answer(question, contents)?;
        if records {
            let due = if stands { account.due()? } else { Vec::new() };
            self.keep_due(id, due);
        } else if chat {
            let runs = stands && account.runs_any()?;
            self.keep_running(&id, runs);
        }
        Ok(answer)
    }

    /// Has `work` look at what an account has: nothing, where it has no file.
    pub fn look<T, E: From<Error>>(&mut self, id: &str, now: Time, work: impl FnOnce(&Account<'_>) -> std::result::Result<T, E>) -> std::result::Result<T, E> {
        if !is_account(id) {
            return Err(Error::Account(id.to_owned()).into());
        }
        let options = self.options.clone();
        let file = if self.has(id) { self.file(id)? } else { self.empty()? };
        let account = Account { id, file, now, options: &options };
        let found = work(&account)?;
        // Another process may have brought records and runs, or taken some away.
        if account.file.was_changed_by_others()?
            && let (Ok(due), Ok(runs)) = (account.due(), account.runs_any())
        {
            self.keep_due(id.to_owned(), due);
            self.keep_running(id, runs);
        }
        Ok(found)
    }

    /// Has `work` change what an account has, all of it or nothing. What is written of an account that is deleted goes
    /// nowhere.
    pub fn change<T, E: From<Error>>(&mut self, id: &str, now: Time, work: impl FnOnce(&Own<'_>) -> std::result::Result<T, E>) -> std::result::Result<T, E> {
        if !is_account(id) {
            return Err(Error::Account(id.to_owned()).into());
        }
        let options = self.options.clone();
        let gone = self.gone.contains(id);
        let nowhere;
        let file = if gone {
            nowhere = File::nowhere()?;
            &nowhere
        } else {
            self.file(id)?
        };
        let own = Own::of(Account { id, file, now, options: &options });
        let made = file.whole(|| work(&own))?;
        // The change is kept, whatever comes of this.
        let due = (own.records_changed.get() && !gone).then(|| own.due().ok()).flatten();
        let runs = if gone { None } else { own.runs_any().ok() };
        own.after.happen();
        if let Some(due) = due {
            self.keep_due(id.to_owned(), due);
        }
        if let Some(runs) = runs {
            self.keep_running(id, runs);
        }
        Ok(made)
    }

    fn keep_due(&mut self, id: String, due: Vec<Due>) {
        if due.is_empty() {
            self.due.remove(&id);
        } else {
            self.due.insert(id, due);
        }
    }

    fn keep_running(&mut self, id: &str, runs: bool) {
        if !runs {
            self.running.remove(id);
        } else if !self.running.contains(id) {
            self.running.insert(id.to_owned());
        }
    }

    fn due(&self, kind: &str, until: Time) -> Vec<(String, Due)> {
        let of = |(id, due): (&String, &Vec<Due>)| due.iter().filter(|due| due.kind == kind && due.at <= until).map(|due| (id.clone(), due.clone())).collect::<Vec<_>>();
        self.due.iter().flat_map(of).collect()
    }

    /// Has `work` look at an account's file, if there is one, without keeping it open.
    pub fn passing<T>(&mut self, id: &str, now: Time, work: impl FnOnce(&Account<'_>) -> Result<T>) -> Result<Option<T>> {
        let file;
        let file = match self.open.get(id) {
            Some((_, open)) => open,
            None if !self.path(id).exists() => return Ok(None),
            None => match File::open(&self.path(id), &named(id), false) {
                Ok(opened) => {
                    file = opened;
                    &file
                }
                Err(error) if is_no_file_of_ours(&error) => return Ok(None),
                Err(error) => return Err(error),
            },
        };
        let account = Account { id, file, now, options: &self.options };
        let (done, due, runs) = (work(&account)?, account.due()?, account.runs_any()?);
        self.keep_due(id.to_owned(), due);
        self.keep_running(id, runs);
        Ok(Some(done))
    }

    /// An account's file, opened or made when it is not open.
    fn file(&mut self, id: &str) -> Result<&File> {
        self.uses += 1;
        if !self.open.contains_key(id) {
            let path = self.path(id);
            fs::create_dir_all(path.parent().unwrap_or(&path))?;
            let file = File::open(&path, &named(id), true)?;
            if self.open.len() >= self.most
                && let Some(oldest) = self.open.iter().min_by_key(|(_, (used, _))| *used).map(|(id, _)| id.clone())
            {
                self.open.remove(&oldest);
            }
            self.open.insert(id.to_owned(), (self.uses, file));
        }
        let (used, file) = self.open.get_mut(id).ok_or(Error::Closed)?;
        *used = self.uses;
        Ok(file)
    }

    fn empty(&mut self) -> Result<&File> {
        if self.empty.is_none() {
            self.empty = Some(File::nowhere()?);
        }
        self.empty.as_ref().ok_or(Error::Closed)
    }

    fn has(&self, id: &str) -> bool {
        self.open.contains_key(id) || self.path(id).exists()
    }

    /// The account is deleted: its file goes, and nothing is written of it any more.
    pub fn delete(&mut self, id: &str) -> Result<()> {
        if !is_account(id) {
            return Err(Error::Account(id.to_owned()));
        }
        self.gone.insert(id.to_owned());
        self.forget(id)
    }

    /// Closes an account's file and deletes it with what SQLite keeps beside it.
    fn forget(&mut self, id: &str) -> Result<()> {
        self.open.remove(id);
        self.due.remove(id);
        self.running.remove(id);
        for beside in ["", "-wal", "-shm", "-journal"] {
            let path = self.path(id).with_file_name(format!("{FILE}{beside}"));
            match fs::remove_file(path) {
                Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error.into()),
                _ => {}
            }
        }
        Ok(())
    }

    fn path(&self, id: &str) -> PathBuf {
        self.users.join(id).join(FILE)
    }
}

const FILE: &str = "data.sqlite";

/// What an error calls an account's file.
fn named(id: &str) -> String {
    format!("users/{id}/{FILE}")
}

/// Whether an account's id may name a folder.
fn is_account(id: &str) -> bool {
    let of_id = |byte: u8| byte.is_ascii_lowercase() || byte.is_ascii_digit();
    id.len() <= 40 && id.bytes().next().is_some_and(of_id) && id.bytes().all(|byte| of_id(byte) || byte == b'_' || byte == b'-')
}

/// Every account that has a folder, and `first`.
pub fn accounts(users: &Path, mut first: BTreeSet<String>) -> Result<BTreeSet<String>> {
    match fs::read_dir(users) {
        Ok(folders) => first.extend(folders.flatten().filter_map(|folder| folder.file_name().into_string().ok())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }
    first.retain(|id| is_account(id));
    Ok(first)
}

/// Nothing in such a file is what this store wrote.
fn is_no_file_of_ours(error: &Error) -> bool {
    match error {
        Error::OtherForm { .. } => true,
        Error::Database(error) => matches!(error.sqlite_error_code(), Some(ErrorCode::NotADatabase | ErrorCode::DatabaseCorrupt)),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn work_that_never_answers_has_an_error_for_an_answer() {
        let options = serde_json::from_str(r#"{"dataLimit":1,"earlierPerTile":1,"earlierDays":1,"proposedDays":1,"messagesPerConversation":1}"#).unwrap();
        let shards = Shards::start(1, Path::new("unused"), &options);
        let (told, heard) = mpsc::channel();
        let reply = || {
            let told = told.clone();
            Reply::<()>::new(move |answer| told.send(answer.unwrap_err()).unwrap())
        };
        let lost = reply();
        shards.of("anna", move |_| {
            let _lost = lost;
            panic!("made up by this test");
        });
        assert!(matches!(heard.recv(), Ok(Error::Panicked)));
        shards.end();
        let late = reply();
        shards.of("anna", move |_| late.with(Ok(())));
        assert!(matches!(heard.recv(), Ok(Error::Closed)));
        shards.ended();
    }
}
