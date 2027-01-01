//! Which user reaches what over the network, in a workspace.

use serde_json::json;

use crate::container::{Container, Start};

/// Whether the kernel has the newer internet protocol; some computers' have not.
fn has_v6(container: &Container) -> bool {
    container.run("root", &["test", "-e", "/proc/net/if_inet6"]).code == 0
}

/// Whether nobody was reached. A kernel may lose its own refusal over the newer protocol: then whoever connects
/// waits, and hears nothing.
fn is_refused(said: &str, address: &str) -> bool {
    said == "ConnectionRefused" || address.starts_with('[') && said == "TimedOut"
}

#[test]
#[ignore = "needs root"]
fn an_assistants_commands_and_a_projects_reach_no_network() {
    let container = Container::workspace();
    container.sh("ip address add 8.8.8.8/32 dev lo");
    for address in ["127.0.0.1:80", "8.8.8.8:80", "[::1]:80"].into_iter().take(if has_v6(&container) { 3 } else { 2 }) {
        container.serve("root", address);
        for (user, reaches) in [
            ("work", true),
            ("script", true),
            ("runner", true),
            ("claude", true),
            ("quiet", false),
            ("project1", false),
            ("projcmd2", false),
            ("action1", false),
            ("action2", false),
            ("intake", false),
            ("browser", false),
            ("imap", false),
        ] {
            let said = container.connect(user, address);
            assert!(if reaches { said == "uid 0" } else { is_refused(&said, address) }, "{user} to {address}: {said}");
        }
    }
}

#[test]
#[ignore = "needs root"]
fn the_computers_internal_services_answer_nobody() {
    // The first of them is the name server too, as on some clouds. On a computer with systemd that file is a link into /run.
    let before = "rm -f /etc/resolv.conf; echo nameserver 169.254.169.254 > /etc/resolv.conf";
    let container = Start { before, ..Start::default() }.container();
    let to = |address: &str| {
        let (ip, _) = address.rsplit_once(':').unwrap();
        container.sh(&format!("ip address replace {} dev lo", ip.trim_matches(['[', ']'])));
        container.serve("root", address);
    };
    let users = ["work", "script", "job", "db", "claude", "opencode", "runner"];
    let all = ["169.254.169.254:80", "169.254.170.2:80", "168.63.129.16:80", "100.100.100.200:80", "[fd00:ec2::254]:80", "[fd20:ce::254]:80"];
    for address in all.into_iter().take(if has_v6(&container) { 6 } else { 4 }) {
        to(address);
        for user in users {
            let said = container.connect(user, address);
            assert!(is_refused(&said, address), "{user} to {address}: {said}");
        }
        assert_eq!(container.connect("root", address), "uid 0", "{address}");
    }
    // The hub may be in a private network between computers, with which nobody else has to do.
    to("100.64.0.9:443");
    // And names are looked up wherever the computer does it.
    to("169.254.169.254:53");
    // A network of one's own stays as it was.
    to("10.84.0.2:4400");
    for user in users {
        let shared = container.connect(user, "100.64.0.9:443");
        assert_eq!(shared, if ["runner", "opencode"].contains(&user) { "uid 0" } else { "ConnectionRefused" }, "{user}");
        assert_eq!(container.connect(user, "169.254.169.254:53"), "uid 0", "{user}");
        assert_eq!(container.connect(user, "10.84.0.2:4400"), "uid 0", "{user}");
    }
}

#[test]
#[ignore = "needs root"]
fn a_project_reaches_its_own_port_of_the_runner_and_nobody_else_there() {
    let container = Container::workspace();
    container.serve("runner", "127.0.0.1:4601");
    // Somebody was faster than the runner at this one.
    container.serve("work", "127.0.0.1:4602");
    assert_eq!(container.connect("project1", "127.0.0.1:4601"), "uid 1001");
    assert_eq!(container.connect("project2", "127.0.0.1:4601"), "ConnectionRefused");
    assert_eq!(container.connect("project2", "127.0.0.1:4602"), "TimedOut");
}

#[test]
#[ignore = "needs root"]
fn an_action_reaches_its_own_port_of_the_runner_and_nobody_else_there() {
    let container = Container::workspace();
    container.serve("runner", "127.0.0.1:4611");
    container.serve("work", "127.0.0.1:4612");
    assert_eq!(container.connect("action1", "127.0.0.1:4611"), "uid 1001");
    assert_eq!(container.connect("action2", "127.0.0.1:4611"), "ConnectionRefused");
    assert_eq!(container.connect("project1", "127.0.0.1:4611"), "ConnectionRefused");
    assert_eq!(container.connect("action2", "127.0.0.1:4612"), "TimedOut");
}

#[test]
#[ignore = "needs root"]
fn the_mail_helper_reaches_mail_servers_of_the_public_network() {
    let container = Container::workspace();
    for (address, reaches) in [
        ("8.8.8.8:993", true),
        ("[2606:4700::1]:993", true),
        ("8.8.8.8:25", false),
        ("127.0.0.1:993", false),
        ("10.0.0.1:993", false),
        ("169.254.169.254:993", false),
        ("[fd00::1]:993", false),
    ] {
        let (ip, _) = address.rsplit_once(':').unwrap();
        if ip.starts_with('[') && !has_v6(&container) {
            continue;
        }
        container.sh(&format!("ip address replace {} dev lo", ip.trim_matches(['[', ']'])));
        container.serve("root", address);
        let said = container.connect("imap", address);
        assert!(if reaches { said == "uid 0" } else { is_refused(&said, address) }, "{address}: {said}");
    }
    // The helper itself, with one that answers, though not as a mail server does, and with one that it does not reach.
    for (address, why) in [("8.8.8.8", "tls"), ("10.0.0.1", "connect")] {
        let mailbox = json!({ "op": "test", "address": address, "port": 993, "host": "imap.example.org", "user": "anna", "password": "x", "seconds": 5 });
        assert_eq!(container.helper("imap", "board-mail", &mailbox), json!({ "ok": false, "error": why }), "{address}");
    }
}

#[test]
#[ignore = "needs root"]
fn the_server_of_a_cli_answers_its_own_user_alone() {
    let container = Container::workspace();
    container.sh("ip address add 172.20.0.5/32 dev lo");
    container.serve("opencode", "0.0.0.0:4096");
    for address in ["127.0.0.1:4096", "172.20.0.5:4096"] {
        assert_eq!(container.connect("opencode", address), "uid 1012");
        std::thread::scope(|scope| {
            for user in ["work", "claude", "script", "runner", "root"] {
                let container = &container;
                scope.spawn(move || assert_eq!(container.connect(user, address), "TimedOut", "{user} to {address}"));
            }
        });
    }
    // The kernel itself answers for a listener when it is told to use cookies, and names nobody then.
    container.sh("echo 2 > /proc/sys/net/ipv4/tcp_syncookies");
    for user in ["work", "opencode"] {
        assert_eq!(container.connect(user, "127.0.0.1:4096"), "TimedOut", "{user}");
    }
}
