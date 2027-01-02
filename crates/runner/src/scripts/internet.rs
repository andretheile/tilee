//! Whether this computer reaches the internet. It is asked once a script has failed: at home without a connection every
//! script fails then, and none of their services is the reason.

use std::time::Duration;

use futures_util::future::select_ok;
use tilee_net::Net;
use tilee_rules::text::last_units;
use tokio::time::timeout;

use super::schedule::{Came, Ran};
use crate::said::say;

/// Tilee asks both for other things, too, and hardly both are away at once. Nothing is sent to either.
const PLACES: [&str; 2] = ["cdn.jsdelivr.net", "github.com"];
/// Without a connection it can take long until a name is not found.
const PATIENCE: Duration = Duration::from_secs(5);
/// So much of what the script said goes with it. The hub cuts a longer message, and then it has no code any more.
const WORDS: usize = 300;

/// By default it is taken as there.
#[derive(Default)]
pub struct Internet(Option<Net>);

impl Internet {
    /// With a proxy in the environment of the programs nobody here knows what they reach: it is taken as there then.
    pub fn of(net: Net, environment: impl IntoIterator<Item = impl AsRef<str>>) -> Self {
        let has_proxy = environment.into_iter().any(|name| ["https_proxy", "http_proxy", "all_proxy"].contains(&name.as_ref().to_ascii_lowercase().as_str()));
        Self((!has_proxy).then_some(net))
    }

    async fn is_away(&self) -> bool {
        let Some(net) = &self.0 else { return false };
        let asks = select_ok(PLACES.map(|place| Box::pin(net.open(place, 443))));
        !matches!(timeout(PATIENCE, asks).await, Ok(Ok(_)))
    }

    /// What came of a script, which did not fail by itself when there is no internet.
    pub async fn explains(&self, ran: Ran) -> Ran {
        let Came::Failed(why) = ran.came else { return ran };
        if !self.is_away().await {
            return Ran { came: Came::Failed(why), ..ran };
        }
        let why = if why.said.is_some() { say!("refresh.no_internet", error = why) } else { say!("refresh.no_internet", error = last_units(&why.text, WORDS)) };
        Ran { came: Came::Offline(why), ..ran }
    }
}

#[cfg(test)]
mod tests {
    use tilee_net::{Lookup, Parts};
    use tilee_rules::said::Sentence;
    use tilee_rules::text::units;
    use tokio::net::TcpListener;

    use super::*;

    fn failed(words: &str) -> Ran {
        Ran { came: Came::Failed(Sentence::plain(words)), printed: Some("10:00".into()), missing: Vec::new() }
    }

    #[tokio::test]
    async fn a_script_that_failed_without_internet_is_not_to_blame() {
        let nobody = || Net::new(Parts { lookup: Lookup::new(|_, _| async { Err(std::io::Error::other("no such host")) }), ..Parts::default() }).unwrap();
        let offline = Internet::of(nobody(), ["PATH"]);
        let Ran { came: Came::Offline(why), printed, .. } = offline.explains(failed("fetch failed")).await else { panic!("it was not said") };
        assert_eq!((why.text.as_str(), why.said.unwrap().code.as_str()), ("No internet connection: fetch failed", "refresh.no_internet"));
        assert_eq!(printed.as_deref(), Some("10:00"));
        let Came::Offline(why) = offline.explains(failed(&"long ".repeat(100))).await.came else { panic!("it was not said") };
        assert!(units(&why.text) < 400 && why.said.is_some());
        assert!(matches!(offline.explains(Ran::without(Came::Well)).await.came, Came::Well));

        // One of the two is enough, and whoever goes out through a proxy is taken at the script's word.
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let (out, here) = ("93.184.216.34:443".parse().unwrap(), listener.local_addr().unwrap());
        let lookup = Lookup::new(move |host, _| async move { if host == "github.com" { Ok(vec![out]) } else { Err(std::io::Error::other("no such host")) } });
        let online = Internet::of(Net::new(Parts { lookup, stands: [(out, here)].into(), ..Parts::default() }).unwrap(), ["PATH"]);
        for internet in [online, Internet::of(nobody(), ["PATH", "https_proxy"])] {
            assert!(matches!(internet.explains(failed("fetch failed")).await.came, Came::Failed(why) if why.text == "fetch failed"));
        }
    }
}
