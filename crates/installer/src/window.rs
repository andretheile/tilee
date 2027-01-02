//! A window of its own for the page, on the browser engine that the system brings: WebView2 on Windows, WebKit on a Mac.
//! The window knows nothing of what the page shows. What the page links to opens in the person's browser.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context as _, Result};
use tao::dpi::{LogicalSize, PhysicalPosition};
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget};
use tao::window::{UserAttentionType, WindowBuilder};
use tilee_installer::computer;
use tilee_installer::page::Installer;
use wry::{NewWindowResponse, WebContext, WebView, WebViewBuilder};

/// Also the page's title while nobody has to do anything.
const NAME: &str = "Tilee Server";

/// Shows the page of an installer from another thread.
#[derive(Clone)]
pub struct Window(EventLoopProxy<Said>);

enum Said {
    Shows(Arc<Installer>),
    /// The page's title changed.
    Titled(String),
    /// Somebody chose it in the menu, which only a Mac has.
    #[cfg(target_os = "macos")]
    Closes,
    Over(u8),
}

impl Window {
    /// Opens it, or fetches it to the front where it is open.
    pub fn shows(&self, installer: &Arc<Installer>) {
        // Nobody hears it only when the program ends.
        let _ = self.0.send_event(Said::Shows(installer.clone()));
    }
}

/// Windows 11 brings the engine, a Windows 10 may be without it.
pub fn is_possible() -> bool {
    cfg!(target_os = "macos") || wry::webview_version().is_ok()
}

/// Does `work` beside the window, which both systems want to have in the first thread, and ends with what it comes to.
pub fn run(work: impl FnOnce(Window) -> u8 + Send + 'static) -> ! {
    let windows = EventLoopBuilder::with_user_event().build();
    let said = windows.create_proxy();
    #[cfg(target_os = "macos")]
    let _menu = menu(&said);
    std::thread::spawn({
        let said = said.clone();
        move || {
            let code = work(Window(said.clone()));
            let _ = said.send_event(Said::Over(code));
        }
    });
    // Without a folder of its own it would write one beside the program.
    let kept = cfg!(windows).then(|| std::env::temp_dir().join(format!("tilee-server-{}", tilee_installer::setup::random())));
    let (mut opened, mut shown): (Option<Opened>, Option<Arc<Installer>>) = (None, None);
    windows.run(move |event, target, then| {
        *then = ControlFlow::Wait;
        let closes = match event {
            Event::UserEvent(Said::Shows(installer)) => {
                show(&mut opened, &installer, target, &said, kept.as_ref());
                shown = Some(installer);
                false
            }
            // Its place in the Dock was clicked, or it was opened once more.
            #[cfg(target_os = "macos")]
            Event::Reopen { .. } => {
                if let Some(installer) = &shown {
                    installer.talk.is_awaited();
                    show(&mut opened, installer, target, &said, kept.as_ref());
                }
                false
            }
            Event::UserEvent(Said::Titled(title)) => {
                if let Some(Opened { window, .. }) = &opened {
                    window.set_title(&title);
                    // Somebody who does something else meanwhile sees that it is their turn.
                    let calls = title != NAME && !window.is_focused();
                    window.request_user_attention(calls.then_some(UserAttentionType::Informational));
                }
                false
            }
            Event::UserEvent(Said::Over(code)) => {
                opened = None;
                if let Some(kept) = &kept {
                    // The engine's own programs hold it for a moment longer.
                    let _ = (0..20).any(|_| std::fs::remove_dir_all(kept).is_ok() || !kept.exists() || waits());
                }
                *then = ControlFlow::ExitWithCode(code.into());
                false
            }
            #[cfg(target_os = "macos")]
            Event::UserEvent(Said::Closes) => true,
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => true,
            _ => false,
        };
        if let (true, Some(Opened { window, .. }), Some(installer)) = (closes, &opened, &shown) {
            if installer.talk.goes_aside() {
                window.set_minimized(true);
            } else {
                opened = None;
                installer.talk.leaves();
            }
        }
    })
}

/// So that a search goes on after it.
fn waits() -> bool {
    std::thread::sleep(Duration::from_millis(100));
    false
}

/// In the browser where no window can be made.
fn show(opened: &mut Option<Opened>, installer: &Installer, target: &EventLoopWindowTarget<Said>, said: &EventLoopProxy<Said>, kept: Option<&PathBuf>) {
    if let Some(Opened { window, .. }) = opened {
        window.set_minimized(false);
        window.set_focus();
        return;
    }
    match Opened::new(installer, target, said, kept) {
        Ok(new) => *opened = Some(new),
        Err(why) => {
            eprintln!("tilee-server: {why:#}");
            let _ = computer::open(installer.computer.system, &installer.address());
        }
    }
}

struct Opened {
    _page: WebView,
    _engine: WebContext,
    window: tao::window::Window,
}

