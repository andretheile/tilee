use serde_json::json;

use super::*;
use crate::Language;

/// A setting read from the entry of a contract, or the reason without the place it stands at.
fn setting(entry: Value) -> Result<Setting, String> {
    Setting::try_from(entry).map_err(|why| why.split_once("): ").map_or(why.clone(), |(_, rule)| rule.to_owned()))
}

/// What a setting reads as, in the one form that is kept.
fn written(entry: Value) -> Value {
    serde_json::to_value(setting(entry).unwrap()).unwrap()
}

fn found(sections: Value) -> Value {
    json!({ "found": true, "file": "coach/contract.toml", "sections": sections })
}

/// The commands of a contract, or why they do not count.
fn commands(list: Value, exit_codes: Value) -> Result<Commands, String> {
    let sections = json!({
        "assistant": { "commands": list },
        "exit_codes": exit_codes,
        "tables": ["planned_workouts", "races"],
        "forbidden": {
            "[database].migrate": ["coach", "db", "migrate", "--json"],
            "[commands].login_code": ["coach", "sync", "login", "--code", "-", "--json"],
            "[commands].sync_once": null,
            "[commands].backfill": ["coach", "sync", "backfill", "{since}", "--json"],
        },
    });
    let (contract, _) = Contract::read(&found(sections), &["coach".to_owned()]);
    contract.commands().map(|commands| commands.unwrap().clone()).map_err(str::to_owned)
}

/// One command, with some of its fields other ones.
fn command(fields: Value) -> Value {
    let mut command =
        json!({ "name": "plan-add", "argv": ["coach", "plan", "add"], "summary": "Adds a planned workout", "writes": true, "tables": ["planned_workouts"], "timeout_s": 20 });
    command.as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
    command
}

#[track_caller]
fn refused<T: std::fmt::Debug>(read: Result<T, String>, rule: &str) {
    let why = read.expect_err(rule);
    assert!(why.contains(rule), "{why}");
}

#[test]
fn a_setting_has_one_form_whatever_its_contract_wrote() {
    for (entry, read) in [
        (json!({ "env": "X_NAME", "type": "string", "default": "" }), json!({ "env": "X_NAME", "type": "text", "default": "", "max_length": 120 })),
        (json!({ "env": "X_N", "type": "int", "default": 10, "min": 0.0 }), json!({ "env": "X_N", "type": "number", "default": "10", "min": 0 })),
        (json!({ "env": "X_ON", "type": "bool", "default": false }), json!({ "env": "X_ON", "type": "switch", "default": "false" })),
        (json!({ "env": "X_TZ", "type": "iana_timezone", "default": "Europe/Berlin" }), json!({ "env": "X_TZ", "type": "time_zone", "default": "Europe/Berlin" })),
        (json!({ "env": "X_L", "type": "language", "default": "de-AT" }), json!({ "env": "X_L", "type": "language", "default": "de-AT" })),
        (
            json!({ "env": "X_A", "type": "text", "label": " Name ", "description": "The name.", "advanced": true }),
            json!({ "env": "X_A", "type": "text", "max_length": 120, "label": { "en": "Name" }, "help": { "en": "The name." }, "advanced": true }),
        ),
        (
            json!({ "env": "X_C", "type": "choice", "default": "", "advanced": false, "choices": [{ "value": "f", "label": { "de": "Weiblich", "en": "Female" } }, { "value": "m", "label": "Male" }] }),
            json!({ "env": "X_C", "type": "choice", "default": "", "choices": [{ "value": "f", "label": { "en": "Female", "de": "Weiblich" } }, { "value": "m", "label": { "en": "Male" } }] }),
        ),
        (
            json!({ "env": "X_S", "type": "choices", "default": ["swim", "run"], "choices": [{ "value": "run" }, { "value": "ride" }, { "value": "swim" }] }),
            json!({ "env": "X_S", "type": "choices", "default": "run,swim", "choices": [{ "value": "run" }, { "value": "ride" }, { "value": "swim" }] }),
        ),
        (
            json!({ "env": "X_CYCLE", "type": "switch", "default": "false", "consent": "health" }),
            json!({ "env": "X_CYCLE", "type": "switch", "default": "false", "consent": "health" }),
        ),
    ] {
        assert_eq!(written(entry), read);
        assert_eq!(written(read.clone()), read);
    }
}

