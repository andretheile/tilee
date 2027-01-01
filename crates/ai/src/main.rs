//! `tilee-ai` makes the computer it runs on the AI of a Tilee server: it takes the code that the server's page gives, picks an
//! open model that fits the graphics card, fetches it, runs it and answers what the server asks. The computer connects to the
//! server, never the other way round, so that nothing has to be opened at home.

use std::io::{self, IsTerminal as _, Write as _};
use std::process::ExitCode;
use std::time::Duration;

use anyhow::{Context as _, Result, bail};
use tilee_ai::computer::{self, Entry, Folder, Kept, Server};
use tilee_ai::engine::{self, Card, Engine, Start};
use tilee_ai::fetch::{NotFetched, fetch};
use tilee_ai::hub::{Hub, Over, Tells};
use tilee_ai::models::{MODELS, Model};
use tilee_ai::own::{Own, Programs};
use tilee_net::{Net, Parts};
use tilee_rules::agents::ServedName;
use tilee_rules::computer::{Code, Does, Trouble};
use tilee_setup::{Fits, Looks};
use tokio::sync::watch;
use tokio::time::{Instant, sleep};

const HELP: &str = "\
Makes this computer the AI of a Tilee server.

  tilee-ai <code>          connects this computer; the code is on the server's page, in Settings, Server AI
  tilee-ai                 goes on with what was set up before
  tilee-ai fetch           fetches the model alone; the last line says where it is
  tilee-ai remove          disconnects this computer and deletes the model and all else of this program
  tilee-ai looks           says in JSON which graphics card is here, and which models fit it, for another program
  tilee-ai serves          says which server this computer is the AI of, if there is one

  --model <name>           another model than the one that fits best; tilee-ai models lists them
  --mine                   a model that you have in Ollama, LM Studio, vLLM or llama.cpp already, as long as that program
                           runs; with several, it asks which one, or --model names it
  --without-card           on the processor alone, which is slow and good for a try only
  --by-itself, --not-by-itself
                           whether it starts when you sign in to this computer, without being asked
  --in-background          connects this computer, goes on by itself from then on, and ends here: for a program that has no
                           window to leave open
";

/// Below this an answer of an agent takes so long that nobody waits for it: it reads some 15,000 tokens before its first
/// word, and writes a thousand.
const READS_LEAST: f64 = 100.0;
const WRITES_LEAST: f64 = 8.0;

/// What llama.cpp says, in the program's folder.
const LOG: &str = "llama.cpp.log";

#[derive(Default)]
struct Wishes {
    code: Option<Code>,
    model: Which,
    without_card: bool,
    by_itself: Option<bool>,
    in_background: bool,
    does: What,
}

