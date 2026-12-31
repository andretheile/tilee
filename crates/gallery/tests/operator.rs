//! What an operator is told and does on the server itself, about a hub with offers, ideas and scripts of all kinds.

use std::collections::HashMap;
use std::io;
use std::path::Path;
use std::sync::{Arc, Mutex};

use tempfile::TempDir;
use tilee_boards::Boards;
use tilee_channels::Channels;
use tilee_chat::Chat;
use tilee_gallery::{Gallery, On, commands, forget};
use tilee_kit::settings::Env;
use tilee_kit::{Clock, Console, Kit, Log, Tuning};
use tilee_mail::Post;
use tilee_net::{Net, Parts};
use tilee_workbench::Workbench;
use tilee_workspaces::Workspaces;

/// Beside what the product brings. The id is the one of the address below.
const THERE: &str = r#"
    INSERT INTO users (id, handle, name, password, created_at) VALUES ('1', 'ann', 'Ann', '', '2026-01-01T00:00:00.000Z'), ('2', 'ben', 'Ben', '', '2026-01-01T00:00:00.000Z');
    INSERT INTO library_entries (id, user_id, widget, version, created_at, removed_at, taken) VALUES
      ('le_aaaaaaaaaaaa', '1', 'runs', 2, '2026-01-02T00:00:00.000Z', NULL, 4),
      ('le_bbbbbbbbbbbb', '2', 'notes', 1, '2026-01-01T00:00:00.000Z', '2026-01-05T10:00:00.000Z', 0);
    INSERT INTO library_versions (entry_id, version, title, description, files, example, contacts, wants_secrets, has_script, size, shown, consent, offered_by, offered_at) VALUES
      ('le_aaaaaaaaaaaa', 2, 'Runs' || char(27) || '[2J', '', '[]', 'null', '["api.example.org"]', '[]', 1, 1, '', '', '2', '2026-01-03T00:00:00.000Z'),
      ('le_bbbbbbbbbbbb', 1, 'Notes', '', '[]', 'null', '[]', '[]', 0, 1, '', '', '2', '2026-01-02T00:00:00.000Z');
    INSERT INTO library_starters (name, hidden_at, taken) VALUES ('todo', '2026-01-05T10:00:00.000Z', 7);
    INSERT INTO gallery_ideas (gallery, name, source, version, digest, judged_by, entry, card, files, has_script, contacts, wants_secrets, project, size, bytes, judged_at) VALUES
      ('g494e1cf282', 'sleep', 'fetch', 3, '', 5, '{}', '{"version":3,"size":{"w":3,"h":2},"tags":[],"credit":"Cleo","licence":"MIT","en":{"title":"Sleep","description":""}}',
       '[]', 1, '[]', '[]', 'sync', 1, 1, '2026-01-04T00:00:00.000Z');
    INSERT INTO gallery_refusals (gallery, name, source, version, digest, judged_by, title, problems, judged_at) VALUES
      ('g494e1cf282', 'sleep', 'fetch', 4, '', 5, 'Sleep', '[{"file":".","line":null,"message":"It is too large."},{"file":"index.html","line":7,"message":"It asks\nothers."}]',
       '2026-01-05T00:00:00.000Z');
    INSERT INTO gallery_project_refusals (gallery, name, source, version, digest, judged_by, problems, judged_at) VALUES
      ('g494e1cf282', 'sync', 'fetch', 0, '', 5, '[{"file":"lock.txt","line":1,"message":"It has no hash."}]', '2026-01-05T00:00:00.000Z');
    INSERT INTO gallery_looks (gallery, name, source, version, look, judged_at) VALUES ('g494e1cf282', 'harbour', 'fetch', 2, '{LOOK}', '2026-01-04T00:00:00.000Z');
    INSERT INTO gallery_look_marks (gallery, name, hidden_at, taken) VALUES ('g494e1cf282', 'harbour', NULL, 6);
    INSERT INTO gallery_look_refusals (gallery, name, source, version, digest, judged_by, title, problems, judged_at) VALUES
      ('g494e1cf282', 'harbour', 'fetch', 1, '', 5, 'Harbour', '[{"file":"looks/harbour.json","line":null,"message":"It is older."}]', '2026-01-05T00:00:00.000Z');
    INSERT INTO look_offers (id, user_id, name, version, look, consent, offered_by, offered_at, taken) VALUES
      ('lo_aaaaaaaaaaaa', '1', 'dusk', 2, '{LOOK}', '1', '1', '2026-01-03T00:00:00.000Z', 3),
      ('lo_bbbbbbbbbbbb', '2', 'old', 1, '{"version":1}', '1', '2', '2026-01-02T00:00:00.000Z', 0);
    UPDATE gallery_sources SET asked_at = '2026-01-05T00:00:00.000Z', failed_at = '2026-01-05T00:00:00.000Z', failure = 'unreachable: nobody answers';
    INSERT INTO tile_library_files (path, state, bytes, sha256, reason, at, retry_at) VALUES
      ('/npm/a@1.0.0/a.js', 'kept', 3145728, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', '', 0, 0),
      ('/npm/a@1.0.0/b.js', 'kept', 3145728, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', '', 0, 0);
"#;

/// The file of a look, which `{LOOK}` stands for.
const LOOK: &str = r##"{"version":2,"licence":"MIT","credit":"Cleo","en":{"title":"Harbour","description":"Cool water."},"look":{"base":"day",
    "light":{"bg":"#cfe6e6","surface":"#f7fdfc","fg":"#06282b","muted":"#2f5558","border":"#a9cfce"},
    "dark":{"bg":"#04181c","surface":"#0c2b31","fg":"#e3fbf8","muted":"#9fcac8","border":"#1d474e"}}}"##;

