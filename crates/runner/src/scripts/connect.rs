//! Connecting a tile to a service, by a script of its own that the person starts at the page and is led through.
//!
//! The script says a line of JSON for each step: `link` for an address to open, `need-code` when it waits for one line that
//! the person pastes, which it reads from its standard input, and `done` when it is over. The new secrets that it wrote
//! count only when it said that it went well and then ended well: a connection that failed changes nothing.

use std::sync::PoisonError;
use std::time::Duration;

use serde::Deserialize;
use serde_json::{Map, Value, json};
use tilee_net::Url;
use tilee_rules::manifest::Script;
use tilee_rules::names::TileName;
use tilee_rules::said::Sentence;
use tilee_rules::text::{first_units, last_units, trim};
use tokio::io::AsyncReadExt as _;
use tokio::net::unix::pipe::{Receiver, Sender};
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;
use tokio::time::{sleep, timeout};

use super::runs::{NotStarted, Started, errors_of, rest, signal};
use super::{Scripts, declared};
use crate::callers::Does;
use crate::guided::{Guide, NoCode, TRIES};
use crate::hub::Id;
use crate::reports::Kind;
use crate::said::say;
use crate::sealed::Sealed;
use crate::secrets::Given;
use crate::triggers::{Answer, Kinds};
use crate::users::Running;

/// In minutes, for all of it, with the time that the person needs.
const LIMIT: u64 = 10;
/// A longer line is no step.
const LINE_MAX: usize = 16 * 1024;
const ADDRESS_MAX: usize = 4096;
const NOTE_MAX: usize = 300;
const LABEL_MAX: usize = 120;
const MESSAGE_MAX: usize = 500;
/// What it said last is there soon after its end.
const LAST_LINES: Duration = Duration::from_secs(1);

/// A connection that is made now.
pub struct Connecting {
    id: Id,
    /// Closed once its script has ended, whatever is still to be sent of it.
    tell: mpsc::Sender<Told>,
    task: JoinHandle<()>,
}

/// What the person does at the page meanwhile.
enum Told {
    Pasted(Sealed, oneshot::Sender<Answer>),
    Cancel,
}

/// How it ended.
struct Over {
    ok: bool,
    /// For the log.
    reason: &'static str,
    said: Sentence,
}

impl Over {
    fn no(reason: &'static str, said: Sentence) -> Self {
        Self { ok: false, reason, said }
    }
}

impl Scripts {
    pub(super) fn answer_connecting(&self, kinds: &mut Kinds) {
        #[derive(Deserialize)]
        struct Start {
            connect: Id,
            widget: TileName,
        }
        #[derive(Deserialize)]
        struct Code {
            connect: Id,
            #[serde(flatten)]
            code: Sealed,
        }
        #[derive(Deserialize)]
        struct Cancel {
            connect: Id,
        }
        let this = self.clone();
        kinds.add("connect-start", move |Start { connect, widget }: Start| {
            this.connect(connect, widget);
            std::future::ready(Answer::yes())
        });
        let this = self.clone();
        kinds.add("connect-code", move |Code { connect, code }: Code| {
            let tell = this.told_of(&connect);
            async move {
                let (answer, heard) = oneshot::channel();
                let gone = || Answer::no(say!("connect.no_such_connection"));
                let Some(tell) = tell else { return gone() };
                let _ = tell.send(Told::Pasted(code, answer)).await;
                heard.await.unwrap_or_else(|_| gone())
            }
        });
        let this = self.clone();
        kinds.add("connect-cancel", move |Cancel { connect }: Cancel| {
            let tell = this.told_of(&connect);
            async move {
                let Some(tell) = tell else { return Answer::yes_with(Sentence::plain("the connection had already ended")) };
                let _ = tell.send(Told::Cancel).await;
                tell.closed().await;
                Answer::yes()
            }
        });
    }

    fn told_of(&self, connection: &Id) -> Option<mpsc::Sender<Told>> {
        let connecting = self.0.connecting.lock().unwrap_or_else(PoisonError::into_inner);
        connecting.as_ref().filter(|connecting| connecting.id == *connection && !connecting.tell.is_closed()).map(|connecting| connecting.tell.clone())
    }

    pub(super) fn is_connecting(&self) -> bool {
        self.0.connecting.lock().unwrap_or_else(PoisonError::into_inner).as_ref().is_some_and(|connecting| !connecting.tell.is_closed())
    }

    /// Waits for the end of the one that is made, and until its person knows of it.
    pub(super) async fn end_connecting(&self) {
        let connecting = self.0.connecting.lock().unwrap_or_else(PoisonError::into_inner).take();
        if let Some(Connecting { task, .. }) = connecting {
            let _ = task.await;
        }
    }

