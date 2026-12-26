//! `galleries`: which galleries this hub follows, and how that goes.

use tilee_kit::{Commands, Failed, Order, moment};
use tilee_rules::text::visible;

use super::{count, left_out, lifts, mark, marks, takes_down, wrong};
use crate::followed::{Followed, Kept, Kind, NotTaken};
use crate::ids::GalleryId;
use crate::proposals::{self, App, Failure};
use crate::takedowns::Subject;

/// How many faults of one idea are listed.
const FAULTS: usize = 20;

pub fn commands() -> Commands {
    Commands::new()
        .at(
            "galleries",
            "The galleries this hub follows (GALLERIES): each one's address, when it was last asked and last answered, why not, how many of its ideas \
             and looks are listed and how many failed; then every one that failed, with each fault.",
            list,
        )
        .at("galleries fetch", "Ask the hub to fetch every gallery with an address now; it does so within 30 seconds, and `galleries` shows how it went.", fetch)
        .at("galleries hide <gallery>", "Hide a whole gallery (product, or its id as `galleries` lists it). It stays hidden across fetches and updates.", hide)
        .at("galleries show <gallery>", "Show it again.", show)
}

async fn list(order: Order) -> Result<(), Failed> {
    let [] = order.words()?;
    say_of_app(&order).await?;
    let all = followed(&order)?;
    if all.is_empty() {
        order.out("This hub follows no gallery (GALLERIES=none): no idea of any gallery is shown, the build's included.");
        return Ok(());
    }
    let look = order.kit.look_at_all(move |everyone| {
        let kept = Kept::of(everyone);
        let states = all.iter().map(|one| Ok((one.clone(), kept.state(&one.id)?))).collect::<Result<Vec<_>, tilee_kit::Refusal>>()?;
        Ok((states, kept.not_taken(Kind::Idea, &all)?, kept.not_taken(Kind::Project, &all)?, kept.not_taken(Kind::Look, &all)?, kept.ideas(&all)?))
    });
    let (states, ideas, projects, looks, listed) = look.await?;
    for (Followed { id, address }, state) in states {
        let place = match (id.is_product(), address) {
            (true, Some(address)) => format!("the product's own gallery, {address}"),
            (true, None) => "the product's own gallery, from the build only (PRODUCT_GALLERY_URL is not set)".into(),
            (false, address) => address.unwrap_or_default(),
        };
        order.out(format!("{id}  {place}{}", marks([mark(state.hidden, "HIDDEN")])));
        order.out(format!("  ideas: {} listed, {} failed", state.listed, state.failed));
        if state.looks != (0, 0) {
            order.out(format!("  looks: {} listed, {} failed", state.looks.0, state.looks.1));
        }
        let Some(asked) = state.asked else { continue };
        let at = |time: &Option<String>| moment(time.as_deref());
        let wanted = if asked.wanted.is_some() { format!(", a round asked for {}", at(&asked.wanted)) } else { String::new() };
        order.out(format!("  asked {}, last answered {}{wanted}", at(&asked.at), at(&asked.answered)));
        if let Some(why) = &asked.why {
            let went = if asked.answered >= asked.failed { "answered partly" } else { "failed" };
            order.out(visible(&format!("  {went} {}: {why}", at(&asked.failed))));
        }
    }
    say_not_taken(&order, &ideas, ["idea was", "ideas were"], "");
    say_not_taken(&order, &projects, ["project was", "projects were"], "projects/");
    say_not_taken(&order, &looks, ["look was", "looks were"], "");
    let left: Vec<_> = listed.iter().filter_map(|idea| Some((idea, left_out(idea.left_out?, idea.project.as_deref()?)))).collect();
    if !left.is_empty() {
        order.out(format!("\n{} left out for their project:", count(left.len(), "idea is", "ideas are")));
    }
    for (idea, why) in left {
        order.out(format!("  {} ({}, v{}): {why}", Kind::Idea.id(&idea.gallery, &idea.name), idea.source, idea.version));
    }
    Ok(())
}