#[test]
fn a_setting_that_breaks_a_rule_says_which() {
    let text = |fields: Value| {
        let mut entry = json!({ "env": "X_A", "type": "text" });
        entry.as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
        setting(entry)
    };
    let values = |n: usize| (0..n).map(|i| json!({ "value": format!("v{i}") })).collect::<Vec<_>>();
    refused(setting(json!("X_A")), "the setting: must be a table");
    refused(text(json!({ "type": "date" })), "\"type\" is \"date\"; it must be one of text, number, switch, choice, choices, time_zone, language (or the older string");
    refused(
        text(json!({ "colour": "red" })),
        "has \"colour\", which a setting of the type text does not have (it takes env, type, default, label, help, description, advanced, max_length)",
    );
    refused(text(json!({ "consent": "health" })), "has \"consent\"");
    refused(text(json!({ "type": "number", "choices": [] })), "has \"choices\"");
    refused(text(json!({ "help": "a", "description": "b" })), "has both \"help\" and \"description\"");
    refused(text(json!({ "help": null })), "\"help\" must be a text, or a table by language");
    refused(text(json!({ "label": { "de": "Name" } })), "\"label\" must have the English text");
    refused(text(json!({ "label": { "en": "Name", "english": "x" } })), "\"english\", which is not a language");
    refused(text(json!({ "label": "x".repeat(61) })), "\"label\" must be at most 60 characters");
    refused(text(json!({ "help": { "en": "x".repeat(300), "de": "y".repeat(301) } })), "\"help\".de must be at most 300 characters");
    refused(text(json!({ "max_length": 201 })), "\"max_length\" must be a whole number from 1 to 200");
    refused(text(json!({ "max_length": "20" })), "\"max_length\" must be a whole number from 1 to 200");
    refused(text(json!({ "max_length": 10, "default": "x".repeat(11) })), "\"default\" must be at most 10 characters");
    refused(text(json!({ "advanced": "yes" })), "\"advanced\" must be true or false");
    refused(text(json!({ "type": "number", "default": 1_000_000_000 })), "\"default\" must be a whole number");
    refused(text(json!({ "type": "number", "min": 5, "max": 1 })), "\"min\" must not be more than \"max\"");
    refused(text(json!({ "type": "number", "min": 1.5 })), "\"min\" must be a whole number");
    refused(text(json!({ "type": "switch", "default": "true", "consent": "health" })), "must have default = false");
    refused(text(json!({ "type": "switch", "consent": "health" })), "must have default = false");
    refused(text(json!({ "type": "switch", "default": false, "consent": "yes" })), "\"consent\" must be \"health\" (\"yes\")");
    refused(text(json!({ "type": "choice", "choices": values(1) })), "\"choices\" must be 2 to 24 choices");
    refused(text(json!({ "type": "choices", "choices": values(25) })), "\"choices\" must be 2 to 24 choices");
    assert!(text(json!({ "type": "choice", "choices": values(24) })).is_ok());
    refused(text(json!({ "type": "choice", "choices": [{ "value": "a b" }, { "value": "c" }] })), "\"choices\"[0]: \"value\" must be 1 to 64 letters");
    refused(text(json!({ "type": "choice", "choices": [{ "value": "a" }, { "value": "a" }] })), "\"value\" is \"a\" a second time");
    refused(text(json!({ "type": "choice", "choices": [{ "value": "a", "is": 1 }, { "value": "b" }] })), "\"choices\"[0] has \"is\"");
    refused(text(json!({ "type": "choice", "choices": values(2), "default": "z" })), "must be one of the choices' values (v0, v1)");
    refused(text(json!({ "type": "time_zone", "default": "../etc" })), "\"default\" must be a time zone's name");
    refused(text(json!({ "type": "language", "default": "Deutsch" })), "\"default\" must be a language");
}

