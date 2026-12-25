//! `library`: what people offered, the starters, and what the galleries have that this hub follows.

use tilee_kit::{Commands, Failed, Order, moment};
use tilee_rules::Language;
use tilee_rules::text::visible;

use super::{count, left_out, lifts, mark, marks, or, script, takes_down, wrong};
use crate::Starters;
use crate::followed::{Followed, Kept, Kind};
use crate::ids::Id;
use crate::library::Offers;
use crate::takedowns::Subject;

pub fn commands() -> Commands {
    Commands::new()
        .at(
            "library list",
            "List the library: every entry people offered, every starter of the gallery and every idea of the galleries this hub follows, with its id, version, who \
             offered it and how often it was taken; removed entries, hidden starters and ideas, and ideas that failed are marked.",
            list,
        )
        .at(
            "library remove <id>",
            "Remove an entry (le_...), or hide a starter (st_<name>), an idea of a gallery (gi_<gallery>_<name>) or a project of one (gj_<gallery>_<project>), at \
             once, for every account; copies already taken stay. What is hidden stays hidden across updates and fetches.",
            remove,
        )
        .at("library restore <id>", "Bring back what was removed or hidden.", restore)
}

async fn list(order: Order) -> Result<(), Failed> {
    let [] = order.words()?;
    let starters = starters(&order)?;
    let followed = Followed::read_all(&order.env).map_err(wrong)?;
    let lines = order.kit.look_at_all(move |all| {
        let (library, kept) = (Offers::of(all), Kept::of(all));
        let (offers, about) = (library.records()?, library.starters()?);
        let mut lines = vec![format!("{} of people, {} starters:", count(offers.len(), "entry", "entries"), starters.iter().count())];
        for offer in offers {
            let (id, version, title, owner, handle, taken) = (offer.id, offer.version, offer.title, offer.owner, offer.handle, offer.taken);
            let marks = marks([offer.removed.map(|at| format!("REMOVED {}", moment(Some(&at)))), script(offer.has_script, &offer.contacts)]);
            lines.push(format!("  {id}  v{version}  \"{title}\" by {owner} ({handle}), offered {}, taken {taken}{marks}", moment(Some(&offer.at))));
        }
        for starter in starters.iter() {
            let about = about.get(&**starter.name()).copied().unwrap_or_default();
            let (id, version, title) = (starter.id(), starter.version(), starter.title(Language::En));
            lines.push(format!("  {id}  v{version}  \"{title}\" (starter), taken {}{}", about.taken, marks([mark(about.hidden, "HIDDEN")])));
        }
        for idea in kept.ideas(&followed)? {
            let project = idea.project.as_deref().unwrap_or_default();
            let marks = marks([
                mark(idea.hidden, "HIDDEN"),
                idea.left_out.map(|why| format!("LEFT OUT: {}", left_out(why, project))),
                idea.project.as_ref().map(|project| format!("project {project}")),
                script(idea.has_script, &idea.contacts),
            ]);
            let by = idea.card.credit.map(|credit| format!(" by {}", serde_json::Value::from(credit))).unwrap_or_default();
            let (id, gallery, version, source, title) = (Kind::Idea.id(&idea.gallery, &idea.name), idea.gallery, idea.version, idea.source, idea.card.words.en.title);
            lines.push(format!("  {id}  v{version}  \"{title}\"{by} (gallery {gallery}, {source}), taken {}{marks}", idea.taken));
        }
        let failed = |beside_listed| if beside_listed { "FAILED, an earlier version stays listed" } else { "FAILED" };
        for one in kept.not_taken(Kind::Idea, &followed)? {
            let marks = marks([mark(one.hidden, "HIDDEN"), mark(true, failed(one.beside_listed))]);
            let (id, gallery, version, title, source) = (one.id(), one.gallery, one.version, one.title, one.source);
            lines.push(format!("  {id}  v{version}  \"{title}\" (gallery {gallery}, {source}){marks}"));
        }
        for project in kept.projects(&followed)? {
            let marks = marks([mark(project.hidden, "HIDDEN, with every idea that names it"), Some(format!("named by {}", or(&project.ideas, ", ", "no idea")))]);
            let (id, gallery, version, source, about) = (Kind::Project.id(&project.gallery, &project.name), project.gallery, project.version, project.source, project.about);
            let (package, hosts) = (about.package, or(&about.hosts, " ", "none"));
            lines.push(format!("  {id}  v{version}  package {package}, hosts {hosts} (gallery {gallery}, {source}){marks}"));
        }
        for one in kept.not_taken(Kind::Project, &followed)? {
            let (id, gallery, version, source) = (one.id(), one.gallery, one.version, one.source);
            lines.push(format!("  {id}  v{version}  (gallery {gallery}, {source}){}", marks([mark(true, failed(one.beside_listed))])));
        }
        Ok(lines)
    });
    lines.await?.iter().for_each(|line| order.out(visible(line)));
    Ok(())
}

