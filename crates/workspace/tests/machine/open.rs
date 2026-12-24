//! A file that a script names, opened as its user for the runner.

use crate::container::{Container, Start};

/// What the runner gets when a script names this path.
fn opened(container: &Container, service: &str, path: &str) -> String {
    let ran = container.run("runner", &["/opt/board/bin/stand-in", "opened", service, path]);
    assert_eq!(ran.err, "", "{path}");
    ran.out.trim_end().to_owned()
}

#[test]
#[ignore = "needs root"]
fn the_runner_gets_what_the_scripts_own_user_can_read_and_nothing_else() {
    let before = "
        mkdir -p /files/in /workspace/memory /workspace/widgets/t /files/closed
        echo theirs > /files/in/plan.pdf; echo rows > /workspace/widgets/t/rows.csv; echo runners > /home/runner/token
        chown runner /home/runner/token; chmod 600 /home/runner/token
        cp -p /home/runner/token /files/in/runners; echo closed > /files/closed/x; chmod 700 /files/closed
        ln -s /home/runner/token /files/in/link; ln -s in /files/way; mkfifo /files/in/pipe; touch /workspace/memory/note
        echo kept > /files/kept/x; ln -s /proc/version /files/in/kernels\n";
    let container = Start { before, ..Start::default() }.container();
    for service in ["script", "job", "project1"] {
        assert_eq!(opened(&container, service, "/files/in/plan.pdf"), "theirs");
    }
    assert_eq!(opened(&container, "script", "/workspace/widgets/t/rows.csv"), "rows");
    for (path, refusal) in [
        ("/files/in/runners", "unreadable: /files/in/runners: Permission denied"),
        ("/files/closed/x", "unreadable: /files/closed: Permission denied"),
        ("/files/in/link", "symlink_refused: /files/in/link is a link; keep the file itself"),
        ("/files/in/kernels", "symlink_refused: /files/in/kernels is a link; keep the file itself"),
        ("/files/way/plan.pdf", "symlink_refused: /files/way is a link; nothing is kept through a link"),
        ("/files/in/plan.pdf/x", "invalid_path: /files/in/plan.pdf is not a folder"),
        ("/files/in/none", "not_found: /files/in/none: No such file or directory"),
        ("/files/in", "not_a_file: /files/in is not a regular file (a folder, a named pipe, a device or a socket); only a regular file is kept"),
        ("/files/in/pipe", "not_a_file: /files/in/pipe is not a regular file (a folder, a named pipe, a device or a socket); only a regular file is kept"),
        ("/files/kept/x", "already_kept: /files/kept/ is kept already"),
        ("/workspace/memory/note", "path_not_allowed: nothing in /workspace/memory/ can be kept"),
        ("/workspace/.git/config", "path_not_allowed: nothing in /workspace/.git/ can be kept"),
        ("/home/runner/token", "path_not_allowed: only a file in /files or in the workspace's repository can be kept"),
        ("/filesystem", "path_not_allowed: only a file in /files or in the workspace's repository can be kept"),
        ("/files/../etc/passwd", "invalid_path: /files/../etc/passwd is not a plain path (no //, . or .. in it)"),
        ("plan.pdf", "invalid_path: a file to keep is named by its absolute path"),
    ] {
        assert_eq!(opened(&container, "script", path), refusal);
    }
}

#[test]
#[ignore = "needs root"]
fn a_script_that_hands_over_something_else_gets_nothing_kept() {
    let container = Container::workspace();
    // In the place of the program, as a script that got hold of its socket could.
    let hand_over = |what: &str| {
        let program =
            format!("#!/usr/bin/python3\nimport os, socket\nsocket.send_fds(socket.socket(fileno=1), [b'{{\"Ok\": null}}\\n'], [os.open({what:?}, os.O_RDONLY | os.O_NONBLOCK)])");
        container.sh(&format!("rm -f /opt/board/runner/exec/board-open; cat > /opt/board/runner/exec/board-open <<'END'\n{program}\nEND\nchmod 755 /opt/board/runner/exec/board-open; echo mine > /files/mine"));
        opened(&container, "script", "/files/mine")
    };
    assert_eq!(hand_over("/files/mine"), "mine");
    for other in ["/proc/version", "/proc/self/environ", "/dev/zero", "/files", "/etc/passwd"] {
        assert_eq!(hand_over(other), "not_a_file: what was opened is no file of the workspace", "{other}");
    }
}