#[test]
fn no_setting_has_a_name_that_changes_how_programs_run() {
    for name in [
        "BOARD_TIME_ZONE",
        "PATH",
        "HOME",
        "LANG",
        "TZ",
        "PGHOST",
        "PYTHONPATH",
        "LC_ALL",
        "PROJECT_SCHEMA",
        "NO_PROXY",
        "HTTPS_PROXY",
        "MY_PROXY_URL",
        "REQUESTS_CA_BUNDLE",
        "SSL_CERT_FILE",
        "LD_PRELOAD",
        "NODE_OPTIONS",
        "GIT_DIR",
        "CLAUDE_X",
    ] {
        assert!(SettingName::try_from(name).unwrap_err().to_string().starts_with(name), "{name}");
    }
    for name in ["lower", "X", "1X", "X-Y", ""] {
        refused(setting(json!({ "env": name, "type": "text" })), &format!("\"env\" \"{name}\" is not a name of an environment variable"));
    }
    refused(setting(json!({ "type": "text" })), "\"env\" \"nothing\" is not a name");
    assert!(SettingName::try_from("COACH_TZ").is_ok());
}

/// The page checks a value while it is typed; it is held to the same cases in `runner/test/project-settings.test.ts`.
#[test]
fn a_value_is_checked_as_the_page_does() {
    #[derive(Deserialize)]
    struct Cases {
        settings: HashMap<String, Setting>,
        values: Vec<Case>,
    }
    #[derive(Deserialize)]
    struct Case {
        setting: String,
        given: Value,
        value: Option<String>,
        problem: Option<String>,
    }
    let cases: Cases = serde_json::from_str(include_str!("../../../../../docs/test-vectors/project-settings.json")).unwrap();
    assert!(cases.values.len() > 40);
    for Case { setting, given, value, problem } in cases.values {
        assert_eq!(cases.settings[&setting].check(&given), value.ok_or(problem.unwrap_or_default()), "{setting}: {given}");
    }
}

#[test]
fn a_program_gets_the_persons_value_or_the_default_or_the_accounts() {
    let account = FromAccount { time_zone: "Europe/Berlin", language: Language::De };
    let given = |entry: Value, set: Option<&str>| {
        let Given { value, from } = setting(entry).unwrap().given(set, account);
        (value, from)
    };
    let name = || json!({ "env": "X_NAME", "type": "text", "default": "Ondrix", "max_length": 10 });
    assert_eq!(given(name(), Some("Kai")), ("Kai".to_owned(), Origin::Person));
    assert_eq!(given(name(), Some("")), (String::new(), Origin::Person));
    assert_eq!(given(name(), None), ("Ondrix".to_owned(), Origin::Default));
    assert_eq!(given(name(), Some("Kai the very long")), ("Ondrix".to_owned(), Origin::Unfit));
    let home = || json!({ "env": "X_HOME", "type": "text" });
    assert_eq!(given(home(), Some("Lisbon")), ("Lisbon".to_owned(), Origin::Person));
    assert_eq!(given(home(), Some("")), (String::new(), Origin::Missing));
    assert_eq!(given(home(), None), (String::new(), Origin::Missing));
    assert_eq!(given(json!({ "env": "X_TZ", "type": "time_zone" }), Some("America/New_York")), ("Europe/Berlin".to_owned(), Origin::Account));
    assert_eq!(given(json!({ "env": "X_L", "type": "language", "default": "en" }), None), ("de".to_owned(), Origin::Account));
    assert!(setting(home()).unwrap().is_required());
    assert!(!setting(json!({ "env": "X_TZ", "type": "time_zone" })).unwrap().is_required());
}

