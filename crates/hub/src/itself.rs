//! The hub tries itself once it runs: whether all that it stores of each account can be read, and whether an administrator who
//! signs in gets the page and their board. An update asks for this (`crates/ready/src/update.rs`), and goes back to the
//! version before when something does not work that did then. That each account has a file of its own, which is brought to a
//! new form only when somebody opens it, would otherwise show when that person comes.

use std::collections::BTreeSet;
use std::time::Duration;

use serde_json::Value;
use tilee_kit::secrets::{hash, random_secret};
use tilee_kit::settings::Env;
use tilee_kit::{Commands, Failed, Order};
use tilee_storage::{Kind, Listed, State};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpStream;
use tokio::time::timeout;

/// How long one answer of the hub may take, which has just started and may have much to do.
const PATIENCE: Duration = Duration::from_secs(30);

pub(crate) fn commands(env: &Env) -> Commands {
    let env = env.clone();
    Commands::new().at(
        "try-itself",
        "Try whether this server works: read what is stored of every account, and load the page and the board of an administrator, with a sign-in that is made for it and \
         ends with it. An update does this. It prints what does not work, a line each that begins with the account or the page's address, and the exit code is 1 then.",
        move |order| tries(order, env.clone()),
    )
}

/// What does not work.
#[derive(Debug)]
struct Fault {
    /// An account's handle, or the address that the page would ask for.
    of: String,
    why: String,
}

async fn tries(order: Order, env: Env) -> Result<(), Failed> {
    let [] = order.words()?;
    let all = order.kit.look_at_all(|everyone| {
        let all = everyone.accounts()?.into_iter().map(|listed| Ok((everyone.state(&listed.account.id)?, listed)));
        all.collect::<Result<Vec<_>, tilee_kit::Refusal>>()
    });
    let all: Vec<(State, Listed)> = all.await?.into_iter().filter(|(state, _)| !matches!(state, State::Deleting)).collect();
    let mut faults = Vec::new();
    for (_, Listed { account, .. }) in &all {
        if let Err(refusal) = crate::areas::archive().take(&order.kit, &account.id, tilee_kit::archive::With::default()).await {
            faults.push(Fault { of: account.handle.clone(), why: refusal.to_string() });
        }
    }
    let of_who_runs_it =
        |(state, listed): &&(State, Listed)| !matches!(state, State::Suspended) && listed.account.kind == Kind::Person && order.kit.settings.is_run_by(&listed.account.handle);
    let administrator = all.iter().find(of_who_runs_it).map(|(_, listed)| listed.account.clone());
    let hub = Asked { port: env.port("PORT", 4400).map_err(|wrong| Failed::Because(wrong.0))?, host: order.kit.settings.origin.host().to_owned() };
    match &administrator {
        // As `healthy` does, and a stranger's page, for a server on which nobody has signed up.
        None => faults.extend(hub.shows_page(None).await.err()),
        Some(account) => {
            let (secret, id) = (random_secret(), account.id.clone());
            let session = hash(&secret);
            let begins = session.clone();
            order.kit.change_all(move |everyone| Ok(everyone.start_session(&id, &begins)?)).await?;
            let cookie = order.kit.session.keep(&secret);
            let cookie = cookie.to_str().unwrap_or_default().split(';').next();
            let shown = hub.shows(cookie, &account.handle).await;
            // Whatever came of it. Nobody was told the secret, should the power go right now.
            order.kit.change_all(move |everyone| Ok(everyone.end_session(&session)?)).await?;
            faults.extend(shown.err());
        }
    }
    faults.iter().for_each(|Fault { of, why }| order.out(format!("{of}: {}", why.replace('\n', " "))));
    let signed_in = administrator.map_or_else(|| "nobody, as no administrator has an account".to_owned(), |account| format!("\"{}\"", account.handle));
    let all_works = if faults.is_empty() { "all of it works" } else { "something does not work" };
    order.say(format!("Read what is stored of {}, and loaded the page for {signed_in}: {all_works}.", accounts(all.len())));
    if faults.is_empty() { Ok(()) } else { Err(Failed::With(1)) }
}

fn accounts(count: usize) -> String {
    format!("{count} account{}", if count == 1 { "" } else { "s" })
}

/// The hub that runs on this data, asked as the proxy before it asks.
struct Asked {
    port: u16,
    host: String,
}

impl Asked {
    /// What the page of somebody who is signed in begins with.
    async fn shows(&self, cookie: Option<&str>, handle: &str) -> Result<(), Fault> {
        self.shows_page(cookie).await?;
        let me = self.json("/api/me", cookie).await?;
        if me["user"]["handle"] != handle {
            return Err(Fault { of: "/api/me".into(), why: "it knows somebody else by this sign-in".into() });
        }
        self.json("/api/board", cookie).await.map(drop)
    }

    /// The document, and each script and style that it names.
    async fn shows_page(&self, cookie: Option<&str>) -> Result<(), Fault> {
        let document = self.get("/", cookie).await?;
        let document = String::from_utf8_lossy(&document);
        let named: BTreeSet<&str> = document.split('"').filter(|text| text.starts_with("/assets/") && (text.ends_with(".js") || text.ends_with(".css"))).collect();
        if named.is_empty() {
            return Err(Fault { of: "/".into(), why: "its document names no script".into() });
        }
        for file in named {
            self.get(file, cookie).await?;
        }
        Ok(())
    }

    async fn json(&self, path: &str, cookie: Option<&str>) -> Result<Value, Fault> {
        let body = self.get(path, cookie).await?;
        serde_json::from_slice(&body).map_err(|error| Fault { of: path.into(), why: format!("its answer is not JSON ({error})") })
    }

    async fn get(&self, path: &str, cookie: Option<&str>) -> Result<Vec<u8>, Fault> {
        let fault = |why: String| Fault { of: path.into(), why };
        let answer = timeout(PATIENCE, self.asks(path, cookie)).await;
        let answer = answer.map_err(|_| fault(format!("no answer within {} seconds", PATIENCE.as_secs())))?.map_err(|error| fault(error.to_string()))?;
        let ends = answer.windows(4).position(|end| end == b"\r\n\r\n").ok_or_else(|| fault("no whole answer".into()))?;
        let (head, body) = answer.split_at(ends);
        // `HTTP/1.1 200 OK`
        match head.get(9..12) {
            Some(b"200") => Ok(body.get(4..).unwrap_or_default().to_vec()),
            status => Err(fault(format!("it answers with {}: {:.200}", String::from_utf8_lossy(status.unwrap_or_default()), String::from_utf8_lossy(body).trim()))),
        }
    }

    /// With the older version of HTTP an answer is one piece, and ends with the connection.
    async fn asks(&self, path: &str, cookie: Option<&str>) -> std::io::Result<Vec<u8>> {
        let cookie = cookie.map(|cookie| format!("Cookie: {cookie}\r\n")).unwrap_or_default();
        let mut hub = TcpStream::connect(("127.0.0.1", self.port)).await?;
        hub.write_all(format!("GET {path} HTTP/1.0\r\nHost: {}\r\n{cookie}\r\n", self.host).as_bytes()).await?;
        let mut answer = Vec::new();
        hub.read_to_end(&mut answer).await?;
        Ok(answer)
    }
}
