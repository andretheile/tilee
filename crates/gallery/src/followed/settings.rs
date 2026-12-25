//! Which galleries the hub follows. Its operator says that, and nothing that a person, an agent, a workspace or a
//! gallery sends adds one.

use tilee_kit::settings::{Env, Wrong};
use tilee_net::{Url, file_problem};
use tilee_rules::hash::sha256;
use tilee_rules::text;

use crate::ids::GalleryId;

const GALLERIES: &str = "GALLERIES";
const PRODUCT: &str = "PRODUCT_GALLERY_URL";
/// At most this many are followed.
const MOST: usize = 8;

/// A gallery that the hub follows.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Followed {
    /// It stays the same for as long as the address does.
    pub id: GalleryId,
    /// Where its files are, without a `/` at the end. The product's own gallery can be known only from the product.
    pub address: Option<String>,
}

impl Followed {
    /// Where it is, for people. The product's own is part of the product.
    pub fn host(&self) -> Option<String> {
        let address = self.address.as_deref().filter(|_| !self.id.is_product())?;
        Url::parse(address).ok()?.host_str().map(str::to_owned)
    }

    /// Reads `GALLERIES`, a list of https addresses and of `product` for the product's own gallery, and
    /// `PRODUCT_GALLERY_URL`, where that one is served. Without the first the product's own is followed, and with
    /// `none` no gallery is.
    pub fn read_all(env: &Env) -> Result<Vec<Self>, Wrong> {
        let product = env.get(PRODUCT).map(|raw| address(raw, PRODUCT)).transpose()?;
        let mut names: Vec<_> = env.list(GALLERIES).collect();
        if let [only] = names[..]
            && only.eq_ignore_ascii_case("none")
        {
            return Ok(Vec::new());
        }
        if names.is_empty() {
            names.push(GalleryId::PRODUCT);
        }
        let mut all: Vec<Self> = Vec::new();
        for name in names {
            if name.eq_ignore_ascii_case("none") {
                return Err(Wrong(format!("{GALLERIES}: \"none\" stands alone; it cannot be named beside galleries")));
            }
            let (one, called) = if name.eq_ignore_ascii_case(GalleryId::PRODUCT) {
                (Self { id: GalleryId(GalleryId::PRODUCT.into()), address: product.clone() }, GalleryId::PRODUCT.to_owned())
            } else {
                let address = address(name, GALLERIES)?;
                if product.as_ref() == Some(&address) {
                    return Err(Wrong(format!("{GALLERIES}: {address} is the product's own gallery ({PRODUCT}); name it as product")));
                }
                (Self { id: GalleryId(format!("g{}", &sha256(&address)[..10])), address: Some(address.clone()) }, address)
            };
            if all.iter().any(|other| other.id == one.id) {
                return Err(Wrong(format!("{GALLERIES} names {called} twice")));
            }
            all.push(one);
        }
        if all.len() > MOST {
            return Err(Wrong(format!("{GALLERIES} names {} galleries; a hub follows at most {MOST}, the product's own counted", all.len())));
        }
        Ok(all)
    }
}

/// An address as the hub writes it, from which a gallery's id is made.
fn address(raw: &str, setting: &str) -> Result<String, Wrong> {
    let shown = text::first_units(raw, 200);
    let url = Url::parse(raw).map_err(|_| Wrong(format!("{setting}: \"{shown}\" is not an address; a gallery is an https address such as https://ideas.example.org/gallery")))?;
    if let Some(problem) = file_problem(&url) {
        return Err(Wrong(format!("{setting}: \"{shown}\" cannot be a gallery: {problem}")));
    }
    Ok(format!("{}{}", url.origin().ascii_serialization(), url.path().trim_end_matches('/')))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(galleries: &str, product: &str) -> Result<Vec<Followed>, String> {
        let env: Env = [(GALLERIES, galleries), (PRODUCT, product)].into_iter().collect();
        Followed::read_all(&env).map_err(|Wrong(why)| why)
    }

    fn ids(galleries: &str) -> Vec<String> {
        read(galleries, "").unwrap().iter().map(|one| one.id.to_string()).collect()
    }

    #[test]
    fn the_products_own_is_followed_unless_the_operator_says_something_else() {
        let own = |address: Option<&str>| vec![Followed { id: "product".parse().unwrap(), address: address.map(str::to_owned) }];
        assert_eq!(read("", ""), Ok(own(None)));
        assert_eq!(read("Product", "https://ideas.tilee.example/gallery//"), Ok(own(Some("https://ideas.tilee.example/gallery"))));
        assert_eq!(read(" none ", "https://ideas.tilee.example"), Ok(vec![]));
    }

    #[test]
    fn a_gallery_keeps_its_id_while_it_keeps_its_address() {
        let ways = ["https://ideas.example.org/a", "https://IDEAS.example.org:443/a/", "https://ideas.example.org/b/../a"];
        // Marks that administrators set are kept under it, so how it is made never changes.
        let id = format!("g{}", &sha256("https://ideas.example.org/a")[..10]);
        assert!(ways.iter().all(|way| ids(way) == [id.as_str()]));
        assert_eq!(ids("https://ideas.example.org:8443/a, product").len(), 2);
        assert_ne!(ids("https://ideas.example.org:8443/a"), [id]);
    }

    #[test]
    fn says_what_is_wrong_with_the_settings() {
        for (galleries, product, why) in [
            ("ideas", "", "GALLERIES: \"ideas\" is not an address; a gallery is an https address such as https://ideas.example.org/gallery"),
            ("http://a.example", "", "GALLERIES: \"http://a.example\" cannot be a gallery: it must be an https address"),
            ("https://me@a.example", "", "GALLERIES: \"https://me@a.example\" cannot be a gallery: it may not carry a name or a password"),
            ("", "https://a.example?x=1", "PRODUCT_GALLERY_URL: \"https://a.example?x=1\" cannot be a gallery: it may not have a query or a fragment"),
            ("none, product", "", "GALLERIES: \"none\" stands alone; it cannot be named beside galleries"),
            ("product,product", "", "GALLERIES names product twice"),
            ("https://a.example,https://a.example/", "", "GALLERIES names https://a.example twice"),
            ("https://a.example", "https://a.example/", "GALLERIES: https://a.example is the product's own gallery (PRODUCT_GALLERY_URL); name it as product"),
        ] {
            assert_eq!(read(galleries, product), Err(why.to_owned()));
        }
        let nine = (0..9).map(|n| format!("https://{n}.example")).collect::<Vec<_>>().join(",");
        assert_eq!(read(&nine, ""), Err("GALLERIES names 9 galleries; a hub follows at most 8, the product's own counted".to_owned()));
    }
}