#[derive(Default)]
struct Said(Mutex<Vec<String>>);

impl Console for Said {
    fn out(&self, line: String) {
        self.0.lock().unwrap().push(line);
    }

    fn say(&self, line: String) {
        self.0.lock().unwrap().push(line);
    }

    fn read(&self, _: u64) -> io::Result<Vec<u8>> {
        Ok(Vec::new())
    }
}

struct Hub {
    env: Env,
    data: TempDir,
}

impl Hub {
    async fn new() -> Self {
        let (data, gallery) = (TempDir::new().unwrap(), Path::new(env!("CARGO_MANIFEST_DIR")).join("../../gallery"));
        let named = [
            ("MODE", "server"),
            ("DATA_DIR", data.path().to_str().unwrap()),
            ("PUBLIC_ORIGIN", "https://tilee.example"),
            ("GALLERY_DIR", gallery.to_str().unwrap()),
            ("GALLERIES", "product,https://ideas.example.org/gallery"),
        ];
        let hub = Self { env: named.into_iter().collect(), data };
        let kit = open(&hub.env);
        let net = Net::new(Parts::default()).unwrap();
        let post = Post::open(&kit, &hub.env, &net).unwrap();
        let (channels, workspaces) = (Channels::open(&kit, &hub.env, &net, &post).unwrap(), Workspaces::new(&kit, &hub.env, &post).unwrap());
        let boards = Boards::new(&kit, &hub.env, &workspaces).unwrap();
        let workbench = Arc::new(Workbench::new(&kit, &hub.env, &channels, &workspaces, &boards).unwrap());
        let chat = Chat::new(&kit, &workspaces, &boards, &channels, &workbench, None);
        Gallery::new(&hub.env, &On { kit: &kit, net: &net, channels: &channels, workspaces: &workspaces, boards: &boards, workbench: &workbench, chat: &chat }).unwrap();
        kit.work.settled().await;
        kit.change_all(|all| Ok(all.db().execute_batch(&THERE.replace("{LOOK}", LOOK))?)).await.unwrap();
        kit.close().await;
        hub
    }

    /// What a command says, and its exit code.
    async fn does(&self, words: &str) -> (u8, String) {
        let (said, words) = (Arc::new(Said::default()), words.split(' ').map(str::to_owned).collect::<Vec<_>>());
        let console: Arc<dyn Console> = Arc::<Said>::clone(&said);
        let code = commands().run(&words, &self.env, console, || Ok(open(&self.env))).await;
        let said = said.0.lock().unwrap().join("\n");
        (code, said)
    }

    /// What it says when it is done.
    async fn says(&self, words: &str) -> String {
        let (code, said) = self.does(words).await;
        assert_eq!(code, 0, "{words}: {said}");
        said
    }

    /// Why it is not done.
    async fn fails(&self, words: &str) -> String {
        let (code, said) = self.does(words).await;
        assert_eq!(code, 1, "{words}: {said}");
        said.strip_prefix("Failed: ").unwrap().to_owned()
    }
}

fn open(env: &Env) -> Arc<Kit> {
    Kit::open(env, Tuning::trial(HashMap::new(), HashMap::new(), HashMap::new()), Clock::new(), Log::new(Box::new(|_| ()))).unwrap()
}

