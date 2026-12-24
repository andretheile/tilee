//! What a container is refused for, and what is left of root once it runs.

use crate::container::{Container, RUNNER, Start, eventually};

#[test]
#[ignore = "needs root"]
fn after_the_start_nobody_is_root_and_nobody_has_a_right() {
    let container = Container::workspace();
    // The tests' own look is the only root left.
    let looks = "for process in /proc/[0-9]*; do pid=${process#/proc/}; [ $pid = $$ ] || awk -v pid=$pid '/^(Uid|Gid|CapInh|CapPrm|CapEff|CapAmb|NoNewPrivs)/ { line = line \" \" $1 $2 \"/\" $3 \"/\" $4 } \
                 END { print pid line }' $process/status 2>/dev/null; done";
    let mut seen = 0;
    for line in container.sh(looks).lines().filter(|line| line.contains("Uid")) {
        assert!(!line.contains("Uid:0/") && !line.contains("/0 Gid") && !line.contains("Gid:0/"), "{line}");
        for right in ["CapInh", "CapPrm", "CapEff", "CapAmb"] {
            assert!(line.contains(&format!("{right}:0000000000000000")), "{line}");
        }
        assert!(line.contains("NoNewPrivs:1"), "{line}");
        seen += 1;
    }
    assert!(seen > 30, "{seen}");

    // The runner is the container's command, with what only root could make.
    assert_eq!(container.sh("tr '\\0' ' ' < /proc/1/cmdline"), "/usr/bin/tini -- /opt/board/bin/stand-in runner ");
    container.wait_for("handed Workspace Ready /home/runner/.board/workspace-token");
    assert_eq!(container.sh("stat -c '%U %G %a' /run/board/runner/board.sock /run/board/work/exec.sock"), "root ask-runner 660\nroot ask-work 660\n");
    let env = container.sh("tr '\\0' '\\n' < /proc/1/environ | sort");
    assert_eq!(env, "HOME=/home/runner\nLANG=C.UTF-8\nLOGNAME=runner\nPATH=/opt/board/shim:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin\nUSER=runner\n");
    assert_eq!(container.sh("readlink /proc/1/cwd; grep Groups /proc/1/status | wc -w"), "/workspace\n36\n");
    // Nobody can watch a service, or hold it.
    for user in ["work", "script", "project1", "claude", "runner"] {
        let pid = container.sh("pgrep -f '[s]erve work'").trim().to_owned();
        assert!(container.run(user, &["cat", &format!("/proc/{pid}/environ")]).err.contains("Permission denied"), "{user}");
    }
}

#[test]
#[ignore = "needs root"]
fn a_container_with_the_wrong_rights_does_not_start() {
    let refusal = |rights: &str, privileges: &str, env: &str| Start { rights, privileges, env, ..Start::default() }.refusal();
    let right = Start::default().rights;
    for (said, expected) in [
        (refusal(&format!("{right},+sys_ptrace"), "--no-new-privs", ""), "but also has the right number 19 (see capabilities(7)). Start it with --cap-drop ALL"),
        (refusal(",+setuid,+setgid", "--no-new-privs", ""), "the container lacks NET_ADMIN; add it with --cap-add"),
        (refusal(right, "", ""), "the container needs --security-opt no-new-privileges:true"),
        (refusal(right, "--no-new-privs --reuid=1001 --clear-groups", ""), "the container must start as root (it gives that up at once)"),
        (refusal(right, "--no-new-privs", "BOARD_TOKEN=x"), "the workspace token is in the container's environment"),
        (Start { args: &[], ..Start::default() }.refusal(), "it is told no command"),
    ] {
        assert!(said.starts_with("board-start: ") && said.contains(expected) && said.lines().count() == 1, "{said}");
    }
}

#[test]
#[ignore = "needs root"]
fn volumes_that_are_not_prepared_are_not_touched() {
    let refusal = |before: &str| Start { before, ..Start::default() }.refusal();
    for (before, expected) in [
        ("rm /home/.board-homes", "the home volume is not prepared for this image (/home/.board-homes is missing). Prepare it with: scripts/add-workspace <handle> --recreate."),
        ("echo '{\"layout\": \"users\", \"phase\": \"moving\"}' > /home/.board-homes", "/home/.board-homes says {\"layout\": \"users\", \"phase\": \"moving\"}, not layout"),
        ("echo no > /home/.board-homes", "says no, not layout"),
        ("rm -r /home/codex", "the home folder /home/codex is missing"),
        ("chown claude /home/codex", "/home/codex must be a folder of codex"),
        ("rm -r /home/codex && ln -s /home/claude /home/codex", "/home/codex must be a folder of codex"),
        ("mkdir -m 0755 /home/another", "/home/another is no home of this image and is open to others"),
        ("chgrp root /workspace", "/workspace must belong to the group repo"),
        ("chmod 0755 /workspace", "/workspace must belong to the group repo"),
        ("chmod 0755 /run/board/work && chown work /run/board/work", "/run/board/work must be a folder of root and the group ask-work"),
        ("gpasswd -d work repo >/dev/null; groupdel -f ask-quiet", "/run/board/quiet must be a folder of root and the group ask-quiet"),
        ("ln -sf /bin/false /usr/sbin/nft", "could not set the packet filter that keeps quiet from the network"),
        // One that says yes and does nothing.
        ("ln -sf /bin/true /usr/sbin/nft", "the packet filter that keeps quiet from the network is not in place"),
    ] {
        let said = refusal(before);
        assert!(said.starts_with("board-start: ") && said.contains(expected), "{before}: {said}");
    }
    // Closed folders of somebody else and links say nothing about it, and an open home of its own is told.
    let container = Start { before: "mkdir -m 0700 /home/another && ln -s /etc /home/link && chmod 0755 /home/claude", ..Start::default() }.container();
    assert!(container.log().contains("start.home-open home=/home/claude mode=0o755"), "{}", container.log());
}

