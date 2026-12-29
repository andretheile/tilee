//! A sign-in at the page. The CLI's own runs in a terminal without a browser. The person gets the link that it shows, and a
//! code to type in there; or the code that they bring back is typed into the terminal and forgotten. For a CLI that works
//! with keys they paste one, which goes where it has them.
//!
//! Nothing else that the CLI prints is passed on or logged, and no link that leads to anybody but its vendor.

use std::time::Duration;

use serde_json::json;
use tilee_net::Url;
use tilee_rules::agents::Agent;
use tilee_rules::said::Sentence;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::unix::pipe::Sender;
use tokio::time::{Instant, sleep, sleep_until, timeout};

use super::Agents;
use super::cli::{By, Call, InTerminal, SignIn, of};
use super::screen::Screen;
use crate::guided::{Guide, Moment, Over, Way};
use crate::said::say;
use crate::users::{Running, User, last_of};

/// A CLI that has shown no link by then does something else than it is expected to.
const TO_LINK: Duration = Duration::from_secs(90);
/// Between a code and Enter: a CLI reads what comes at once as pasted, and would not go on.
const BEFORE_ENTER: Duration = Duration::from_millis(300);
/// So much of why no terminal could be had is kept.
const WHY: usize = 1000;

pub static SIGNING_IN: Way = Way {
    name: "login",
    says: |moment| match moment {
        Moment::Busy => say!("login.busy"),
        Moment::Ending | Moment::Interrupted => say!("login.restarting"),
        Moment::NotThere => say!("login.no_such_sign_in"),
        Moment::NotAsked => say!("login.not_waiting"),
        Moment::Again(reason) => say!("login.code_again", reason = reason),
        Moment::LastTry(reason, n) => say!("login.code_exhausted", reason = reason, n = n),
        Moment::Cancelled => say!("login.stopped_cancelled"),
        Moment::TooLong(n) => say!("login.time_limit_minutes", n = n),
    },
};

/// How far it has come.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Step {
    Started,
    /// The person has the link.
    Shown,
    /// They were asked for the code.
    Asked,
    /// It is typed in.
    Typed,
    /// The CLI says that it worked.
    Worked,
}

/// Between the CLI's screen and the person.
struct Talk<'a> {
    agent: Agent,
    how: &'static InTerminal,
    guide: &'a mut Guide,
    screen: Screen,
    step: Step,
    /// How many of the questions that come before are answered.
    answered: usize,
}

impl Agents {
    /// Leads a person through the sign-in of an agent.
    pub(super) async fn sign_in(&self, agent: Agent, guide: &mut Guide) -> Over {
        let over = match &of(agent).sign_in {
            SignIn::Terminal(how) => self.sign_in_by(agent, how, guide).await,
            SignIn::Key(keeps) => self.take_key(agent, keeps, guide).await,
            SignIn::None => Over::no("not-confirmed", or_in_a_terminal(agent, say!("login.not_confirmed", agent = agent.label()))),
        };
        if over.ok {
            self.times().new_login(agent);
            self.changed();
        } else {
            // It may have lost the login that it had.
            let this = self.clone();
            tokio::spawn(async move { this.look(agent).await });
        }
        over
    }

    /// Asks for the key of a provider. Whether that provider takes it shows when it is first asked for something.
    async fn take_key(&self, agent: Agent, keeps: &Call, guide: &mut Guide) -> Over {
        guide.ask(None);
        let pasted = match guide.hears().await {
            Ok(pasted) => pasted,
            Err(over) => return over,
        };
        let (cli, name) = (of(agent), agent.label());
        let keeping = self.0.users.run(User::Agent(agent), self.command(cli, keeps.program, keeps.args), pasted.into_bytes());
        let kept = timeout(keeps.within, keeping).await.is_ok_and(|said| said.is_ok_and(|said| said.exit == 0));
        if kept && self.is_confirmed(agent).await != Some(false) {
            return Over { ok: true, reason: "signed-in", said: say!("login.signed_in", agent = name) };
        }
        Over::no("key-not-kept", say!("login.key_not_kept", agent = name))
    }