#[tokio::test]
async fn the_library_is_listed_with_what_nobody_else_is_shown() {
    let hub = Hub::new().await;
    let list = hub.says("library list").await;
    assert!(list.starts_with("2 entries of people, "), "{list}");
    for line in [
        r#"  le_aaaaaaaaaaaa  v2  "Runs\u001b[2J" by Ann (ann), offered 2026-01-03 00:00:00Z, taken 4  [script, contacts api.example.org]"#,
        r#"  le_bbbbbbbbbbbb  v1  "Notes" by Ben (ben), offered 2026-01-02 00:00:00Z, taken 0  [REMOVED 2026-01-05 10:00:00Z]"#,
        r#"  st_todo  v1  "To-do" (starter), taken 7  [HIDDEN]"#,
        r#"  gi_g494e1cf282_sleep  v3  "Sleep" by "Cleo" (gallery g494e1cf282, fetch), taken 0  [LEFT OUT: its project sync failed its check; project sync; script, contacts nothing it names]"#,
        r#"  gi_g494e1cf282_sleep  v4  "Sleep" (gallery g494e1cf282, fetch)  [FAILED, an earlier version stays listed]"#,
        "  gj_g494e1cf282_sync  v0  (gallery g494e1cf282, fetch)  [FAILED]",
        "2 looks of people, 1 of galleries:",
        r#"  lo_aaaaaaaaaaaa  v2  "Harbour" by Ann (ann), shared 2026-01-03 00:00:00Z, taken 3"#,
        r#"  lo_bbbbbbbbbbbb  "old" by Ben (ben), shared 2026-01-02 00:00:00Z, taken 0  [NOT SHOWN: against the rules of this version]"#,
        r#"  gl_g494e1cf282_harbour  v2  "Harbour" by "Cleo" (gallery g494e1cf282, fetch), taken 6"#,
        r#"  gl_g494e1cf282_harbour  v1  "Harbour" (gallery g494e1cf282, fetch)  [FAILED, an earlier version stays listed]"#,
    ] {
        assert!(list.lines().any(|is| is == line), "{line}\n{list}");
    }
}

#[tokio::test]
async fn whatever_is_in_the_library_can_go_and_come_back() {
    let hub = Hub::new().await;
    for (id, gone, back) in [
        ("le_aaaaaaaaaaaa", "Removed le_aaaaaaaaaaaa: it is gone from the library", "every account sees it in the library again."),
        ("st_habits", "Hid st_habits: it is gone from the library", "every account sees it in the library again."),
        ("gi_g494e1cf282_sleep", "Hid gi_g494e1cf282_sleep: it is gone from the gallery", "every account sees it again while its gallery lists it."),
        (
            "gj_g494e1cf282_sync",
            "Hid gj_g494e1cf282_sync: it and every idea of its gallery that names it",
            "every account sees the ideas that name it again while its gallery lists them.",
        ),
        ("lo_aaaaaaaaaaaa", "Removed lo_aaaaaaaaaaaa: it is gone from the gallery", "every account sees it in the gallery again."),
        ("gl_g494e1cf282_harbour", "Hid gl_g494e1cf282_harbour: it is gone from the gallery", "every account sees it again while its gallery lists it."),
    ] {
        let before = hub.says("library list").await;
        assert!(hub.says(&format!("library remove {id}")).await.starts_with(gone));
        if !id.starts_with("gj_") {
            assert_ne!(hub.says("library list").await, before);
        }
        assert_eq!(hub.says(&format!("library restore {id}")).await, format!("Brought back {id}: {back}"));
        assert_eq!(hub.says("library list").await, before);
    }
    assert_eq!(hub.fails("library remove le_cccccccccccc").await, "there is no entry \"le_cccccccccccc\"");
    assert_eq!(hub.fails("library remove st_none").await, "there is no starter \"st_none\"");
    assert_eq!(hub.fails("library restore gi_product_none").await, "this hub has no idea \"gi_product_none\"");
    assert_eq!(hub.fails("library restore gj_product_none").await, "this hub has no project \"gj_product_none\" of a gallery");
    assert_eq!(hub.fails("library remove gl_product_none").await, "this hub has no look \"gl_product_none\" of a gallery");
    assert_eq!(hub.fails("library remove lo_cccccccccccc").await, "nobody shares a look \"lo_cccccccccccc\"");
    assert!(hub.fails("library remove runs").await.starts_with("\"runs\" is no id of the library: an entry is le_ and 12 characters"));
}