    /// Begins to connect a tile. All that comes of it is said in its steps.
    fn connect(&self, id: Id, tile: TileName) {
        let guide = Guide::new("connect", id.clone(), self.0.hub.clone(), self.0.log.clone());
        let mut connecting = self.0.connecting.lock().unwrap_or_else(PoisonError::into_inner);
        let refused = if self.is_ending() {
            Some(say!("connect.workspace_restarting"))
        } else {
            connecting.as_ref().is_some_and(|connecting| !connecting.tell.is_closed()).then(|| say!("connect.busy"))
        };
        if let Some(why) = refused {
            self.0.log.warn("connect.refused", &[("connect", &id), ("widget", &tile), ("reason", &why.text)]);
            tokio::spawn(guide.end(Answer::no(why)));
            return;
        }
        let (tell, told) = mpsc::channel(1);
        let task = tokio::spawn(self.clone().lead(id.clone(), tile, guide, told));
        *connecting = Some(Connecting { id, tell, task });
    }

    async fn lead(self, id: Id, tile: TileName, mut guide: Guide, mut told: mpsc::Receiver<Told>) {
        let log = &self.0.log;
        let over = match declared::connecting(&self.0.starter.repository, &tile).await {
            Ok(script) => {
                log.info("connect.start", &[("connect", &id), ("widget", &tile)]);
                self.run_to_its_end(&id, &tile, &script, &mut guide, &mut told).await
            }
            Err(why) => Over::no("no-script", Sentence::plain(why)),
        };
        drop(told);
        log.info("connect.end", &[("connect", &id), ("widget", &tile), ("ok", &over.ok), ("reason", &over.reason)]);
        if over.ok {
            // So that a page that looks at them now sees the new ones.
            self.0.reports.sent(Kind::Secrets).await;
        }
        guide.end(if over.ok { Answer::yes_with(over.said) } else { Answer::no(over.said) }).await;
    }

    async fn run_to_its_end(&self, id: &Id, tile: &TileName, script: &Script, guide: &mut Guide, told: &mut mpsc::Receiver<Told>) -> Over {
        let too_long = async {
            sleep(Duration::from_secs(LIMIT * 60)).await;
            Over::no("time-limit", say!("connect.time_limit_minutes", n = LIMIT))
        };
        let restarting = async {
            self.ending().await;
            Over::no("runner-stopping", say!("connect.restarting"))
        };
        tokio::pin!(too_long, restarting);
        // A script that runs now ends first.
        let mut no_script = Talk { id, guide, input: None, log: &self.0.log };
        let _turn = tokio::select! {
            turn = self.0.turn.lock() => turn,
            over = no_script.hear_until_over(told) => return over,
            over = &mut too_long => return over,
            over = &mut restarting => return over,
        };
        let Started { running: Running { input, out, errors, mut program }, mut given, caller: _caller } = match self.0.starter.start(tile, Does::Connect, script).await {
            Ok(started) => started,
            Err(why) => return Over::no("could-not-start", not_started(why)),
        };
        let errors = errors_of(errors);
        let (mut talk, mut lines) = (Talk { input: Some(input), ..no_script }, Lines::of(out));
        let mut result = None;
        let exit = loop {
            let over = tokio::select! {
                // What it said before its end is heard before it.
                biased;
                Some(line) = lines.next() => talk.step(&line, &given, &mut result),
                exit = program.end() => break exit,
                Some(asked) = told.recv() => talk.hear(asked),
                over = &mut too_long => Some(over),
                over = &mut restarting => Some(over),
            };
            if let Some(over) = over {
                let _ = program.stop().await;
                return over;
            }
        };
        while let Ok(Some(line)) = timeout(LAST_LINES, lines.next()).await {
            if let Some(over) = talk.step(&line, &given, &mut result) {
                return over;
            }
        }
        let exit = match exit {
            Ok(exit) => exit,
            Err(error) => return Over::no("could-not-start", say!("connect.launch_failed", error = error.to_string())),
        };
        let ok = exit == 0 && matches!(result, Some(Done { ok: true, .. }));
        // What it wrote is known from here on, and taken out of what it says of itself.
        given.keep(ok, tile);
        self.ended(result, exit, &given, &rest(errors).await)
    }

