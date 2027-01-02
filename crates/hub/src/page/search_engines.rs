//! What search engines may show of the hub itself: the page on which a visitor arrives, what Tilee is, the gallery, how to
//! have a Tilee of one's own, and the help.
//!
//! They may where the operator says so (`SEARCH_ENGINES`) and anybody may make an account, and only as somebody gets these
//! pages who is not signed in. All else stays out: boards, public links, the operator's texts, links that work once. Whether
//! a person's page is found is for its owner to say, and has nothing to do with this.

use tilee_kit::settings::{Env, Origin, Settings, Wrong};

use super::{escaped, replace};

/// Where a search engine learns which pages there are.
pub(super) const SITEMAP: &str = "/sitemap.xml";

/// What `/link-picture.png` shows (`e2e/films/link-picture.ts` draws it), for whoever does not see it.
const PICTURE: &str = "Personal apps you can change until they fit. Below, a tile named Daycare says who collects a child on each day of a week, and that Thursday needs Grandma.";

/// The parts of the help, each at `/help/<part>`. Any other address below the help shows the short help, and is not found.
/// `docs/test-vectors/help-pages.json` has them too, by which the page is held to the same.
const HELP: [&str; 16] = [
    "tiles",
    "gallery",
    "arranging",
    "folders",
    "look",
    "wall",
    "chats",
    "now",
    "notices",
    "agent",
    "own-computer",
    "sharing",
    "who-reads-what",
    "account",
    "keyboard",
    "more-help",
];

/// Leave to show the hub's own pages.
pub(super) struct Leave {
    /// What this Tilee is called.
    name: String,
    origin: Origin,
}

/// One of the hub's own pages, as a search engine or the preview of a link shows it.
pub(super) struct OwnPage<'a> {
    hub: &'a Leave,
    /// The one path that counts, of the several that lead to it.
    path: String,
    title: String,
    /// None where the page's own text says it better.
    description: Option<String>,
}

impl Leave {
    /// None on a server whose pages are not to be found. Without boards it has none of these.
    pub fn read(env: &Env, settings: &Settings) -> Result<Option<Self>, Wrong> {
        let is_given = !settings.is_local() && settings.boards && env.switch("SEARCH_ENGINES", false)? && tilee_entry::takes_anybody(env)?;
        Ok(is_given.then(|| Self { name: settings.name.clone(), origin: settings.origin.clone() }))
    }

    /// The address of each page that may be found.
    fn addresses(&self) -> impl Iterator<Item = String> {
        let parts = HELP.iter().map(|part| format!("/help/{part}"));
        ["/", "/about", "/gallery", "/selfhost", "/help"].into_iter().map(str::to_owned).chain(parts).map(|path| format!("{}{path}", self.origin.as_str()))
    }

    /// `/robots.txt`. It keeps nobody from anything: a search engine that may not read a page would not learn from it that
    /// it is to stay out either.
    pub fn robots(&self) -> String {
        format!("User-agent: *\nAllow: /\n\nSitemap: {}{SITEMAP}\n", self.origin.as_str())
    }

    /// The list of those pages, for `/sitemap.xml`.
    pub fn sitemap(&self) -> String {
        let pages: String = self.addresses().map(|address| format!("  <url><loc>{}</loc></url>\n", escaped(&address))).collect();
        format!("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n{pages}</urlset>\n")
    }

    /// The page at `path`, if there is one to be found.
    pub fn page(&self, path: &str) -> Option<OwnPage<'_>> {
        // The help's address in German is the same page.
        let path = match path.strip_prefix("/hilfe") {
            Some(rest) if rest.is_empty() || rest.starts_with('/') => format!("/help{rest}"),
            _ => path.to_owned(),
        };
        let path = path.strip_suffix('/').filter(|path| !path.is_empty()).unwrap_or(&path);
        let name = &self.name;
        let (title, description) = match path {
            "/" => (
                format!("{name} · Personal apps you can change until they fit"),
                Some(format!(
                    "A board of personal apps, such as a shopping list, a chore plan or who takes the child to daycare. Your own AI builds and changes them, {name} runs them, and the people you share them with need no AI."
                )),
            ),
            "/about" => (
                format!("What is {name}?"),
                Some(format!(
                    "A board of personal apps that an AI builds: the one you already have, or an open model on your own PC, in your home network also without internet. You share single apps with the people you choose. Changes can be undone, and the apps are kept apart from each other. {name} is free and open source."
                )),
            ),
            "/gallery" => (
                format!("Gallery · {name}"),
                Some("Apps to try without an account: shopping list, chores, budget, calendar, birthdays, shared costs and more. Each one shows made-up data.".to_owned()),
            ),
            "/selfhost" => (
                format!("A Tilee of your own · {name}"),
                Some("Run it on a computer at home, for your family: Tilee Server for Mac, Windows and Linux, how it goes, and the one command for a terminal.".to_owned()),
            ),
            "/help" => (format!("Help · {name}"), Some(format!("How {name} works: tiles and the gallery, your day and the chats, sharing with others, and your account."))),
            _ if path.strip_prefix("/help/").is_some_and(|part| HELP.contains(&part)) => (format!("Help · {name}"), None),
            _ => return None,
        };
        Some(OwnPage { hub: self, path: path.to_owned(), title, description })
    }
}

