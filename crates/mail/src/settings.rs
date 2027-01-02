use std::net::IpAddr;
use std::path::PathBuf;

use tilee_kit::Kit;
use tilee_kit::settings::{Env, Wrong};
use tilee_net::{Net, Relay, RelaySettings, RelayTls, Sender, Url};
use tilee_rules::email::EmailAddress;

/// How the operator set mail up.
pub struct Settings {
    pub relay: Relay,
    /// The relay, for the log.
    pub at: String,
    pub per_hour: usize,
    /// Who hears of what goes wrong on the server.
    pub admin: Option<EmailAddress>,
}

/// These four belong together.
const NEEDED: [&str; 4] = ["MAIL_FROM", "SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD_FILE"];

impl Settings {
    /// `None` on a server that sends no mail, and on a person's own hub.
    pub fn read(kit: &Kit, env: &Env, net: &Net) -> Result<Option<Self>, Wrong> {
        if kit.settings.is_local() {
            return Ok(None);
        }
        let missing: Vec<_> = NEEDED.into_iter().filter(|name| env.get(name).is_none()).collect();
        let [Some(from), Some(host), Some(user), Some(file)] = NEEDED.map(|name| env.get(name)) else {
            if missing.len() == NEEDED.len() {
                return Ok(None);
            }
            let are = if missing.len() == 1 { "is" } else { "are" };
            return Err(Wrong(format!("mail is set up by MAIL_FROM, SMTP_HOST, SMTP_USER and SMTP_PASSWORD_FILE together; {} {are} not set", missing.join(", "))));
        };
        let sender = Sender::parse(from).ok_or_else(|| Wrong(format!("MAIL_FROM must be a sender such as \"Tilee <no-reply@example.org>\", got \"{from}\"")))?;
        let is_name = host.len() <= 253 && host.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-');
        if !is_name && host.parse::<IpAddr>().is_err() {
            return Err(Wrong(format!("SMTP_HOST must be the relay's host name, such as smtp.example.org, got \"{host}\"")));
        }
        let (tls, word, port) = match env.get("SMTP_TLS").map(str::to_ascii_lowercase).as_deref() {
            None | Some("starttls") => (RelayTls::StartTls, "starttls", 587),
            Some("tls") => (RelayTls::FromTheStart, "tls", 465),
            Some(_) => {
                let given = env.get("SMTP_TLS").unwrap_or_default();
                return Err(Wrong(format!("SMTP_TLS must be \"starttls\" (port 587) or \"tls\" (port 465); plain connections are never used. Got \"{given}\"")));
            }
        };
        let port = env.port("SMTP_PORT", port)?;
        if port == 0 {
            return Err(Wrong("SMTP_PORT must be the relay's port, such as 587".into()));
        }
        let relay = RelaySettings {
            host: host.to_owned(),
            port,
            tls,
            user: user.to_owned(),
            password_file: PathBuf::from(file),
            from: sender,
            client_name: Url::parse(kit.settings.origin.as_str()).ok().and_then(|origin| origin.host_str().map(str::to_owned)).unwrap_or_default(),
        };
        let unreadable = |why| {
            Wrong(format!(
                "SMTP_PASSWORD_FILE {file} cannot be read by the hub's user ({why}): it holds the relay's password and must be readable by the user the hub runs as (docs/running-a-server.md, \"Mail\")"
            ))
        };
        let admin = env.get("ADMIN_MAIL").map(|address| EmailAddress::read(address).ok_or_else(|| Wrong(format!("ADMIN_MAIL must be an e-mail address, got \"{address}\""))));
        Ok(Some(Self {
            relay: Relay::new(relay, net.clone()).map_err(unreadable)?,
            at: format!("{host}:{port} {word}"),
            per_hour: env.count("MAIL_PER_HOUR", 1, 100_000, 60)? as usize,
            admin: admin.transpose()?,
        }))
    }
}