    async fn sign_in_by(&self, agent: Agent, how: &'static InTerminal, guide: &mut Guide) -> Over {
        let (cli, name) = (of(agent), agent.label());
        let mut command = self.command(cli, cli.program, how.args);
        for browser in ["DISPLAY", "WAYLAND_DISPLAY"] {
            command.env.remove(browser);
        }
        let terminal = [("TERM", "xterm-256color"), ("COLUMNS", "1000"), ("LINES", "50"), ("NO_OPEN_BROWSER", "1")];
        command.env.extend(terminal.iter().chain(how.env).map(|&(name, value)| (name.to_owned(), value.to_owned())));
        let no_terminal = |why: String| Over::no("terminal-failed", or_in_a_terminal(agent, say!("login.terminal_failed", error = why)));
        let Running { mut input, mut out, errors, mut program } = match self.0.users.start_in_terminal(User::Agent(agent), command).await {
            Ok(running) => running,
            Err(refusal) => return no_terminal(refusal.to_string()),
        };

        let mut talk = Talk { agent, how, guide, screen: Screen::default(), step: Step::Started, answered: 0 };
        let by = Instant::now() + TO_LINK;
        let mut ends = None;
        let mut piece = [0; 4096];
        loop {
            let over = tokio::select! {
                got = out.read(&mut piece) => match got {
                    Ok(got @ 1..) => {
                        talk.screen.takes(&piece[..got]);
                        talk.go_on(&mut input, &mut ends).await
                    }
                    _ => break,
                },
                heard = talk.guide.hears() => match heard {
                    Ok(code) => {
                        talk.type_in(&code, &mut input).await;
                        None
                    }
                    Err(over) => Some(over),
                },
                () = sleep_until(by), if talk.step == Step::Started => Some(Over::no("no-link", or_in_a_terminal(agent, say!("login.no_link", agent = name)))),
                () = sleep_until(ends.unwrap_or(by)), if ends.is_some() => break,
            };
            if let Some(over) = over {
                // The CLI ends with its terminal.
                return over;
            }
        }
        let step = talk.step;
        // One that said that it worked may stay, and is ended then.
        let ended = if ends.is_some_and(|ends| ends <= Instant::now()) { program.stop().await } else { program.end().await };
        let why = String::from_utf8_lossy(&last_of(errors, WHY).await).trim().to_owned();
        let exit = match ended {
            Ok(exit) if why.is_empty() => exit,
            Ok(_) => return no_terminal(why),
            Err(refusal) => return no_terminal(refusal.to_string()),
        };
        let is_well = exit == 0 && step > Step::Started;
        // How its login is now decides, where that can be told.
        if (is_well || step == Step::Worked) && self.is_confirmed(agent).await.unwrap_or(is_well) {
            return Over { ok: true, reason: "signed-in", said: say!("login.signed_in", agent = name) };
        }
        if step == Step::Worked {
            return Over::no("cli-failed", say!("login.not_confirmed_after", agent = name));
        }
        let how_it_ended = if (0..=128).contains(&exit) { say!("login.cli_exit", agent = name, code = exit.to_string()) } else { say!("login.cli_stopped", agent = name) };
        Over::no("cli-failed", Sentence::joined([Some(how_it_ended), how.hint.map(|hint| hint())].into_iter().flatten()))
    }

    /// Whether it is signed in now, if that can be told. A CLI that has a list of models has to give that too: there may be a
    /// login that its vendor does not take.
    async fn is_confirmed(&self, agent: Agent) -> Option<bool> {
        let is_signed_in = self.look(agent).await;
        match &of(agent).models {
            Some((asks, reads)) if is_signed_in == Some(true) => Some(self.ask(of(agent), asks).await.is_ok_and(|said| reads(&said).is_some())),
            _ => is_signed_in,
        }
    }
}

impl Talk<'_> {
    /// Does what the screen asks for now. An end when it cannot go on; `ends` is set once the CLI may be ended.
    async fn go_on(&mut self, input: &mut Sender, ends: &mut Option<Instant>) -> Option<Over> {
        let questions = self.how.before.iter().enumerate().skip(self.answered);
        if let Some((n, (_, answer))) = questions.into_iter().find(|(_, (asks, _))| asks(self.screen.text())) {
            // The next one counts only when it comes after this.
            self.answered = n + 1;
            self.screen.clear();
            let _ = input.write_all(answer.as_bytes()).await;
        }
        if self.step == Step::Started
            && let Some(over) = self.look_for_the_link()
        {
            return Some(over);
        }
        if let By::Code { asks, refuses } = self.how.by {
            if self.step == Step::Shown && asks(self.screen.text()) {
                self.guide.ask(None);
                self.step = Step::Asked;
            }
            if self.step == Step::Typed && refuses(self.screen.text()) {
                return Some(Over::no("code-refused", say!("login.code_refused", agent = self.agent.label())));
            }
        }
        let last = if matches!(self.how.by, By::Code { .. }) { Step::Typed } else { Step::Shown };
        if let Some((worked, stays)) = self.how.worked
            && self.step == last
            && worked(self.screen.text())
        {
            self.step = Step::Worked;
            *ends = Some(Instant::now() + stays);
            let _ = input.write_all(self.how.then.unwrap_or_default().as_bytes()).await;
        }
        None
    }

    fn look_for_the_link(&mut self) -> Option<Over> {
        let name = self.agent.label();
        let is_page = |url: &Url| self.how.page.iter().any(|page| url.path().trim_end_matches('/').ends_with(page));
        for link in self.screen.addresses().filter_map(|link| Url::parse(link).ok()).filter(is_page) {
            if !link.host_str().is_some_and(|host| self.agent.sign_in_hosts().contains(&host)) {
                return Some(Over::no("host-not-allowed", or_in_a_terminal(self.agent, say!("login.host_not_allowed", agent = name))));
            }
            if !self.agent.signs_in_at(link.as_str()) {
                continue;
            }
            let code = match self.how.by {
                // The line with it comes after the link.
                By::Device(code) => Some(code(self.screen.text())?),
                By::Code { .. } | By::Consent => None,
            };
            self.guide.show(json!({ "step": "link", "url": link.as_str(), "userCode": code }));
            self.step = Step::Shown;
            return None;
        }
        // It asks for the code of a page that cannot be shown.
        let is_asked = matches!(self.how.by, By::Code { asks, .. } if asks(self.screen.text()));
        is_asked.then(|| Over::no("no-link", or_in_a_terminal(self.agent, say!("login.no_shown_link", agent = name))))
    }

    async fn type_in(&mut self, code: &str, input: &mut Sender) {
        self.screen.clear();
        self.step = Step::Typed;
        let _ = input.write_all(code.as_bytes()).await;
        sleep(BEFORE_ENTER).await;
        let _ = input.write_all(b"\r").await;
    }
}

/// What the person can do instead.
fn or_in_a_terminal(agent: Agent, why: Sentence) -> Sentence {
    Sentence::joined([why, say!("login.in_terminal", user = User::Agent(agent).name())])
}
