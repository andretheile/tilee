//! Signing in to an agent from the page. The agent's own program signs in, in the workspace, and leads its person to its
//! vendor ([`Guide`]).

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_kit::live::Event;
use tilee_kit::{Answer, Own, Time};
use tilee_rules::agents::Agent;
use tilee_rules::said::Sentence;
use tilee_rules::say;
use tilee_rules::sealed::Sealed;
use tilee_rules::text::units;
use tilee_rules::triggers::{Id, LoginCancel, LoginCode, LoginStart};
use tilee_workbench::guided::{Guide, Guided, Step, Stopped};
use tilee_workspaces::{Trigger, Why};

use super::{Access, Notice, Report, conversations};
use crate::{Chat, SignedIn};

pub(crate) type SignIns = Guided<SignIn>;

/// One of them.
pub(crate) struct SignIn;

const URL: usize = 2048;
const USER_CODE: usize = 20;

/// The page of the vendor that the person opens, and the code that they type there if there is one.
#[derive(Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(inline)]
pub(crate) struct Link {
    url: Address,
    user_code: Option<UserCode>,
}

/// An address on the `https` web. Whether it is the vendor's is looked at apart.
#[derive(Clone, Serialize, Deserialize, JsonSchema)]
#[serde(try_from = "String")]
#[schemars(inline)]
struct Address(String);

impl TryFrom<String> for Address {
    type Error = String;

    fn try_from(url: String) -> Result<Self, String> {
        if units(&url) > URL {
            return Err(format!("url may have at most {URL} characters"));
        }
        let is_plain = url.parse::<url::Url>().is_ok_and(|url| url.scheme() == "https" && url.username().is_empty() && url.password().is_none());
        if is_plain { Ok(Self(url)) } else { Err("url must be an https address".to_owned()) }
    }
}

#[derive(Clone, Serialize, Deserialize, JsonSchema)]
#[serde(try_from = "String")]
#[schemars(inline)]
struct UserCode(String);

impl TryFrom<String> for UserCode {
    type Error = String;

    fn try_from(code: String) -> Result<Self, String> {
        let is_code = (1..=USER_CODE).contains(&code.len()) && code.bytes().all(|byte| byte.is_ascii_graphic());
        if is_code { Ok(Self(code)) } else { Err(format!("userCode has 1 to {USER_CODE} printable characters")) }
    }
}

/// Nothing is said beside it: every vendor has its person paste a code.
#[derive(Clone, Serialize, Deserialize, JsonSchema)]
#[schemars(inline)]
pub(crate) struct Question {}

/// One that goes on, so that a page that opens in the middle of it can show it, or cancel it.
#[derive(JsonSchema)]
#[expect(dead_code, reason = "it only says so to the page")]
#[schemars(rename = "LoginGoing", rename_all = "camelCase")]
pub(super) struct Going {
    id: String,
    agent: Agent,
    started_at: Time,
    /// The last one; null before the first.
    step: Option<Step<Link, Question>>,
    /// The last link, also after other steps; null before it.
    link: Option<LinkStep>,
}

#[derive(JsonSchema)]
#[expect(dead_code, reason = "it only says so to the page")]
#[schemars(inline)]
struct LinkStep {
    #[schemars(extend("const" = "link"))]
    step: String,
    #[schemars(flatten)]
    link: Link,
}

/// What a page is told of one: each step, and how it ended.
#[derive(JsonSchema)]
#[expect(dead_code, reason = "it only says so to the page")]
#[schemars(rename = "LoginTold")]
pub(super) struct Told {
    #[schemars(flatten)]
    step: Step<Link, Question>,
    login: String,
    agent: Agent,
}

impl Guide for SignIn {
    const NAME: &'static str = "login";
    const WAKES: Why = Why::SignIn;
    const ID: &'static str = "lg_";
    const CALLED: &'static str = "sign-in";
    const WORKED: &'static str = "signed in";
    const OF: &'static str = "agent";
    const NOT_SHOWN: (&'static str, &'static str) =
        ("link_host_not_allowed", "the link is not the vendor's sign-in page (its host, its path or where it returns to); the sign-in has ended");
    const WRONG_STEP: &'static str = "invalid_body";
    const LINK_STAYS: bool = true;

    type Of = Agent;
    type Link = Link;
    type Question = Question;

    fn start(login: Id, agent: Agent) -> Trigger {
        Trigger::new(LoginStart { login, agent: agent.to_string() })
    }

    fn code(login: Id, code: Sealed) -> Trigger {
        Trigger::new(LoginCode { login, code })
    }

    fn cancel(login: Id) -> Trigger {
        Trigger::new(LoginCancel { login })
    }

    fn shows(agent: &Agent, link: &Link) -> bool {
        agent.signs_in_at(&link.url.0)
    }

    fn says(why: Stopped, agent: &Agent) -> Sentence {
        match why {
            Stopped::Cancelled => say!("login.cancelled"),
            Stopped::Link => say!("login.link_not_allowed", agent = agent.label()),
            Stopped::NotBegun => say!("login.not_started"),
            Stopped::WorkspaceLeft => say!("login.offline"),
            Stopped::TooLong(minutes) => say!("login.timeout", n = minutes),
        }
    }
}

impl Chat {
    /// An agent is signed in, which its runner reports only after this: its time begins, also if it was signed in before, it
    /// answers the chat if it is the only one, and a conversation that waited for that hears of it.
    pub(super) fn is_signed_in(&self, own: &Own<'_>, agent: Agent) -> Answer<()> {
        for conversation in conversations(own)? {
            if own.last_notice(&conversation.to_string(), &[Notice::Auth, Notice::SignedIn])?.as_deref() == Some("auth") {
                self.notice(own, conversation, Notice::SignedIn, say!("chat.signed_in", agent = agent.label()))?;
            }
        }
        let before = Report::of(own)?;
        self.chooses_the_only_one(own, &Report::of(own)?.with_signed_in(agent), &before)?;
        let mut access = Access::of(own, agent)?;
        access.signs_in(own.now());
        self.sets(own, &access)?;
        self.is_news(own, SignedIn { account: own.id().into(), agent, on_page: true });
        self.tell(own, Event::changed("agents"));
        Ok(())
    }
}