async fn remove(order: Order) -> Result<(), Failed> {
    let id = known(&order).await?;
    takes_down(&order, Subject::Shown(id.clone())).await?;
    order.say(match id {
        Id::Offer(_) => format!("Removed {id}: it is gone from the library for every account now. Copies people took stay with them."),
        Id::Starter(_) => format!("Hid {id}: it is gone from the library for every account now. Copies people took stay with them."),
        Id::Idea(..) => format!("Hid {id}: it is gone from the gallery for every account now, and stays hidden across fetches and updates. Copies people took stay with them."),
        Id::Project(..) => format!(
            "Hid {id}: it and every idea of its gallery that names it are gone from the gallery for every account now, and stay hidden across fetches and updates. \
             Copies and projects people took stay with them."
        ),
    });
    Ok(())
}

async fn restore(order: Order) -> Result<(), Failed> {
    let id = known(&order).await?;
    lifts(&order, Subject::Shown(id.clone())).await?;
    order.say(match id {
        Id::Offer(_) | Id::Starter(_) => format!("Brought back {id}: every account sees it in the library again."),
        Id::Idea(..) => format!("Brought back {id}: every account sees it again while its gallery lists it."),
        Id::Project(..) => format!("Brought back {id}: every account sees the ideas that name it again while its gallery lists them."),
    });
    Ok(())
}

/// The id that was given, of something that is there.
async fn known(order: &Order) -> Result<Id, Failed> {
    let [text] = order.words()?;
    let id: Id = text.parse().map_err(|_| {
        Failed::Because(format!(
            "\"{text}\" is no id of the library: an entry is le_ and 12 characters, a starter st_<name>, an idea of a gallery gi_<gallery>_<name>, a project of a \
             gallery gj_<gallery>_<project>"
        ))
    })?;
    let (of, starters) = (id.clone(), starters(order)?);
    let is_there = order.kit.look_at_all(move |all| {
        Ok(match &of {
            Id::Offer(id) => Offers::of(all).has(id)?,
            Id::Starter(name) => starters.get(name).is_some(),
            Id::Idea(gallery, name) => Kept::of(all).has(Kind::Idea, gallery, name)?,
            Id::Project(gallery, name) => Kept::of(all).has(Kind::Project, gallery, name)?,
        })
    });
    if is_there.await? {
        return Ok(id);
    }
    Err(Failed::Because(match id {
        Id::Offer(_) => format!("there is no entry \"{id}\""),
        Id::Starter(_) => format!("there is no starter \"{id}\""),
        Id::Idea(..) => format!("this hub has no idea \"{id}\""),
        Id::Project(..) => format!("this hub has no project \"{id}\" of a gallery"),
    }))
}

/// The starters that come with the product.
fn starters(order: &Order) -> Result<Starters, Failed> {
    let folder = crate::folder(&order.env).map_err(wrong)?;
    Ok(Starters::read(&folder, &order.kit.settings.name))
}