#[tokio::test]
async fn an_operator_sees_how_it_goes_with_the_galleries() {
    let hub = Hub::new().await;
    let list = hub.says("galleries").await;
    let (_, other) = list.split_once("\ng494e1cf282").unwrap();
    let expected = r#"  https://ideas.example.org/gallery
  ideas: 1 listed, 1 failed
  looks: 1 listed, 1 failed
  asked 2026-01-05 00:00:00Z, last answered never
  failed 2026-01-05 00:00:00Z: unreachable: nobody answers

1 idea was not taken:
  gi_g494e1cf282_sleep (fetch, v4), judged 2026-01-05 00:00:00Z; an earlier version stays listed:
    sleep: It is too large.
    sleep/index.html:7: It asks\nothers.

1 project was not taken:
  gj_g494e1cf282_sync (fetch), judged 2026-01-05 00:00:00Z:
    projects/sync/lock.txt:1: It has no hash.

1 look was not taken:
  gl_g494e1cf282_harbour (fetch, v1), judged 2026-01-05 00:00:00Z; an earlier version stays listed:
    looks/harbour.json: It is older.

1 idea is left out for their project:
  gi_g494e1cf282_sleep (fetch, v3): its project sync failed its check"#;
    assert_eq!(other, expected);
    let first = "No App at the gallery's host (compose.gallery.yaml): people share a tile with everyone by a download.
product  the product's own gallery, from the build only (PRODUCT_GALLERY_URL is not set)\n  ideas: ";
    assert!(list.starts_with(first), "{list}");

    assert_eq!(hub.says("galleries fetch").await, "Asked for a round of 1 gallery: the hub fetches within 30 seconds; `galleries` shows how it went.");
    assert!(hub.says("galleries").await.contains("last answered never, a round asked for 20"));
    assert_eq!(hub.says("galleries hide g494e1cf282").await, "Hid the gallery g494e1cf282: none of its ideas and looks is shown to anyone now, across fetches and updates.");
    assert!(hub.says("galleries").await.contains("\ng494e1cf282  https://ideas.example.org/gallery  [HIDDEN]\n"));
    assert_eq!(hub.says("galleries show g494e1cf282").await, "Showed the gallery g494e1cf282 again.");
    assert!(!hub.says("galleries").await.contains("HIDDEN"));
    assert_eq!(hub.fails("galleries hide g0000000000").await, "this hub does not follow a gallery \"g0000000000\" (GALLERIES)");
    assert_eq!(hub.does("galleries hide ideas").await.0, 2);

    let none = Hub { env: [("MODE", "server"), ("DATA_DIR", hub.data.path().to_str().unwrap()), ("GALLERIES", "none")].into_iter().collect(), data: hub.data };
    let follows_none = "This hub follows no gallery (GALLERIES=none): no idea of any gallery is shown, the build's included.";
    assert!(none.says("galleries").await.ends_with(&format!("\n{follows_none}")));
}

#[tokio::test]
async fn an_operator_sees_how_the_app_stands_that_proposes_tiles() {
    let Hub { data, .. } = Hub::new().await;
    let env = [("MODE", "server"), ("DATA_DIR", data.path().to_str().unwrap()), ("GALLERIES", "none"), ("GALLERY_APP_ID", "4242"), ("GALLERY_APP_KEY_FILE", "/nowhere/key.pem")];
    let hub = Hub { env: env.into_iter().collect(), data };
    let says = async || hub.says("galleries").await.rsplit_once('\n').unwrap().0.to_owned();
    let to = "Proposing tiles to andretheile/tilee-gallery through the gallery's GitHub App 4242 (GALLERY_APP_ID)";
    assert_eq!(says().await, format!("{to}: the name it acts under is not known yet.\n  proposals: none"));
    let kit = open(&hub.env);
    let stands = r#"
        INSERT INTO gallery_account VALUES (1, 'tilee-gallery[bot]', NULL, '2026-01-05T08:00:00.000Z', '{"code":"token","status":403,"detail":"no \u001b[31mright","at":"2026-01-05T08:00:00.000Z"}');
        INSERT INTO gallery_proposals (id, handle, entry_version, name, idea_version, title, files, hash, consent, made_by, made_at, state)
          SELECT 'gp_' || value, 'x', 1, 'x', 1, 'x', '[]', 'x', '6', 'x', '2026-01-05T08:00:00.000Z', value FROM json_each('["waiting","sent"]');"#;
    kit.change_all(|all| Ok(all.db().execute_batch(stands)?)).await.unwrap();
    kit.close().await;
    let stands = "  It does not work now: token 403, no \\u001b[31mright.\n  proposals: 1 sent, 1 waiting";
    assert_eq!(says().await, format!("{to}: it acts as tilee-gallery[bot], as the host said 2026-01-05 08:00:00Z.\n{stands}"));
}