    /// What there is to say of a script that ended by itself.
    fn ended(&self, result: Option<Done>, exit: i32, given: &Given, errors: &[u8]) -> Over {
        let own = |message: &str| Sentence::plain(first_units(&given.taken_out_of(message), MESSAGE_MAX));
        let by_signal = (exit < 0).then(|| signal(exit));
        let code = exit.to_string();
        let said = match (result, by_signal) {
            (Some(Done { ok: true, message }), None) if exit == 0 => {
                return Over { ok: true, reason: "connected", said: message.map_or_else(|| say!("connect.connected"), |message| own(&message)) };
            }
            (Some(Done { ok: false, message: Some(message) }), _) => own(&message),
            (Some(Done { ok: false, .. }), Some(signal)) => say!("connect.failed_signal", signal = signal),
            (Some(Done { ok: false, .. }), None) => say!("connect.failed_exit", code = code),
            (Some(Done { .. }), Some(signal)) => say!("connect.done_but_signal", signal = signal),
            (Some(Done { .. }), None) => say!("connect.done_but_exit", code = code),
            (None, by_signal) => {
                let errors = given.taken_out_of(&String::from_utf8_lossy(errors));
                let lines: Vec<_> = trim(&errors).split('\n').collect();
                let output = lines[lines.len().saturating_sub(3)..].join(" ");
                match (by_signal, last_units(&output, 300)) {
                    (Some(signal), "") => say!("connect.ended_signal", signal = signal),
                    (Some(signal), output) => say!("connect.ended_signal_output", signal = signal, output = output),
                    (None, "") => say!("connect.ended_exit", code = code),
                    (None, output) => say!("connect.ended_exit_output", code = code, output = output),
                }
            }
        };
        Over::no("script-failed", said)
    }
}

fn not_started(why: NotStarted) -> Sentence {
    match why {
        NotStarted::NotExecutable => say!("connect.not_executable"),
        NotStarted::NotFound => say!("connect.not_found"),
        NotStarted::NoFirstLine => say!("connect.no_shebang"),
        NotStarted::Other(why) => say!("connect.launch_failed", error = why),
    }
}

/// What a script said of its end.
struct Done {
    ok: bool,
    message: Option<String>,
}

/// Between the script, once it runs, and the person.
struct Talk<'a> {
    id: &'a Id,
    guide: &'a mut Guide,
    input: Option<Sender>,
    log: &'a tilee_log::Log,
}

impl Talk<'_> {
    async fn hear_until_over(&mut self, told: &mut mpsc::Receiver<Told>) -> Over {
        while let Some(asked) = told.recv().await {
            if let Some(over) = self.hear(asked) {
                return over;
            }
        }
        // The runner forgot it.
        std::future::pending().await
    }

    /// The person did something; an end when that was the end of it.
    fn hear(&mut self, told: Told) -> Option<Over> {
        let (sealed, answer) = match told {
            Told::Pasted(sealed, answer) => (sealed, answer),
            Told::Cancel => return Some(Over::no("cancelled", say!("connect.stopped_cancelled"))),
        };
        let (came, over) = match self.guide.read(&sealed) {
            Ok(line) => {
                if let Some(input) = &self.input {
                    // It is asked for one line at a time, so there is room for it.
                    let _ = input.try_write(format!("{line}\n").as_bytes());
                }
                (Answer::yes(), None)
            }
            Err(NoCode::NotAsked) => (Answer::no(say!("connect.not_waiting")), None),
            Err(NoCode::Unreadable(why)) => {
                self.guide.ask_again();
                (Answer::no(say!("connect.code_again", reason = why)), None)
            }
            Err(NoCode::Over(why)) => (Answer::no(why.clone()), Some(Over::no("code-unreadable", say!("connect.code_exhausted", reason = why, n = TRIES)))),
        };
        let _ = answer.send(came);
        over
    }

    /// The script said a line; an end when it said something that nobody may be shown.
    fn step(&mut self, line: &str, given: &Given, result: &mut Option<Done>) -> Option<Over> {
        // A script may print other things too.
        let step = serde_json::from_str::<Map<String, Value>>(line).ok().filter(|_| result.is_none())?;
        let text = |name: &str| step.get(name).and_then(Value::as_str).map(trim).filter(|text| !text.is_empty());
        let short = |name: &str, most: usize| text(name).map(|text| first_units(&given.taken_out_of(text), most).to_owned());
        match step.get("step").and_then(Value::as_str)? {
            "link" => {
                let address = step.get("url").and_then(Value::as_str).filter(|address| address.len() <= ADDRESS_MAX).and_then(|address| Url::parse(address).ok());
                let address = address.filter(|address| address.scheme() == "https" && address.username().is_empty() && address.password().is_none());
                let Some(address) = address else { return Some(Over::no("not-https", say!("connect.not_https"))) };
                self.log.info("connect.link", &[("connect", self.id), ("host", &address.host_str().unwrap_or_default())]);
                self.guide.show(json!({ "step": "link", "url": address.as_str(), "note": short("note", NOTE_MAX) }));
            }
            "need-code" => self.guide.ask(short("label", LABEL_MAX)),
            "done" => {
                *result = Some(Done { ok: step.get("ok") == Some(&Value::Bool(true)), message: text("message").map(str::to_owned) });
                self.guide.ask_no_more();
                self.input = None;
            }
            _ => {}
        }
        None
    }
}