#[test]
fn the_settings_of_a_contract_have_their_bounds_together() {
    let read = |section: Value| Settings::try_from(section);
    let many = |n: usize, entry: Value| {
        let all = (0..n).map(|i| {
            let mut entry = entry.clone();
            entry["env"] = json!(format!("X_S{i}"));
            entry
        });
        json!({ "optional": all.collect::<Vec<_>>() })
    };
    assert_eq!(read(json!({})), Ok(Settings::default()));
    assert_eq!(read(many(32, json!({ "type": "text" }))).unwrap().all.len(), 32);
    refused(read(many(33, json!({ "type": "text" }))), "has 33 entries; a project has at most 32 settings");
    refused(read(json!([])), "[settings] must be a table");
    refused(read(json!({ "optional": {} })), "[settings].optional must be a list of tables");
    refused(read(json!({ "no_dotenv_env": "PATH" })), "[settings].no_dotenv_env: PATH is a variable");
    refused(read(json!({ "optional": [{ "env": "X_A", "type": "text" }, { "env": "X_A", "type": "int" }] })), "[settings].optional[1]: X_A is declared a second time");

    let big = json!({ "type": "text", "max_length": 200, "default": "x".repeat(200) });
    let most = read(many(20, big.clone())).unwrap();
    refused(read(many(21, big)), "[settings]: the defaults: the values together are 4200 bytes, more than the 4096");
    // What the person sets takes the place of a default.
    assert_eq!(most.check_together(|_| Some("")), Ok(()));
    let long = "ü".repeat(103);
    refused(most.check_together(|_| Some(&long)), "the values together are 4120 bytes");

    let words: HashMap<_, _> = ["en", "de", "fr", "it", "es", "nl", "pt", "sv"].map(|language| (language, "h".repeat(300))).into();
    refused(read(many(32, json!({ "type": "text", "help": words }))), "more than the 64 KB");
}

#[test]
fn a_contracts_other_variables_are_no_settings() {
    let names = json!({ "[secrets].env": ["X_PASSWORD"], "[database].env": "X_DATABASE_URL", "[disk].token_dir_env": null });
    let read = |settings: Value| Contract::read(&found(json!({ "settings": settings, "names": names.clone() })), &[]);
    for (name, place) in [("X_PASSWORD", "[secrets].env"), ("X_DATABASE_URL", "[database].env")] {
        let (contract, _) = read(json!({ "optional": [{ "env": name, "type": "text" }] }));
        assert!(contract.settings().unwrap_err().contains(&format!("{name} is named in {place} of the same contract")));
        let (contract, _) = read(json!({ "no_dotenv_env": name }));
        assert!(contract.settings().unwrap_err().contains(&format!("{name} is named in {place}")));
    }
    // A contract of today lists its switch for a .env file among its settings.
    let (contract, notes) =
        read(json!({ "no_dotenv_env": "X_NO_DOTENV", "optional": [{ "env": "X_NO_DOTENV", "type": "bool", "default": "0" }, { "env": "X_A", "type": "text" }] }));
    let settings = contract.settings().unwrap().unwrap();
    assert_eq!(serde_json::to_value(settings).unwrap(), json!({ "no_dotenv_env": "X_NO_DOTENV", "optional": [{ "env": "X_A", "type": "text", "max_length": 120 }] }));
    assert_eq!(notes.len(), 1);
    assert!(notes[0].starts_with("X_NO_DOTENV is the contract's no_dotenv_env"));
}