#[test]
#[ignore = "needs root"]
fn a_workspace_starts_without_a_file_space_and_says_so() {
    for (before, state, said) in [
        ("umount /files/kept && umount /files", "Missing", "start.files-missing path=/files"),
        ("chgrp root /files", "NotPrepared", "start.files-not-prepared path=/files"),
        ("umount /files/kept && chmod 0755 /files /run/board/work", "Ready", "start.files-kept-missing path=/files/kept"),
    ] {
        let container = Start { before, ..Start::default() }.container();
        container.wait_for(&format!("handed Workspace {state}"));
        assert!(container.log().contains(said), "{}", container.log());
        if state == "Ready" {
            assert_eq!(container.sh("stat -c %a /files /run/board/work"), "2775\n2750\n");
        }
    }
}

const CONNECTOR: [&str; 3] = ["--connector", RUNNER[0], RUNNER[1]];
const TOKEN: &str = "install -d -m 0700 -o runner -g runner /home/runner/.board; install -m 0600 -o runner -g runner /dev/null /home/runner/.board/connector-token; ";

fn connector(rules: &str) -> Container {
    let before = format!("{TOKEN} printf '%s' '{rules}' > /home/runner/.board/home-rules.json; chown runner:runner /home/runner/.board/home-rules.json");
    Start { before: &before, args: &CONNECTOR, ..Start::default() }.container()
}

#[test]
#[ignore = "needs root"]
fn a_connector_has_the_services_of_its_tiles_and_no_other() {
    let container = Start { before: TOKEN, args: &CONNECTOR, ..Start::default() }.container();
    container.wait_for("handed Connector Missing /home/runner/.board/connector-token");
    assert_eq!(
        container.sh("ls /run/board/*/*.sock"),
        "/run/board/home1/exec.sock\n/run/board/home2/exec.sock\n/run/board/home3/exec.sock\n/run/board/home4/exec.sock\n/run/board/runner/board.sock\n/run/board/work/exec.sock\n"
    );
    assert!(container.log().contains("start.home-rules tiles=none"));
    // A tile starts with an empty home, and `work` fetches packages with any program.
    container.script("home1", "echo x > ~/left");
    assert_eq!(container.script("home1", "ls -A ~; id -un").out, "tmp\nhome1\n");
    assert_eq!(container.script("work", "id -un").out, "work\n");

    for (before, expected) in [
        ("", "the connector's token is not in /home/runner/.board/connector-token. Save it in the file connector-token"),
        (
            "install -d -m 0700 -o runner /home/runner/.board; install -m 0600 /dev/null /home/runner/.board/connector-token",
            "is there, but the runner cannot read it (Permission denied)",
        ),
        ("install -d -m 0700 -o runner /home/runner/.board/connector-token", "is there, but the runner cannot read it"),
    ] {
        let said = Start { before, args: &CONNECTOR, ..Start::default() }.refusal();
        assert!(said.contains(expected), "{before}: {said}");
    }
}

#[test]
#[ignore = "needs root"]
fn a_tile_at_home_reaches_what_its_rules_name_and_nothing_when_they_are_not_right() {
    let container = connector(r#"{"version":1,"tiles":[{"widget":"lamps","user":"home2","reaches":{"bridge":"192.168.1.20","all":"10.1.0.0/16"}}]}"#);
    assert!(container.log().contains("start.home-rules tiles=lamps:home2"), "{}", container.log());
    for address in ["192.168.1.20", "192.168.1.21", "10.1.2.3", "8.8.8.8"] {
        container.sh(&format!("ip address add {address}/32 dev lo"));
        container.serve("root", &format!("{address}:80"));
    }
    let reached = |user: &str| ["192.168.1.20", "192.168.1.21", "10.1.2.3", "8.8.8.8"].map(|address| container.connect(user, &format!("{address}:80")) == "uid 0");
    assert_eq!(reached("home2"), [true, false, true, false]);
    assert_eq!(reached("home1"), [false; 4]);
    assert_eq!(reached("work"), [false, false, false, true]);
    assert_eq!(reached("runner"), [true; 4]);

    for rules in ["no", r#"{"version":1,"tiles":[{"widget":"lamps","user":"home2","reaches":{"out":"8.8.8.8"}}]}"#] {
        let container = connector(rules);
        assert!(
            container.log().contains("start.rules-refused file=/home/runner/.board/home-rules.json") && container.log().contains("start.home-rules tiles=none"),
            "{}",
            container.log()
        );
        assert_eq!(container.sh("cat /home/runner/.board/home-rules.json.refused; ls /home/runner/.board"), format!("{rules}connector-token\nhome-rules.json.refused\n"));
    }
    eventually("the first one still runs", || container.sh("pgrep -c -f '[s]erve home'").trim() == "4");
}