/// The lines that a script says.
struct Lines {
    says: Receiver,
    /// What was read and not given yet.
    read: Vec<u8>,
    /// It is in the middle of a line that is too long.
    skips: bool,
    is_over: bool,
}

impl Lines {
    fn of(says: Receiver) -> Self {
        Self { says, read: Vec::new(), skips: false, is_over: false }
    }

    /// The next one, or none any more. Nothing is lost of one whose waiting is given up.
    async fn next(&mut self) -> Option<String> {
        loop {
            if let Some(end) = self.read.iter().position(|&byte| byte == b'\n') {
                let line: Vec<u8> = self.read.drain(..=end).collect();
                if !std::mem::take(&mut self.skips) {
                    return Some(String::from_utf8_lossy(&line).into_owned());
                }
                continue;
            }
            if self.is_over {
                let last = std::mem::take(&mut self.read);
                return (!last.is_empty() && !self.skips).then(|| String::from_utf8_lossy(&last).into_owned());
            }
            if self.read.len() > LINE_MAX {
                self.read.clear();
                self.skips = true;
            }
            let mut piece = [0; 4096];
            match self.says.read(&mut piece).await {
                Ok(got @ 1..) => self.read.extend_from_slice(&piece[..got]),
                _ => self.is_over = true,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{Stand, write};
    use super::*;
    use crate::sealed::PublicKey;
    use crate::sealed::tests::seal;

    const STEPS: &str = "/api/workspace/connects/cn_1/steps";

    async fn connecting(script: &str) -> Stand {
        let manifest = json!({ "connect": { "command": "./a.sh", "secrets": ["ID", "TOKEN"] } });
        let stand = Stand::with(&[("mail", manifest, &format!("#!/bin/sh\n{script}\n"))], json!({})).await;
        assert_eq!(start(&stand, "cn_1").await, json!({ "ok": true, "message": "" }));
        stand
    }

    async fn start(stand: &Stand, connect: &str) -> Value {
        stand.asks("connect-start", json!({ "connect": connect, "widget": "mail" })).await
    }

    async fn step(stand: &Stand, step: &str) -> Value {
        stand.sent(STEPS, |sent| sent["step"] == step).await
    }

    async fn paste(stand: &Stand, key: &Value, code: &str) -> Value {
        let key: PublicKey = serde_json::from_value(key.clone()).unwrap();
        let mut carried = seal(code, &key, "board-login-code", "cn_1");
        carried["connect"] = json!("cn_1");
        stand.asks("connect-code", carried).await
    }

    /// The end of a connection whose script is this.
    async fn ends(script: &str) -> (Value, String) {
        let done = step(&connecting(script).await, "done").await;
        (done["ok"].clone(), done["message"].as_str().unwrap().to_owned())
    }

    #[tokio::test]
    async fn a_person_is_led_through_it_and_its_secrets_count_at_the_end() {
        let script = r#"echo 'a word'; echo '{"step":"link","url":"https://x.test/a?b=1","note":" Open it "}'
echo '{"step":"need-code","label":"The code"}'; read code; echo "TOKEN=token-of-$code" >> $BOARD_SECRETS_OUT
echo '{"step":"done","ok":true,"message":"Connected as token-of-4711"}'; echo '{"step":"link","url":"http://late.test"}'; cat > rest"#;
        let stand = connecting(script).await;
        assert_eq!(step(&stand, "link").await, json!({ "step": "link", "url": "https://x.test/a?b=1", "note": "Open it" }));
        let asked = step(&stand, "need-code").await;
        assert_eq!((&asked["label"], stand.scripts.is_busy()), (&json!("The code"), Some("a connection is in progress")));
        assert_eq!(start(&stand, "cn_2").await["ok"], true);
        let busy = stand.sent("/api/workspace/connects/cn_2/steps", |_| true).await;
        assert_eq!(busy["message"], "Another connection is still running in this workspace; finish or cancel it first.");

        let again = paste(&stand, &asked["publicKey"], "two\nlines").await;
        assert_eq!(again["message"], "The code could not be decrypted. Paste it again.");
        let asked = stand.sent(STEPS, |sent| sent["step"] == "need-code" && *sent != asked).await;
        assert_eq!(paste(&stand, &asked["publicKey"], "4711").await, json!({ "ok": true, "message": "" }));
        assert_eq!(step(&stand, "done").await, json!({ "step": "done", "ok": true, "message": "Connected as [secret TOKEN]" }));
        assert_eq!((stand.secrets.values().first_in("token-of-4711").is_some(), stand.workspace.read("widgets/mail/rest")), (true, String::new()));
        assert_eq!(paste(&stand, &asked["publicKey"], "4711").await["message"], "No such connection is waiting for a code.");
        assert_eq!(stand.asks("connect-cancel", json!({ "connect": "cn_1" })).await["message"], "the connection had already ended");
        // Another one can begin at once.
        write(&stand.workspace, "mail", &json!({}), "");
        start(&stand, "cn_3").await;
        assert_eq!(stand.sent("/api/workspace/connects/cn_3/steps", |_| true).await["message"], "Widget \"mail\" has no connect script.");
    }

    #[tokio::test]
    async fn what_a_failed_one_wrote_does_not_count() {
        let stand = connecting(r#"echo "TOKEN=never-kept" > $BOARD_SECRETS_OUT; echo '{"step":"done","ok":true}'; exit 4"#).await;
        let done = step(&stand, "done").await;
        assert_eq!((&done["ok"], &done["message"]), (&json!(false), &json!("The connect script said it was done, but exited with code 4; nothing was stored.")));
        assert_eq!(stand.secrets.values().first_in("never-kept"), None);
    }

    #[tokio::test]
    async fn how_it_ended_is_said() {
        let said = |ok: bool, message: &str| (json!(ok), message.to_owned());
        let (well, not_well, not_https, killed, output) = tokio::join!(
            ends(r#"printf '{"step":"done","ok":true}'"#),
            ends(r#"echo '{"step":"done","ok":false,"message":"It said no"}'; exit 1"#),
            ends(r#"echo '{"step":"link","url":"https://user@x.test"}'; sleep 60"#),
            ends("kill -9 $$"),
            ends("echo 'one\ntwo\nthree\nfour' >&2; exit 2"),
        );
        assert_eq!(well, said(true, "Connected."));
        assert_eq!(not_well, said(false, "It said no"));
        assert_eq!(not_https, said(false, "The connect script showed a link that is not an https address, so it is not shown."));
        assert_eq!(killed, said(false, "The connect script was stopped by SIGKILL before it was done."));
        assert_eq!(output, said(false, "The connect script exited with code 2 before it was done: two three four"));
    }

    #[tokio::test]
    async fn a_person_can_end_it_and_so_can_the_runner() {
        let script = r#"trap 'touch ended; exit' TERM; echo '{"step":"need-code"}'; while :; do sleep 0.02; done"#;
        let stand = connecting(script).await;
        step(&stand, "need-code").await;
        assert_eq!(stand.asks("connect-cancel", json!({ "connect": "cn_1" })).await, json!({ "ok": true, "message": "" }));
        assert!(stand.workspace.path("widgets/mail/ended").exists());
        assert_eq!(step(&stand, "done").await["message"], "The connection was cancelled.");

        let stand = connecting(script).await;
        let asked = step(&stand, "need-code").await;
        assert_eq!(asked["label"], json!(null));
        stand.scripts.stop().await;
        assert_eq!(step(&stand, "done").await["message"], "The connection was stopped because the workspace is restarting.");
        start(&stand, "cn_2").await;
        assert_eq!(stand.sent("/api/workspace/connects/cn_2/steps", |_| true).await["message"], "The workspace is restarting; try again in a moment.");
    }

    #[tokio::test]
    async fn lines_are_whole_and_bounded() {
        use tokio::io::AsyncWriteExt as _;
        let (mut to, from) = tokio::net::unix::pipe::pipe().unwrap();
        let mut lines = Lines::of(from);
        to.write_all(b"one\ntw").await.unwrap();
        assert_eq!(lines.next().await.as_deref(), Some("one\n"));
        assert!(timeout(Duration::from_millis(20), lines.next()).await.is_err());
        to.write_all(b"o\n").await.unwrap();
        assert_eq!(lines.next().await.as_deref(), Some("two\n"));
        let writing = tokio::spawn(async move {
            to.write_all(&[b'x'; 3 * LINE_MAX]).await.unwrap();
            to.write_all(b"\nlast").await.unwrap();
        });
        assert_eq!((lines.next().await.as_deref(), lines.next().await), (Some("last"), None));
        writing.await.unwrap();
    }
}