#[test]
fn a_command_is_one_of_the_packages_own() {
    let read =
        commands(json!([command(json!({})), { "name": "plan-show", "argv": ["coach", "plan", "show"], "summary": " Shows the plan " }]), json!({ "ok": 0, "busy": 5 })).unwrap();
    let sent = serde_json::to_value(&read).unwrap();
    assert_eq!(
        sent,
        json!({
            "scripts": ["coach"],
            "commands": [command(json!({})), { "name": "plan-show", "argv": ["coach", "plan", "show"], "summary": "Shows the plan", "writes": false, "tables": [], "timeout_s": 30 }],
            "exit_codes": { "busy": 5, "ok": 0 },
        })
    );
    assert_eq!(read.get("plan-show").unwrap().timeout, 30);
    // The old hub kept a hash with each.
    let mut kept = sent.clone();
    kept["commands"][0]["digest"] = json!("a".repeat(64));
    assert_eq!(serde_json::from_value::<Commands>(kept).unwrap(), read);

    let argv = |argv: Value| commands(json!([command(json!({ "argv": argv }))]), Value::Null);
    for word in ["sql", "eval", "EXEC", "--eval", "repl"] {
        refused(argv(json!(["coach", word])), "never runs a text, a query or a file");
    }
    for word in [json!("{day}"), json!("../x"), json!("-c"), json!(""), json!("--"), json!("---x"), json!(1), json!("x".repeat(41))] {
        refused(argv(json!(["coach", word])), "never a placeholder or a path");
    }
    refused(argv(json!(["other", "x"])), "which is none of the package's own console scripts (coach)");
    refused(argv(json!([])), "must be 1 to 6 words");
    refused(argv(json!(["coach", "a", "b", "c", "d", "e", "f"])), "must be 1 to 6 words");
    // What needs the network, secrets or the schema, what begins it, and what goes beyond it.
    for words in [json!(["coach", "db", "migrate"]), json!(["coach", "db"]), json!(["coach", "sync", "login"]), json!(["coach", "sync", "backfill", "now"]), json!(["coach"])] {
        refused(argv(words), "which needs the network or secrets or changes the schema");
    }
    assert!(argv(json!(["coach", "sync", "status"])).is_ok());

    for program in ["python3", "python3.12", "sh", "Bash", "env", "node", "uv", "git", "board", "r"] {
        let sections = json!({ "assistant": { "commands": [command(json!({ "argv": [program, "x"] }))] } });
        let (contract, _) = Contract::read(&found(sections), &[program.to_owned()]);
        assert!(contract.commands().unwrap_err().contains("an interpreter, a shell or a program of the workspace's"), "{program}");
    }
}

#[test]
fn a_list_of_commands_has_its_bounds() {
    let one = |fields: Value| commands(json!([command(fields)]), Value::Null);
    let many = |n: usize| (0..n).map(|i| command(json!({ "name": format!("c{i}"), "argv": ["coach", format!("w{i}")] }))).collect::<Vec<_>>();
    assert_eq!(commands(json!(many(24)), Value::Null).unwrap().all.len(), 24);
    assert_eq!(commands(Value::Null, Value::Null).unwrap().all, []);
    refused(commands(json!(many(25)), Value::Null), "has 25 entries; at most 24");
    refused(commands(json!([command(json!({})), command(json!({ "argv": ["coach", "plan", "move"] }))]), Value::Null), "the name plan-add is there a second time");
    refused(commands(json!([command(json!({})), command(json!({ "name": "plan", "argv": ["coach", "plan"] }))]), Value::Null), "begin alike (coach plan)");
    refused(one(json!({ "name": "Plan_Add" })), "\"name\" must be 1 to 32");
    refused(one(json!({ "name": "1st" })), "\"name\" must be 1 to 32");
    refused(one(json!({ "summary": "x".repeat(121) })), "at most 120 characters");
    refused(one(json!({ "summary": " " })), "must say in a short sentence");
    refused(one(json!({ "tables": ["users"] })), "names users, which is not in [database].tables");
    refused(one(json!({ "tables": ["Users"] })), "must be a list of at most 16 table names");
    refused(one(json!({ "writes": false })), "one with writes = false changes nothing");
    refused(one(json!({ "writes": 1 })), "\"writes\" must be true or false");
    refused(one(json!({ "timeout_s": 61 })), "from 1 to 60");
    refused(one(json!({ "timeout_s": 0 })), "from 1 to 60");
    refused(one(json!({ "run": "x" })), "has \"run\", which a command does not have");
    let codes = |codes: Value| commands(json!([]), codes);
    refused(codes((0..17).map(|i| (format!("c{i}"), i)).collect()), "has 17 codes; at most 16");
    refused(codes(json!({ "ok": 256 })), "[commands.exit_codes].ok must be an exit code");
    refused(codes(json!({ "Not-A-Name": 1 })), "is not a name");
    refused(codes(json!([])), "must be a table, name = code");
}

