//! What an operator does about other servers on the server itself. It is done in the records that the running hub works
//! with, which follows within a minute.

use tilee_kit::{Commands, Failed, Order, Time, moment};
use tilee_rules::addresses::Server;
use tilee_servers::{Known, ServerName, Servers, Standing};

use super::open;

pub fn commands() -> Commands {
    Commands::new()
        .at(
            "servers [list]",
            "The other Tilee servers this one knows (SERVERS=on): what each says of its build, how many tiles are shared or offered between the two, its key's id, and \
             which are shut out or in doubt. First this server's own name and key's id, for another operator to compare.",
            list,
        )
        .at(
            "servers trust <server>",
            "Take over the key a server shows now in place of the one it had, after you asked its operator whether it is theirs: compare the key's id.",
            trust,
        )
        .at("servers block <server>", "Shut a server out: every share with it ends, and nothing it says is heard.", block)
        .at("servers unblock <server>", "Let a server in again that was shut out; what ended stays ended.", unblock)
        .at("servers new-key", "Make this server a new key, which the old one vouches for, when somebody else may have the old one. Restart the hub after it.", new_key)
}

/// The server that is the one word given.
fn named(order: &Order) -> Result<ServerName, Failed> {
    let [word] = order.words()?;
    let server = Server::read(word).and_then(|server| ServerName::parse(&server).ok());
    server.ok_or_else(|| Failed::Misgiven(format!("\"{word}\" is not the name of a server, such as tilee.example")))
}

/// The records of this server, with what it is called.
fn records(order: &Order) -> Result<(Server, Servers), Failed> {
    if !order.kit.settings.other_servers {
        order.say("This server shares nothing with other ones: SERVERS is off.");
        return Err(Failed::With(1));
    }
    let clock = order.kit.clock.clone();
    open(&order.kit.settings, &order.env, move || clock.now()).map_err(|why| Failed::Because(why.0))
}

fn failed(why: tilee_servers::Error) -> Failed {
    Failed::Because(why.to_string())
}

async fn list(order: Order) -> Result<(), Failed> {
    if order.words::<0>().is_err() && order.words()? != ["list"] {
        return Err(Failed::Misgiven("servers takes list, trust <server>, block <server>, unblock <server> or new-key".to_owned()));
    }
    let (name, servers) = records(&order)?;
    let known = servers.known().map_err(failed)?;
    order.say(format!("This server is {name}, its key {}.{}", servers.key_id(), if known.is_empty() { " It knows no other one yet." } else { "" }));
    known.iter().for_each(|server| order.out(line(server)));
    Ok(())
}

fn line(Known { server, key, doubted, standing, met_at, blocked_at, shares }: &Known) -> String {
    let stands = match (blocked_at, doubted, standing) {
        (Some(_), ..) => "shut out".to_owned(),
        (_, Some(key), _) => format!("IN DOUBT: it shows the key {key}"),
        (.., Some(Standing::Official)) => "official".to_owned(),
        (.., Some(Standing::Unproven)) => "unproven".to_owned(),
        (.., Some(Standing::Changed)) => "changed".to_owned(),
        (.., None) => "unknown".to_owned(),
    };
    let (key, met) = (key.map_or_else(|| "unknown".to_owned(), |key| key.to_string()), met_at.map(|at| Time(at).to_string()));
    format!("{:<30} {stands}  {shares} {}  key {key}  met {}", server.as_str(), if *shares == 1 { "share" } else { "shares" }, moment(met.as_deref()))
}

async fn trust(order: Order) -> Result<(), Failed> {
    let (server, (_, mut servers)) = (named(&order)?, records(&order)?);
    if !servers.trust(&server).map_err(failed)? {
        return Err(Failed::Because(format!("{server} shows no other key than the one it had")));
    }
    order.say(format!("The key that {server} shows now is its key from here on."));
    Ok(())
}

async fn block(order: Order) -> Result<(), Failed> {
    let (server, (_, mut servers)) = (named(&order)?, records(&order)?);
    servers.block(&server).map_err(failed)?;
    order.say(format!("{server} is shut out: every share with it ended, and nothing it says is heard. `servers unblock {server}` lets it in again."));
    Ok(())
}

async fn unblock(order: Order) -> Result<(), Failed> {
    let (server, (_, mut servers)) = (named(&order)?, records(&order)?);
    let was = servers.unblock(&server).map_err(failed)?;
    order.say(if was { format!("{server} may take part again. What was shared before stays ended.") } else { format!("{server} was not shut out.") });
    Ok(())
}

async fn new_key(order: Order) -> Result<(), Failed> {
    let [] = order.words()?;
    let (_, mut servers) = records(&order)?;
    order.out(servers.renew_key().map_err(failed)?);
    order.say("This is the id of the new key. Restart the hub: it speaks with the old one until then.");
    Ok(())
}
