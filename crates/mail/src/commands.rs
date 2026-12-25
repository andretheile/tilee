//! What an operator does about mail on the server itself.

use tilee_kit::{Commands, Failed, Order, moment};
use tilee_net::{Mail as Sent, Net};
use tilee_rules::email::EmailAddress;
use tilee_rules::mails::{Letter, Mail, Report};
use tilee_storage::State;
use tokio::task::spawn_blocking;

use crate::settings::Settings;
use crate::status::Shown;

/// `net` is the way to the relay.
#[must_use]
pub fn commands(net: &Net) -> Commands {
    let (to_test, to_look) = (net.clone(), net.clone());
    Commands::new()
        .at(
            "mail-test <address>",
            "Send one test mail to that address through the relay of the mail settings, and print what the relay answered. Sends nothing else and registers nobody.",
            move |order| test(order, to_test.clone()),
        )
        .at(
            "mail-status",
            "The hub's last check of the relay, whether mail counts as down, and its last 20 sends (their kind, outcome and the relay's reply code, never an address).",
            move |order| show_status(order, to_look.clone()),
        )
}

/// Whoever typed the address may read all that the relay says of it.
async fn test(order: Order, net: Net) -> Result<(), Failed> {
    let [typed] = order.words()?;
    let to = EmailAddress::read(typed).ok_or_else(|| Failed::Misgiven(format!("\"{typed}\" is not an e-mail address")))?;
    let Some(Settings { relay, .. }) = settings(&order, &net)? else {
        return Err(Failed::because("mail is not set up on this hub: MAIL_FROM, SMTP_HOST, SMTP_USER and SMTP_PASSWORD_FILE must all be set (compose.mail.yaml)"));
    };
    let Letter { subject, text } = Report::Test.letter(&order.kit.settings.name);
    order.say(format!("Sending a test mail through {relay}…"));
    let mail = Sent { to: &to, subject: &subject, text: &text, date: order.kit.clock.now().into() };
    match relay.send(&mail, async {}).await {
        Ok(answer) => {
            order.out(format!("Sent. The relay answered: {}", answer.words.join(" | ")));
            Ok(())
        }
        Err(failure) => {
            let why =
                if failure.answer.words.is_empty() { format!("Reason: {}", failure.answer.code) } else { format!("The relay answered: {}", failure.answer.words.join(" | ")) };
            order.out(format!("Not sent: the {} step failed. {why}", failure.step));
            Err(Failed::With(1))
        }
    }
}

/// Writes to a person about what an operator's command just did, at once and not again. Whoever gave the command hears
/// what became of it, as they have to tell the person themselves when no mail does.
pub async fn tell_now(order: &Order, net: &Net, person: &str, mail: &Mail<'_>) -> Result<(), Failed> {
    let of = person.to_owned();
    let look = order.kit.look_at_all(move |everyone| Ok((everyone.handle(&of)?, everyone.state(&of)?, everyone.address(&of)?, everyone.language(&of)?)));
    let (handle, state, address, language) = look.await?;
    let handle = handle.unwrap_or_default();
    order.say(match (settings(order, net), address.and_then(|address| EmailAddress::read(&address.display))) {
        (Err(Failed::Because(why)), _) => format!("No mail was sent ({why}): tell the person yourself."),
        (Err(_) | Ok(None), _) => "Mail is not set up on this hub: tell the person yourself.".to_owned(),
        _ if state == State::Suspended => format!("\"{handle}\" is suspended, and a suspended account gets no mail."),
        (_, None) => format!("\"{handle}\" has no e-mail address: tell the person yourself."),
        (Ok(Some(Settings { relay, .. })), Some(to)) => {
            let Letter { subject, text } = mail.letter(&order.kit.settings.name, language);
            match relay.send(&Sent { to: &to, subject: &subject, text: &text, date: order.kit.clock.now().into() }, async {}).await {
                Ok(_) => format!("Told {} by mail.", to.masked()),
                Err(failure) => format!("The mail to {} was not sent (the {} step failed): tell the person yourself.", to.masked(), failure.step),
            }
        }
    });
    Ok(())
}

async fn show_status(order: Order, net: Net) -> Result<(), Failed> {
    let [] = order.words()?;
    order.out(match settings(&order, &net)? {
        Some(Settings { relay, per_hour, .. }) => format!("Relay {relay}; at most {per_hour} mails an hour."),
        None => "Mail is not set up on this hub (MAIL_FROM, SMTP_HOST, SMTP_USER and SMTP_PASSWORD_FILE).".to_owned(),
    });
    let data_dir = order.kit.settings.data_dir.clone();
    let Some(Shown { check, down_until, sends }) = spawn_blocking(move || Shown::read(&data_dir)).await.ok().flatten() else {
        order.out("The hub has not checked the relay or sent a mail since it was started with mail set up.");
        return Ok(());
    };
    let at = |time: tilee_kit::Time| moment(Some(&time.to_string()));
    order.out(match check {
        Some(check) if check.ok => format!("Last check: {}, ready", at(check.at)),
        Some(check) => format!("Last check: {}, unreachable ({})", at(check.at), check.result),
        None => "Last check: none".to_owned(),
    });
    order.out(match down_until {
        Some(until) => format!("Mail counts as down until {}: codes are refused with mail_unavailable.", at(until)),
        None => "Mail is up.".to_owned(),
    });
    order.out(if sends.is_empty() { "No mail sent yet.".to_owned() } else { format!("The last {} sends, newest first:", sends.len()) });
    for tried in sends {
        let went = if tried.ok { "sent" } else { "failed" };
        order.out(format!("  {}  {:<18} ref={}  try {}  {went}  {}", at(tried.at), tried.kind, tried.reference, tried.number, tried.result));
    }
    Ok(())
}

fn settings(order: &Order, net: &Net) -> Result<Option<Settings>, Failed> {
    Settings::read(&order.kit, &order.env, net).map_err(|wrong| Failed::because(wrong.0))
}