/// The model that is asked for.
#[derive(Default)]
enum Which {
    /// The one that was chosen before, or the best that fits.
    #[default]
    Any,
    Fetched(&'static Model),
    /// One that this computer has already, by its name if there is one.
    Mine(Option<String>),
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum What {
    #[default]
    Serve,
    Fetch,
    Models,
    Looks,
    Serves,
    Remove,
    Help,
}

fn main() -> ExitCode {
    match wishes(std::env::args().skip(1)).and_then(run) {
        Ok(()) => ExitCode::SUCCESS,
        Err(why) => {
            eprintln!("\n{why:#}.");
            // A window that was opened for this program closes with it, and nobody could read that.
            if cfg!(windows) && io::stdin().is_terminal() {
                println!("\nPress Enter to close this.");
                _ = io::stdin().read_line(&mut String::new());
            }
            ExitCode::FAILURE
        }
    }
}

fn wishes(mut arguments: impl Iterator<Item = String>) -> Result<Wishes> {
    let (mut wishes, mut named, mut is_mine) = (Wishes::default(), None, false);
    while let Some(argument) = arguments.next() {
        match &argument[..] {
            "fetch" => wishes.does = What::Fetch,
            "models" => wishes.does = What::Models,
            "looks" => wishes.does = What::Looks,
            "serves" => wishes.does = What::Serves,
            "remove" => wishes.does = What::Remove,
            "help" | "--help" | "-h" => wishes.does = What::Help,
            "--model" => named = Some(arguments.next().unwrap_or_default()),
            "--mine" => is_mine = true,
            "--without-card" => wishes.without_card = true,
            "--by-itself" => wishes.by_itself = Some(true),
            "--not-by-itself" => wishes.by_itself = Some(false),
            "--in-background" => wishes.in_background = true,
            code if code.contains("://") => wishes.code = Some(code.parse().map_err(|not| anyhow::anyhow!("this is {not}"))?),
            other => bail!("\"{other}\" is nothing that this program knows; tilee-ai help says what it does"),
        }
    }
    wishes.model = match named {
        named if is_mine => Which::Mine(named),
        Some(name) => {
            let names = || MODELS.iter().map(|model| model.name).collect::<Vec<_>>().join(", ");
            Which::Fetched(Model::called(&name).with_context(|| format!("there is no model \"{name}\" here; there are {}", names()))?)
        }
        None => Which::Any,
    };
    Ok(wishes)
}

#[tokio::main]
async fn run(mut wishes: Wishes) -> Result<()> {
    match wishes.does {
        What::Help => {
            print!("{HELP}");
            return Ok(());
        }
        What::Models => {
            for Model { name, source, needs, context, .. } in &MODELS {
                println!("{name:26} {:4.1} GB to fetch, {:4.1} GB of a graphics card, {context} tokens", source.size as f64 / 1e9, *needs as f64 / 1024.0);
            }
            return Ok(());
        }
        _ => {}
    }
    let folder = Folder::of_this_computer()?;
    if wishes.does == What::Serves {
        folder.kept()?.server.into_iter().for_each(|server| println!("{}", server.origin));
        return Ok(());
    }
    let entry = Entry::of(&folder);
    let net = Net::new(Parts::default()).context("no connection can be made")?;
    if wishes.does == What::Looks {
        println!("{}", serde_json::to_string(&looks(&folder, &net).await?)?);
        return Ok(());
    }
    // Somebody is there. The one that started by itself has nobody.
    if wishes.does == What::Remove || wishes.in_background || io::stdin().is_terminal() {
        entry.stop();
    }
    if wishes.does == What::Remove || wishes.in_background {
        entry.ends_window();
    }
    let mut alone = folder.alone()?;
    engine::ends_left_over(&folder.path(LOG)).await.context("an earlier llama.cpp still runs and cannot be ended")?;
    if wishes.does == What::Remove {
        entry.remove();
        let Kept { server, own, .. } = folder.kept()?;
        let is_told = match server {
            Some(server) => async { Hub::new(&net, &server.origin, server.token)?.leaves().await }.await.is_ok(),
            None => true,
        };
        // Windows deletes no folder with a file in it that is open.
        drop(alone);
        folder.remove()?;
        match own {
            Some(own) => println!("All of this program is deleted. {} is as it was, with its models.", own.program),
            None => println!("The model and all else of this program is deleted."),
        }
        if !is_told {
            // Its page says until then that the computer is switched off, and has a button for the rest.
            println!("The server does not know that yet. On its page, in Settings, Server AI, disconnect this computer too.");
        }
        return Ok(());
    }
    if goes_or_stops(&wishes, &folder, &net, true).await? == Done::StartsByItself {
        drop(alone);
        match entry.start() {
            Ok(()) => {
                let how = if cfg!(windows) { "in a small window of its own, \"Tilee AI\" in the taskbar" } else { "in the background" };
                println!("It goes on {how}, and whenever you sign in to this computer. This window can be closed.");
                return Ok(());
            }
            Err(why) => println!("It could not be started a second time without this window ({why:#}), so it goes on here."),
        }
        alone = folder.alone()?;
        // It worked once and does not again.
        (wishes.code, wishes.model) = (None, Which::Any);
        goes_or_stops(&wishes, &folder, &net, false).await?;
    }
    drop(alone);
    if wishes.does == What::Serve {
        println!("\nStopped. The AI is away until this program runs again.");
    }
    Ok(())
}

/// Why it is over, when nothing went wrong.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Done {
    Stopped,
    /// From now on it starts without anybody, and can as well do that now.
    StartsByItself,
}

/// `asks`: whether it is to start by itself is still to be asked.
async fn goes_or_stops(wishes: &Wishes, folder: &Folder, net: &Net, asks: bool) -> Result<Done> {
    tokio::select! {
        done = goes(wishes, folder, net, asks) => done,
        _ = tokio::signal::ctrl_c() => Ok(Done::Stopped),
    }
}

async fn goes(wishes: &Wishes, folder: &Folder, net: &Net, asks: bool) -> Result<Done> {
    let mut kept = folder.kept()?;
    if let (What::Fetch, Which::Fetched(model)) = (wishes.does, &wishes.model) {
        brings(folder, net, model).await?;
        return Ok(Done::Stopped);
    }
    let way = if wishes.does == What::Fetch { None } else { Some(way(wishes, &kept).await?) };

    println!("Looking at this computer …");
    let programs = Programs::of_this_computer(net);
    let has = Has::on_this_computer(wishes, &kept, folder, net, &programs).await?;

    let entry = Entry::of(folder);
    let goes_on_alone = wishes.in_background && asks;
    if goes_on_alone {
        // Before the server hears of this computer, which would else be its AI and never there.
        entry.make().context("it cannot start by itself on this computer")?;
    }
    let server = match way {
        // Only now, as people see the computer from then on.
        Some(Way::New(code)) => {
            let was = kept.server.clone().filter(|server| server.origin == code.origin).map(|server| server.token);
            let token = Hub::connect(net, &code, &computer::name(), was).await;
            if token.is_err() && goes_on_alone && kept.server.is_none() {
                entry.remove();
            }
            let token = token.with_context(|| format!("{} did not take the code", code.origin))?;
            println!("This computer gives {} an AI now.", code.origin);
            Server { origin: code.origin, token }
        }
        Some(Way::Known(server)) => server,
        None => {
            if let Has::Fetched { model, .. } = has {
                brings(folder, net, model).await?;
            }
            return Ok(Done::Stopped);
        }
    };
    kept.server = Some(server.clone());
    match &has {
        Has::Fetched { model, .. } => (kept.model, kept.own) = (Some(model.name.to_owned()), None),
        Has::Own(own) => kept.own = Some(own.clone()),
    }
    if goes_on_alone {
        kept.starts_by_itself = Some(true);
    }
    folder.keep(&kept)?;
    if goes_on_alone {
        return Ok(Done::StartsByItself);
    }
    let hub = Hub::new(net, &server.origin, server.token.clone())?;
    let at = server.origin.split("://").last().unwrap_or_default().to_owned();
    let named = has.served();
    let (does, says) = watch::channel(Does::Starting { model: named.clone() });
    let (answers, asker) = watch::channel(None);
    let holds = hub.hold(says, asker, |tells| match tells {
        Tells::Connected => println!("Connected to {at}."),
        Tells::Lost(why) => println!("{at} is not there at the moment ({why}). It is asked again until it is."),
    });
    let serves = async {
        let log = folder.path(LOG);
        if let Has::Fetched { model, .. } = &has {
            brought(net, model, &folder.path("models").join(model.file()), &does).await?;
        }
        let (mut failed, mut is_first) = (0_u32, true);
        loop {
            does.send_replace(if failed < 3 { Does::Starting { model: named.clone() } } else { Does::Failing { model: named.clone(), why: Trouble::Start } });
            let since = Instant::now();
            let served: Result<Done> = async {
                println!("Loading the model …");
                // The engine ends with this.
                let mut running = None;
                let (asker, context, beside) = match &has {
                    Has::Fetched { engine, card, model } => {
                        let start = Start { file: &folder.path("models").join(model.file()), context: model.context, card: card.as_ref(), log: &log };
                        let running = running.insert(engine.start(net, start).await?);
                        running.is_ready().await?;
                        let speed = running.asker().tries().await?;
                        println!("The AI is ready. It reads {:.0} and writes {:.0} words or parts of words a second.", speed.reads, speed.writes);
                        if speed.reads < READS_LEAST || speed.writes < WRITES_LEAST {
                            println!("That is slow: an answer will take minutes. A smaller model may do (tilee-ai models), or a computer with a better graphics card.");
                        }
                        (running.asker(), model.context, engine::BESIDE)
                    }
                    Has::Own(own) => {
                        let (asker, context) = programs.loads(own).await?;
                        println!("The AI is ready.");
                        (asker, context, own.program.beside())
                    }
                };
                answers.send_replace(Some(asker));
                does.send_replace(Does::Serving { model: named.clone(), context, beside });
                if std::mem::take(&mut is_first) {
                    if asks && starts_by_itself(wishes, folder, &mut kept).await? {
                        return Ok(Done::StartsByItself);
                    }
                    println!("\nIt is there for the people whom you let use it on {at}, as long as this window is open and the computer is awake.");
                }
                match (&has, &mut running) {
                    (Has::Own(own), _) => {
                        programs.loses(own).await;
                        bail!("{} is not there any longer, or has the model no longer", own.program)
                    }
                    (_, Some(running)) => {
                        running.ends().await?;
                        bail!("llama.cpp ended by itself")
                    }
                    (_, None) => bail!("llama.cpp did not start"),
                }
            }
            .await;
            answers.send_replace(None);
            match (served, &has) {
                (Ok(done), _) => return Ok(done),
                (Err(why), Has::Own(_)) => println!("{why:#}. It is asked again until it answers."),
                (Err(why), _) => println!("{why:#}. It is started again. {} says more.", log.display()),
            }
            failed = if since.elapsed() > Duration::from_secs(30 * 60) { 1 } else { failed + 1 };
            // Whoever starts a program of their own again does not wait for minutes.
            let most = if matches!(has, Has::Own(_)) { 2 } else { 6 };
            sleep(Duration::from_secs(5 << failed.min(most))).await;
        }
    };
    let over = tokio::select! {
        over = holds => over,
        ended = serves => return ended,
    };
    match over {
        Over::Disconnected => {
            entry.remove();
            let mut kept = folder.kept()?;
            (kept.server, kept.starts_by_itself) = (None, None);
            folder.keep(&kept)?;
            bail!(
                "this computer is not connected to {at} any longer: somebody disconnected it on the page. A new code connects it again, and \"tilee-ai remove\" deletes the model"
            )
        }
        Over::OtherVersion => bail!("{at} needs a newer version of this program: get it from the page, in Settings, Server AI"),
    }
}

/// What a program needs to know that has somebody choose: the card, the models that fit it with the best one first, and
/// the server that this computer is the AI of already. That one goes on meanwhile.
async fn looks(folder: &Folder, net: &Net) -> Result<Looks> {
    let serves = folder.kept()?.server.map(|server| server.origin);
    let engine = Engine::get(net, &folder.path("llama.cpp")).await?;
    let mut card = engine.cards().await?.into_iter().next();
    if let Some(card) = card.as_mut().filter(|_| serves.is_some()) {
        // Its own model may be on it, which makes room for the next one.
        card.free = card.all;
    }
    let is_slow = card.as_ref().is_some_and(Card::is_part_of_processor);
    let models = card.iter().flat_map(Model::all_for).map(|model| Fits { name: model.name.to_string(), bytes: model.source.size }).collect();
    Ok(Looks { card: card.map(|card| card.name), slow: is_slow, models, serves })
}

/// Fetches the model alone, and says where it is, on the last line for a script that asks.
async fn brings(folder: &Folder, net: &Net, model: &Model) -> Result<()> {
    let file = folder.path("models").join(model.file());
    brought(net, model, &file, &watch::channel(Does::Starting { model: model.served() }).0).await?;
    println!("{}", file.display());
    Ok(())
}

/// How this computer comes to its server.
enum Way {
    New(Code),
    /// It was connected before.
    Known(Server),
}

async fn way(wishes: &Wishes, kept: &Kept) -> Result<Way> {
    Ok(match (&wishes.code, &kept.server) {
        (Some(code), _) => Way::New(code.clone()),
        (None, Some(server)) => Way::Known(server.clone()),
        (None, None) if io::stdin().is_terminal() => {
            println!("This makes your computer the AI of a Tilee server.\n");
            let pasted = asks("Paste the code from the server's page (Settings, Server AI): ").await?;
            Way::New(pasted.parse().map_err(|not| anyhow::anyhow!("this is {not}"))?)
        }
        (None, None) => bail!("this computer is connected to no server yet: get a code on the server's page, in Settings, Server AI"),
    })
}

/// The model that answers, and what has it.
enum Has {
    /// One that this program fetches, for llama.cpp on this card or on the processor alone.
    Fetched { engine: Engine, card: Option<Card>, model: &'static Model },
    /// One that this computer had before.
    Own(Own),
}

impl Has {
    async fn on_this_computer(wishes: &Wishes, kept: &Kept, folder: &Folder, net: &Net, programs: &Programs) -> Result<Self> {
        let own = match (&wishes.model, &kept.own) {
            _ if wishes.does == What::Fetch => None,
            (Which::Mine(named), _) => Some(mine(programs, named.as_deref()).await?),
            // Whoever comes with a new code says anew what this computer gives.
            (Which::Any, Some(own)) if wishes.code.is_none() => Some(own.clone()),
            _ => None,
        };
        if let Some(own) = own {
            println!("  Model           {}, in {}", &*own.model, own.program);
            return Ok(Self::Own(own));
        }
        let engine = Engine::get(net, &folder.path("llama.cpp")).await?;
        let (card, model) = chosen(wishes, kept, &engine).await?;
        match &card {
            Some(card) => println!("  Graphics card   {}, {:.0} GB", card.name, card.all as f64 / 1024.0),
            None => println!("  Graphics card   none is used"),
        }
        println!("  Model           {}, {:.1} GB", model.name, model.source.size as f64 / 1e9);
        Ok(Self::Fetched { engine, card, model })
    }

