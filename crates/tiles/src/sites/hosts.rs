//! Hosts of their own for sites: an operator gives one to a site, and the hub then answers under it with that site and
//! nothing else, as long as everybody sees the site.
//!
//! They are in `{DATA_DIR}/site-hosts.json` and in no table: the command that gives them works beside a running hub, which
//! reads the file again when it is another one.

use std::os::unix::fs::MetadataExt as _;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::{fs, io};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_disk::NewFile;
use tilee_kit::{Commands, Failed, Order, moment};
use tilee_rules::addresses::WebHost;
use tilee_rules::names::TileName;

const FILE: &str = "site-hosts.json";
/// More would be a server of sites, which this is not.
const MOST: usize = 100;

/// A host, and the site that it was given to.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Given {
    pub host: WebHost,
    #[serde(rename = "user")]
    pub account: String,
    #[serde(rename = "site")]
    pub name: TileName,
    since: String,
}

/// The hosts as the running hub knows them.
pub struct Hosts {
    file: PathBuf,
    read: Mutex<Read>,
}

#[derive(Default)]
struct Read {
    /// By what it is known that the file is still the one that was read; None while there is none.
    of: Option<(i64, i64, u64, u64)>,
    given: Vec<Given>,
}

impl Hosts {
    pub fn new(data: &Path) -> Self {
        Self { file: data.join(FILE), read: Mutex::default() }
    }

    /// The site that a host was given to, which is in lower case and has its port if it has one.
    pub fn given(&self, host: &str) -> Option<Given> {
        self.find(|given| given == host)
    }

    /// Whether a host with this name was given to a site, on whatever port.
    pub(crate) fn has_name(&self, name: &str) -> bool {
        self.find(|given| given.split(':').next() == Some(name)).is_some()
    }

    /// The system has at hand whether the file changed, so nobody waits for a disk here.
    fn find(&self, is_it: impl Fn(&str) -> bool) -> Option<Given> {
        let of = fs::metadata(&self.file).ok().map(|about| (about.mtime(), about.mtime_nsec(), about.size(), about.ino()));
        let mut read = self.read.lock().unwrap_or_else(PoisonError::into_inner);
        if read.of != of {
            *read = Read { of, given: load(&self.file) };
        }
        read.given.iter().find(|given| is_it(&given.host)).cloned()
    }

    /// Takes the hosts of an account's sites back.
    pub fn forget(data: &Path, account: &str) -> io::Result<()> {
        let file = data.join(FILE);
        let (theirs, others): (Vec<_>, Vec<_>) = load(&file).into_iter().partition(|given| given.account == account);
        if theirs.is_empty() { Ok(()) } else { save(&file, &others) }
    }
}

/// The file.
#[derive(Deserialize, Serialize)]
struct Stored<Hosts> {
    version: u8,
    hosts: Hosts,
}

/// What the file has. An entry that is none is left out.
fn load(file: &Path) -> Vec<Given> {
    let stored = fs::read(file).ok().and_then(|text| serde_json::from_slice(&text).ok());
    let hosts = stored.map(|stored: Stored<Vec<Value>>| stored.hosts).unwrap_or_default();
    hosts.into_iter().take(MOST).filter_map(|given| serde_json::from_value(given).ok()).collect()
}

fn save(file: &Path, hosts: &[Given]) -> io::Result<()> {
    let text = serde_json::to_string_pretty(&Stored { version: 1, hosts })? + "\n";
    // The command may be given by another user than the one the hub runs as.
    NewFile::beside(file, text.as_bytes())?.for_all_to_read()?.put_in_place()
}

pub fn commands() -> Commands {
    Commands::new().at(
        "site-host [<handle> <name> <host> | --remove <host>]",
        "Give a public site of an account (sites/<name>/ of its workspace) a host name of its own: the hub then answers that host with the site and nothing else, while its tile is on \
         the account's page. The proxy needs a rule for the host (docs/running-a-server.md). Without arguments, list them.",
        site_host,
    )
}

async fn site_host(mut order: Order) -> Result<(), Failed> {
    let kit = Arc::clone(&order.kit);
    let file = kit.settings.data_dir.join(FILE);
    let hosts = load(&file);
    let cannot = |error: io::Error| Failed::because(format!("{} cannot be written: {error}", file.display()));
    if let Some(typed) = order.value("--remove")? {
        let [] = order.words()?;
        let host = read_host(&typed).ok_or_else(|| Failed::Misgiven("site-host --remove needs exactly one host name, such as notes.example.org".into()))?;
        let (gone, others): (Vec<_>, Vec<_>) = hosts.into_iter().partition(|given| given.host == host);
        if gone.is_empty() {
            order.say(format!("{host} is not given to any site; nothing to remove."));
            return Ok(());
        }
        save(&file, &others).map_err(cannot)?;
        order.say(format!("{host} no longer answers with a site. Take its rule out of the proxy too (docs/running-a-server.md, \"A site at a host name of its own\")."));
        return Ok(());
    }
    if let Ok([]) = order.words() {
        if hosts.is_empty() {
            order.say("No site has a host name of its own.");
        }
        for Given { host, account, name, since } in hosts {
            order.out(format!("{host}  {}/{name}  since {}", handle_of(&order, &account).await?, moment(Some(&since))));
        }
        return Ok(());
    }
    let [handle, name, typed] = order.words()?;
    let account = order.account_of(handle).await?;
    let name = TileName::try_from(name)
        .map_err(|_| Failed::because(format!("\"{name:.40}\" is not a site name: lowercase letters, digits and hyphens, at most 40 characters (the folder sites/<name>/)")))?;
    let host = read_host(typed).ok_or_else(|| Failed::because(format!("\"{typed:.80}\" is not a host name such as notes.example.org or example.org:8443")))?;
    if [&kit.settings.tiles, &kit.settings.origin].iter().any(|own| *own.host() == *host) {
        return Err(Failed::because(format!("{host} is the hub's own address; a site gets a host name of its own")));
    }
    let (before, mut hosts): (Vec<_>, Vec<_>) = hosts.into_iter().partition(|given| given.host == host);
    if hosts.len() >= MOST {
        return Err(Failed::because(format!("at most {MOST} host names are given to sites")));
    }
    hosts.push(Given { host: host.clone(), account: account.id, name: name.clone(), since: kit.clock.now().to_string() });
    hosts.sort_by(|a, b| a.host.cmp(&b.host));
    save(&file, &hosts).map_err(cannot)?;
    let instead = match before.first() {
        Some(before) => format!(" (it showed {}/{} before)", handle_of(&order, &before.account).await?, before.name),
        None => String::new(),
    };
    let handle = account.handle;
    order.say(format!(
        "{host} now answers with the site {handle}/{name}{instead}, while that site is public: a tile of it on the page of {handle}, and the page on. \
         The proxy needs a rule for the host too (docs/running-a-server.md, \"A site at a host name of its own\")."
    ));
    Ok(())
}

/// A host as somebody types it, in any case and with a dot at its end or without.
fn read_host(typed: &str) -> Option<WebHost> {
    let typed = typed.trim().to_ascii_lowercase();
    typed.strip_suffix('.').unwrap_or(&typed).try_into().ok()
}

async fn handle_of(order: &Order, account: &str) -> Result<String, Failed> {
    let of = account.to_owned();
    let handle = order.kit.look_at_all(move |everyone| Ok(everyone.handle(&of)?)).await?;
    Ok(handle.unwrap_or_else(|| account.to_owned()))
}