impl OwnPage<'_> {
    /// The document of the page with its title and what it is about, its one address, what a link to it shows in a chat, and
    /// a few words for whoever reads it without running the page's code.
    pub fn written_into(&self, html: &str) -> String {
        let Self { hub, path, title, description } = self;
        let (title, origin) = (escaped(title), escaped(hub.origin.as_str()));
        let description = description.as_deref().map(escaped);
        let mut head = vec![format!("<title>{title}</title>"), format!(r#"<link rel="canonical" href="{origin}{path}" />"#)];
        if let Some(description) = &description {
            head.push(format!(r#"<meta name="description" content="{description}" />"#));
            head.push(format!(r#"<meta property="og:description" content="{description}" />"#));
        }
        head.extend([
            r#"<meta property="og:type" content="website" />"#.to_owned(),
            format!(r#"<meta property="og:site_name" content="{}" />"#, escaped(&hub.name)),
            format!(r#"<meta property="og:title" content="{title}" />"#),
            format!(r#"<meta property="og:url" content="{origin}{path}" />"#),
        ]);
        // The picture has Tilee's name in it, so a server with a name of its own shows the icon.
        head.extend(if hub.name == "Tilee" {
            vec![
                format!(r#"<meta property="og:image" content="{origin}/link-picture.png" />"#),
                r#"<meta property="og:image:width" content="1200" />"#.to_owned(),
                r#"<meta property="og:image:height" content="630" />"#.to_owned(),
                format!(r#"<meta property="og:image:alt" content="{PICTURE}" />"#),
                r#"<meta name="twitter:card" content="summary_large_image" />"#.to_owned(),
            ]
        } else {
            vec![format!(r#"<meta property="og:image" content="{origin}/icon-512.png" />"#), r#"<meta name="twitter:card" content="summary" />"#.to_owned()]
        });
        let about = description.map(|description| format!("<p>{description}</p>")).unwrap_or_default();
        let words = format!(r#"<noscript><h1>{title}</h1>{about}<p><a href="/gallery">Gallery</a> · <a href="/help">Help</a></p></noscript>"#);
        let html = replace(html, "<title>", "</title>", &head.join("\n    "));
        replace(&html, "<body", ">", &format!("<body>\n    {words}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(settings: &[(&str, &str)]) -> Result<Option<Leave>, String> {
        let env: Env = settings.iter().copied().collect();
        Leave::read(&env, &Settings::read(&env).unwrap()).map_err(|Wrong(why)| why)
    }

    #[test]
    fn only_an_open_server_gives_leave_and_only_when_told_to() {
        let (server, on, open) = (("MODE", "server"), ("SEARCH_ENGINES", "on"), ("REGISTRATION", "open"));
        assert!(read(&[server, on, open]).unwrap().is_some());
        for settings in [&[server, open][..], &[server, on], &[server, on, ("REGISTRATION", "closed")], &[on, open]] {
            assert!(read(settings).unwrap().is_none(), "{settings:?}");
        }
        assert_eq!(read(&[server, ("SEARCH_ENGINES", "yes")]).err().unwrap(), "SEARCH_ENGINES must be \"on\" or \"off\", got \"yes\"");
    }

    #[test]
    fn a_page_counts_at_one_address_and_the_rest_is_none() {
        let hub = read(&[("MODE", "server"), ("SEARCH_ENGINES", "on"), ("REGISTRATION", "open")]).unwrap().unwrap();
        let path = |path: &str| hub.page(path).map(|page| page.path);
        for (at, counts) in [("/", "/"), ("/gallery/", "/gallery"), ("/hilfe", "/help"), ("/hilfe/", "/help"), ("/hilfe/tiles/", "/help/tiles")] {
            assert_eq!(path(at).as_deref(), Some(counts), "{at}");
        }
        for at in ["", "/help/none", "/help/tiles/more", "/hilfen", "/gallery/none", "//gallery", "/Gallery", "/selfhost/none", "/privacy", "/explore"] {
            assert_eq!(path(at), None, "{at}");
        }
        for address in hub.addresses() {
            let at = address.strip_prefix(hub.origin.as_str()).unwrap();
            assert_eq!(path(at).as_deref(), Some(at));
        }
        let pages: serde_json::Value = serde_json::from_str(include_str!("../../../../docs/test-vectors/help-pages.json")).unwrap();
        assert_eq!(serde_json::json!(HELP), pages["pages"]);
    }
}