#[test]
fn a_reason_quotes_nothing_that_hides() {
    for bad in ["a\0b", "line\nbreak", "tab\there", "right\u{202e}left", "iso\u{2066}late", "zero\u{200b}width", "tag\u{e0041}", "bell\u{7}"] {
        for entry in [
            json!({ "env": "X_A", "type": "text", "label": bad }),
            json!({ "env": "X_A", "type": "text", "help": { "en": "ok", "de": bad } }),
            json!({ "env": "X_A", "type": "text", "default": bad }),
            json!({ "env": "X_A", "type": bad }),
            json!({ "env": bad, "type": "text" }),
            json!({ "env": "X_A", "type": "text", bad: 1 }),
        ] {
            assert!(!setting(entry).unwrap_err().contains(is_hidden), "{bad:?}");
        }
        assert!(!commands(json!([command(json!({ "summary": bad }))]), Value::Null).unwrap_err().contains(is_hidden));
        assert!(!commands(json!([command(json!({ "name": bad }))]), Value::Null).unwrap_err().contains(is_hidden));
    }
    let quoted = setting(json!({ "env": "X_A", "type": format!("evil\u{202e}{}", "x".repeat(100)) })).unwrap_err();
    assert!(quoted.starts_with(&format!("\"type\" is \"evil {}…\";", "x".repeat(34))), "{quoted}");
    assert_eq!(shown(Some(&json!("x".repeat(40)))), "x".repeat(40));
    assert_eq!([Value::Null, json!(1.50), json!(true), json!([]), json!({})].map(|value| shown(Some(&value))), ["nothing", "1.5", "true", "a list", "a table"]);
}

#[test]
fn a_contract_is_kept_and_reported_in_one_form() {
    let kept = |contract: &Contract| serde_json::to_value(contract).unwrap();
    let none = json!({ "found": false, "problem": null, "settings": null, "settingsProblem": null, "commands": null, "commandsProblem": null });
    let (missing, _) = Contract::read(&json!({ "found": false }), &[]);
    assert_eq!((kept(&missing), missing.settings()), (none, Ok(None)));

    let (unreadable, _) = Contract::read(&json!({ "found": true, "problem": "coach/contract.toml is not TOML" }), &[]);
    assert_eq!(
        kept(&unreadable),
        json!({ "found": true, "problem": "coach/contract.toml is not TOML", "settings": null, "settingsProblem": null, "commands": null, "commandsProblem": null })
    );
    assert_eq!(unreadable.commands(), Err("coach/contract.toml is not TOML"));

    // A part that breaks a rule does not take the other with it.
    let sections = json!({ "settings": { "optional": [{ "env": "PGHOST", "type": "text" }] }, "assistant": { "commands": [command(json!({ "tables": [] }))] } });
    let (contract, _) = Contract::read(&found(sections), &["coach".to_owned()]);
    assert!(contract.settings().unwrap_err().contains("PGHOST starts with PG"));
    assert_eq!(contract.commands().unwrap().unwrap().all.len(), 1);
    for contract in [&missing, &unreadable, &contract] {
        assert_eq!(serde_json::from_value::<Contract>(kept(contract)).unwrap(), *contract);
    }

    // A runner may be a stranger's software: what it sends is read by the same rules.
    let mut sent = kept(&contract);
    sent["commands"]["commands"][0]["argv"] = json!(["bash"]);
    let read: Contract = serde_json::from_value(sent).unwrap();
    assert!(read.commands().unwrap_err().starts_with("the workspace sent commands the rules refuse: [assistant].commands[0] (plan-add): \"argv\" starts with bash"));

    // A package with many programs of long names makes a long reason, which is cut.
    let scripts: Vec<String> = (0..20).map(|i| format!("{i:0>60}")).collect();
    let (contract, _) = Contract::read(&found(json!({ "assistant": { "commands": [command(json!({}))] } })), &scripts);
    assert_eq!(contract.commands().unwrap_err().len(), 300);
}