impl Opened {
    fn new(installer: &Installer, target: &EventLoopWindowTarget<Said>, said: &EventLoopProxy<Said>, kept: Option<&PathBuf>) -> Result<Self> {
        let mut looks = WindowBuilder::new().with_title(NAME).with_min_inner_size(LogicalSize::new(380.0, 420.0));
        let mut size: LogicalSize<f64> = LogicalSize::new(1180.0, 780.0);
        if let Some(screen) = target.primary_monitor() {
            // A small notebook has less room than that, and the system's own bar takes some of it.
            let room: LogicalSize<f64> = screen.size().to_logical(screen.scale_factor());
            size = LogicalSize::new(size.width.min(room.width - 40.0), size.height.min(room.height - 120.0));
            let (whole, own, from) = (screen.size(), size.to_physical::<u32>(screen.scale_factor()), screen.position());
            let middle = |from: i32, whole: u32, own: u32, part: u32| from + (whole.saturating_sub(own) / part) as i32;
            looks = looks.with_position(PhysicalPosition::new(middle(from.x, whole.width, own.width, 2), middle(from.y, whole.height, own.height, 3)));
        }
        looks = looks.with_inner_size(size);
        #[cfg(windows)]
        {
            use tao::platform::windows::IconExtWindows as _;
            // The one that build.rs puts into the program.
            looks = looks.with_window_icon(tao::window::Icon::from_resource(1, None).ok());
        }
        let window = looks.build(target).context("a window")?;
        let address = installer.address();
        let (own, _) = address.split_once('#').context("the page's address")?;
        let (own, said, system) = (own.to_owned(), said.clone(), installer.computer.system);
        let mut engine = WebContext::new(kept.cloned());
        let page = WebViewBuilder::new_with_web_context(&mut engine)
            .with_url(&address)
            // What it knows of an earlier page is of no use, and its address is another one each time.
            .with_incognito(true)
            .with_initialization_script("globalThis.isTileeWindow = true;")
            .with_navigation_handler(move |to| to.starts_with(&own))
            .with_new_window_req_handler(move |to, _| {
                if to.starts_with("https://") || to.starts_with("http://") {
                    let _ = computer::open(system, &to);
                }
                NewWindowResponse::Deny
            })
            .with_document_title_changed_handler(move |title| {
                let _ = said.send_event(Said::Titled(title));
            })
            .build(&window)
            .context("the page in a window")?;
        Ok(Self { _page: page, _engine: engine, window })
    }
}

/// Without it, a Mac knows no shortcut in the window, not even to paste.
#[cfg(target_os = "macos")]
fn menu(said: &EventLoopProxy<Said>) -> muda::Menu {
    use muda::accelerator::{Accelerator, Code, Modifiers};
    use muda::{Menu, MenuEvent, MenuItem, PredefinedMenuItem as Known, Submenu};
    // An application that the Finder opens is not told the person's language otherwise.
    let german = computer::command("/usr/bin/defaults")
        .into_std()
        .args(["read", "-g", "AppleLanguages"])
        .output()
        .is_ok_and(|said| String::from_utf8_lossy(&said.stdout).lines().nth(1).is_some_and(|first| first.trim_start_matches([' ', '"']).starts_with("de")));
    let t = |en: &'static str, de: &'static str| if german { de } else { en };
    let closes = |text: String, key: Code| MenuItem::new(text, true, Some(Accelerator::new(Modifiers::META, key)));
    let quit = closes(format!("{} {NAME}", t("Quit", "Beenden:")), Code::KeyQ);
    let close = closes(t("Close", "Schließen").to_owned(), Code::KeyW);
    let menu = Menu::new();
    let own = Submenu::with_items(NAME, true, &[&Known::hide(Some(t("Hide", "Ausblenden"))), &Known::separator(), &quit]);
    let edit = Submenu::with_items(
        t("Edit", "Bearbeiten"),
        true,
        &[
            &Known::undo(Some(t("Undo", "Widerrufen"))),
            &Known::redo(Some(t("Redo", "Wiederholen"))),
            &Known::separator(),
            &Known::cut(Some(t("Cut", "Ausschneiden"))),
            &Known::copy(Some(t("Copy", "Kopieren"))),
            &Known::paste(Some(t("Paste", "Einsetzen"))),
            &Known::select_all(Some(t("Select All", "Alles auswählen"))),
        ],
    );
    let window = Submenu::with_items(t("Window", "Fenster"), true, &[&Known::minimize(Some(t("Minimize", "Im Dock ablegen"))), &close]);
    for part in [own, edit, window].into_iter().flatten() {
        // The window is of use without it too.
        let _ = menu.append(&part);
    }
    menu.init_for_nsapp();
    let said = said.clone();
    // The other entries are the system's own, which it sees to itself.
    MenuEvent::set_event_handler(Some(Arc::new(move |_| {
        let _ = said.send_event(Said::Closes);
    })));
    menu
}