    /// The model's name for the server.
    fn served(&self) -> ServedName {
        match self {
            Self::Fetched { model, .. } => model.served(),
            Self::Own(own) => own.model.clone(),
        }
    }
}

/// The model to give, of those that this computer has already. It has answered once: the server hears of it only then.
async fn mine(programs: &Programs, named: Option<&str>) -> Result<Own> {
    let mut all = programs.models().await;
    let is_any = !all.is_empty();
    all.retain(|own| named.is_none_or(|name| own.model.eq_ignore_ascii_case(name)));
    let own = match &all[..] {
        [] if is_any => bail!("no program here has a model \"{}\"; tilee-ai <code> --mine lists those that there are", named.unwrap_or_default()),
        [] => {
            bail!("no program with a model was found here. Start Ollama, LM Studio with its server switched on, vLLM or llama.cpp, with a model that can call tools, and try again")
        }
        [one] => one,
        several => {
            println!("\nThese models are on this computer:");
            for (number, own) in several.iter().enumerate() {
                println!("  {:2}  {}, in {}", number + 1, &*own.model, own.program);
            }
            if !io::stdin().is_terminal() {
                bail!("name one of them with --model");
            }
            loop {
                let said = asks("Which one is to answer? Its number: ").await?;
                if let Some(own) = said.parse::<usize>().ok().and_then(|number| several.get(number.checked_sub(1)?)) {
                    break own;
                }
            }
        }
    };
    println!("Trying {} …", &*own.model);
    programs.loads(own).await?;
    Ok(own.clone())
}

/// The card and the model for it: the one that was asked for, the one that was chosen before, or the best that fits.
async fn chosen(wishes: &Wishes, kept: &Kept, engine: &Engine) -> Result<(Option<Card>, &'static Model)> {
    let before = if let Which::Fetched(model) = wishes.model { Some(model) } else { kept.model.as_deref().and_then(Model::called) };
    if wishes.without_card {
        let least = MODELS.last().context("there are models")?;
        return Ok((None, before.unwrap_or(least)));
    }
    let least = MODELS.iter().map(|model| model.needs).min().unwrap_or_default() as f64 / 1024.0;
    let card = engine.cards().await?.into_iter().next();
    let card = card.with_context(|| {
        let driver = if cfg!(target_os = "linux") { ", or its driver for Vulkan is missing (libvulkan1 and mesa-vulkan-drivers, or that of NVIDIA)" } else { "" };
        format!("this computer has no graphics card that can run a model{driver}. A card with 8 GB or a Mac with 16 GB is the least")
    })?;
    // What is chosen stays, also when something else has a part of the card just now.
    let model = before.or_else(|| Model::for_card(&card)).with_context(|| {
        format!(
            "{} has {:.1} GB free, and the smallest model needs {least:.1} GB. When another program uses the card, such as a game, close it and try again",
            card.name,
            card.free as f64 / 1024.0
        )
    })?;
    Ok((Some(card), model))
}

/// Has the model's file there. What goes wrong for a while is tried again.
async fn brought(net: &Net, model: &Model, file: &std::path::Path, does: &watch::Sender<Does>) -> Result<()> {
    let (size, shows) = (model.source.size, io::stdout().is_terminal());
    let (since, mut first, mut last, mut tens) = (Instant::now(), None, None, None);
    loop {
        let fetched = fetch(net, &model.source, file, |has| {
            let (percent, first) = ((has * 100 / size) as u8, *first.get_or_insert(has));
            // The server is told seldom enough that nobody's page is busy with it.
            if last.is_none_or(|(told, when): (u8, Instant)| told != percent && when.elapsed() > Duration::from_secs(2)) {
                last = Some((percent, Instant::now()));
                does.send_replace(Does::Fetching { model: model.served(), percent });
                let mut line = format!("Fetching the model: {percent} % of {:.1} GB", size as f64 / 1e9);
                // At first nobody knows how quick it is.
                if has > first {
                    let left = since.elapsed().as_secs_f64() / (has - first) as f64 * (size - has) as f64 / 60.0;
                    line += &format!(", {:.0} min left", left.ceil());
                }
                if shows {
                    print!("\r{line}   ");
                    _ = io::stdout().flush();
                } else if tens.replace(percent / 10) != Some(percent / 10) {
                    println!("{line}");
                }
            }
        });
        let fetched = fetched.await;
        if shows && last.is_some() {
            println!();
        }
        match fetched {
            Ok(()) => return Ok(()),
            Err(why @ (NotFetched::Net(_) | NotFetched::Another(_))) => {
                does.send_replace(Does::Failing { model: model.served(), why: Trouble::Fetch });
                println!("{:#}. It is tried again in five minutes, and goes on from where it was.", why.of("The model"));
                sleep(Duration::from_secs(5 * 60)).await;
            }
            Err(why) => {
                does.send_replace(Does::Failing { model: model.served(), why: Trouble::Disk });
                // So that the page hears it before the program ends.
                sleep(Duration::from_secs(2)).await;
                return Err(why.of("The model")).with_context(|| format!("{:.0} GB of room are needed in {}", size as f64 / 1e9, file.display()));
            }
        }
    }
}

/// Asks once whether the program is to start by itself, where somebody can answer. Whether it does from now on, and did not
/// before.
async fn starts_by_itself(wishes: &Wishes, folder: &Folder, kept: &mut Kept) -> Result<bool> {
    let entry = Entry::of(folder);
    let does = match (wishes.by_itself, kept.starts_by_itself) {
        (Some(wish), _) => wish,
        (None, Some(_)) => return Ok(false),
        (None, None) if io::stdin().is_terminal() => {
            let said = asks("\nStart this by itself whenever you sign in to this computer? [Y/n] ").await?;
            !said.to_lowercase().starts_with('n')
        }
        (None, None) => return Ok(false),
    };
    if does {
        match entry.make() {
            Ok(()) => {}
            // It works without, so nothing ends here.
            Err(why) => {
                println!("It cannot start by itself on this computer: {why:#}.");
                return Ok(false);
            }
        }
    } else {
        entry.remove();
    }
    kept.starts_by_itself = Some(does);
    folder.keep(kept)?;
    Ok(does)
}

/// What somebody types.
async fn asks(question: &str) -> Result<String> {
    print!("{question}");
    io::stdout().flush()?;
    // The answers go on meanwhile.
    let line = tokio::task::spawn_blocking(|| {
        let mut line = String::new();
        io::stdin().read_line(&mut line).map(|_| line)
    });
    Ok(line.await??.trim().to_owned())
}