/// Says whether tiles can be proposed to the product's gallery, and how that goes.
async fn say_of_app(order: &Order) -> Result<(), Failed> {
    let Some(settings) = proposals::settings(&order.env).map_err(wrong)? else {
        order.out("No App at the gallery's host (compose.gallery.yaml): people share a tile with everyone by a download.");
        return Ok(());
    };
    let (App { login, checked_at, failure }, counted) = order.kit.look_at_all(|everyone| Ok((App::of(everyone)?, proposals::counted(everyone)?))).await?;
    let acts = login.map_or_else(|| "the name it acts under is not known yet".to_owned(), |login| format!("it acts as {login}"));
    let said = checked_at.map(|at| format!(", as the host said {}", moment(Some(&at.to_string())))).unwrap_or_default();
    order.out(visible(&format!("Proposing tiles to {}/{} through the gallery's GitHub App {} (GALLERY_APP_ID): {acts}{said}.", settings.owner, settings.name, settings.app)));
    if let Some(Failure { code, status, detail, .. }) = failure {
        let status = status.map(|status| format!(" {status}")).unwrap_or_default();
        let detail = if detail.is_empty() { detail } else { format!(", {detail}") };
        order.out(visible(&format!("  It does not work now: {code}{status}{detail}.")));
    }
    order.out(format!("  proposals: {counted}"));
    Ok(())
}

/// Says what was wrong with what was not taken. `folder` is where a gallery has things of this kind.
fn say_not_taken(order: &Order, all: &[NotTaken], [one, more]: [&str; 2], folder: &str) {
    if !all.is_empty() {
        order.out(format!("\n{} not taken:", count(all.len(), one, more)));
    }
    for not in all {
        let version = if not.version > 0 { format!(", v{}", not.version) } else { String::new() };
        let beside = if not.beside_listed { "; an earlier version stays listed" } else { "" };
        order.out(format!("  {} ({}{version}), judged {}{beside}{}:", not.id(), not.source, moment(Some(&not.at)), marks([mark(not.hidden, "HIDDEN")])));
        for fault in not.faults.iter().take(FAULTS) {
            let file = match &*fault.file {
                // A look is one file.
                file if not.kind == Kind::Look => file.to_owned(),
                // A fault of all of it is one of its folder.
                "." => format!("{folder}{}", not.name),
                file => format!("{folder}{}/{file}", not.name),
            };
            let line = fault.line.map(|line| format!(":{line}")).unwrap_or_default();
            order.out(visible(&format!("    {file}{line}: {}", fault.message)));
        }
    }
}

async fn fetch(order: Order) -> Result<(), Failed> {
    let [] = order.words()?;
    let asked = order.kit.change_all(|all| Ok(Kept::of(all).want()?)).await?;
    order.say(if asked > 0 {
        format!("Asked for a round of {}: the hub fetches within 30 seconds; `galleries` shows how it went.", count(asked, "gallery", "galleries"))
    } else {
        "No gallery this hub follows has an address to fetch from: there is nothing to ask for.".into()
    });
    Ok(())
}

async fn hide(order: Order) -> Result<(), Failed> {
    let gallery = gallery(&order)?;
    takes_down(&order, Subject::Gallery(gallery.clone())).await?;
    order.say(format!("Hid the gallery {gallery}: none of its ideas and looks is shown to anyone now, across fetches and updates."));
    Ok(())
}

async fn show(order: Order) -> Result<(), Failed> {
    let gallery = gallery(&order)?;
    lifts(&order, Subject::Gallery(gallery.clone())).await?;
    order.say(format!("Showed the gallery {gallery} again."));
    Ok(())
}

fn followed(order: &Order) -> Result<Vec<Followed>, Failed> {
    Followed::read_all(&order.env).map_err(wrong)
}

/// The gallery that was given, which this hub follows.
fn gallery(order: &Order) -> Result<GalleryId, Failed> {
    let [text] = order.words()?;
    let id: GalleryId = text.parse().map_err(|_| Failed::Misgiven("it takes one gallery's id: product, or g and ten hexadecimal digits as `galleries` lists it".into()))?;
    if followed(order)?.iter().any(|one| one.id == id) { Ok(id) } else { Err(Failed::Because(format!("this hub does not follow a gallery \"{id}\" (GALLERIES)"))) }
}