#[tokio::test]
async fn a_script_is_taken_down_with_its_bytes() {
    let hub = Hub::new().await;
    let list = hub.says("mirror").await;
    assert!(list.starts_with("Kept: 2 of 20000 (0%) files, 6.0 MB of 2048.0 MB (0%).\nFetched today (UTC): 0 of 5000 (0%) fetches, "), "{list}");
    assert!(list.ends_with("Blocked: nothing."), "{list}");
    assert_eq!(hub.says("mirror list").await, list);

    let blocked = "Blocked /npm/a@1.0.0/a.js: its bytes are removed. The hub answers 404 for it and fetches it no more; a tile that names it says so on its board.
Blocked with it, for having the same bytes: /npm/a@1.0.0/b.js.
The hub keeps these bytes under no other path either: a path fetched later with them is blocked too.";
    assert_eq!(hub.says("mirror block /npm/a@1.0.0/a.js").await, blocked);
    assert!(hub.says("mirror block /npm/a@1.0.0/a.js").await.starts_with("Blocked /npm/a@1.0.0/a.js: it was blocked already. The hub"));
    assert!(hub.says("mirror").await.ends_with("Blocked (2):\n  /npm/a@1.0.0/a.js\n  /npm/a@1.0.0/b.js"));
    assert!(hub.fails("mirror block /etc/passwd").await.starts_with("\"/etc/passwd\" is no path of a code host's file"));
    assert_eq!(hub.says("mirror unblock /npm/a@1.0.0/b.js").await, "Unblocked /npm/a@1.0.0/a.js, /npm/a@1.0.0/b.js: fetched again for whoever names them.");
    assert_eq!(hub.fails("mirror unblock /npm/a@1.0.0/b.js").await, "\"/npm/a@1.0.0/b.js\" is not blocked");
}

#[tokio::test]
async fn nothing_names_an_account_that_is_deleted() {
    let hub = Hub::new().await;
    let kit = open(&hub.env);
    let left = kit.change_all(|all| {
        for (id, user, state) in [("waits", "1", "waiting"), ("sent", "1", "merged"), ("for", "2", "sent")] {
            let sql = r#"INSERT INTO gallery_proposals (id, user_id, handle, entry_id, entry_version, name, idea_version, title, files, hash, consent, made_by, made_at, state, project)
                         VALUES (?, ?2, 'h' || ?2, 'le_aaaaaaaaaaaa', 1, 'runs', 1, 'Runs', '["f"]', 'hash', 'c', '1', '', ?, '{"name":"sync","files":["f"]}')"#;
            all.db().execute(sql, [id, user, state])?;
        }
        // Somebody else's entry, which this account offered for them.
        all.db().execute("UPDATE library_versions SET offered_by = '1' WHERE entry_id = 'le_bbbbbbbbbbbb'", [])?;
        all.db().execute("UPDATE look_offers SET offered_by = '1' WHERE user_id = '2'", [])?;
        forget(all, "1")?;
        all.db().execute("DELETE FROM users WHERE id = '1'", [])?;
        let read = |sql: &str| -> rusqlite::Result<Vec<String>> { all.db().prepare(sql)?.query_map([], |row| row.get(0))?.collect() };
        let proposals = read("SELECT json_array(id, user_id, handle, entry_id, made_by, files, project, hash) FROM gallery_proposals ORDER BY id")?;
        Ok((proposals, read("SELECT entry_id || ' ' || offered_by FROM library_versions UNION ALL SELECT id || ' ' || offered_by FROM look_offers")?))
    });
    let (proposals, offered) = left.await.unwrap();
    assert_eq!(
        proposals,
        [
            r#"["for","2","h2","le_aaaaaaaaaaaa","2","[\"f\"]","{\"name\":\"sync\",\"files\":[\"f\"]}","hash"]"#,
            r#"["sent",null,"",null,"","[]","{\"name\":\"sync\",\"files\":[]}","hash"]"#
        ]
    );
    assert_eq!(offered, ["le_bbbbbbbbbbbb 2", "lo_bbbbbbbbbbbb 2"]);
    kit.close().await;
}
