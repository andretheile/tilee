//! What makes the volumes ready, and that the start takes them then.

use crate::container::{Container, Start};

const TOKEN: &str = "bw_abcdefghijklmnopqrstuvwxyzABCDEFGHIJ-_01234";

/// Does something to the volumes, as they are before the container is made, and prepares them. Then it starts.
/// Answers what the preparation said, too.
fn prepared(before: &str, args: &str) -> (Container, String) {
    let container = Start { before: &script(before, args, "mount --bind /files/kept /files/kept"), ..Start::default() }.container();
    let said = container.sh("cat /said");
    (container, said)
}

/// What the preparation says when it refuses, and that it changed nothing.
fn refused(before: &str, args: &str) -> String {
    let looks = "find /home /workspace /files /var/lib/board/db -printf '%M %U %G %p %l\\n'";
    let before = format!("{before}\n{looks} > /was");
    let after = format!("cat /said >&2; grep -q 'exit 1' /ended; {looks} | cmp - /was >&2; exit 1");
    let said = Start { before: &script(&before, args, &after), ..Start::default() }.refusal();
    let said = said.lines().filter(|line| !line.starts_with("unshare: ")).collect::<Vec<_>>().join("\n");
    assert!(said.starts_with("board-prep: ") && !said.contains('\n'), "{said}");
    said
}

/// As `compose.workspace.yaml` runs it: root with four rights, and without the folder of kept originals, which is
/// a volume of its own only once it is there.
fn script(before: &str, args: &str, after: &str) -> String {
    format!(
        "umount /files/kept; rmdir /files/kept; mkdir -p /var/lib/board/db; mount -t tmpfs database /var/lib/board/db\n{before}\n\
         (setpriv --no-new-privs --bounding-set=-all,+chown,+dac_override,+fowner,+fsetid --inh-caps=-all \
         /opt/board/runner/exec/board-prep {args}) > /said 2>&1 && echo exit 0 > /ended || echo exit $? > /ended\n{after}"
    )
}

/// The owner, group and mode of some places.
fn looks(container: &Container, places: &str) -> String {
    container.sh(&format!("cd /workspace; stat -c '%n %U:%G %a' {places}"))
}

#[test]
#[ignore = "needs root"]
fn a_new_workspace_s_volumes_are_made_ready_and_start() {
    let (container, said) =
        prepared("rm -rf /home/* /home/.board-homes; chown root:root /files /workspace; chmod 755 /files /workspace", &format!("forward --token-stdin <<X\n{TOKEN}\nX\n"));
    assert_eq!(said, "board-prep: no marker in /home: preparing the volumes as a new workspace's\nboard-prep: the volumes are ready for this image\n");
    assert_eq!(
        looks(
            &container,
            "/home /home/claude /home/runner /home/runner/.board /home/runner/.board/workspace-token /home/.board-homes /workspace memory memory/board memory/tiles /files /files/kept /var/lib/board/db"
        ),
        "/home root:root 755\n/home/claude claude:claude 700\n/home/runner runner:runner 700\n/home/runner/.board runner:runner 700\n\
         /home/runner/.board/workspace-token runner:runner 600\n/home/.board-homes root:root 600\n/workspace work:repo 2775\nmemory runner:memory 2750\n\
         memory/board runner:memory 2700\nmemory/tiles runner:memory 2750\n/files root:files 2775\n/files/kept runner:files 2755\n/var/lib/board/db db:db 700\n"
    );
    assert_eq!(container.sh("cat /home/runner/.board/workspace-token"), format!("{TOKEN}\n"));
}

#[test]
#[ignore = "needs root"]
fn what_a_workspace_has_is_put_right_and_keeps_its_content() {
    let before = "
        cd /workspace; mkdir -p .git/hooks tiles/x memory/people; echo page > tiles/x/index.html; echo '#!/bin/sh' > tiles/x/run; echo note > memory/people/a.md
        ln -s /etc/passwd tiles/x/link; chown -R 1000:1000 .; chown -R runner:memory memory; chmod 700 tiles/x tiles/x/run; chmod 600 tiles/x/index.html
        chmod 755 .; rm -rf /home/codex; chmod 777 /home/claude; chown root:root /home/work; mkdir -p /var/lib/board/db/17; touch /var/lib/board/db/17/PG_VERSION
        echo mine > /files/kept; mkdir -m 700 /files/own; chown script /files/own; chmod 700 /files";
    let (container, said) = prepared(before, "forward");
    let said: Vec<&str> = said.lines().collect();
    assert_eq!(
        [said[0], said[1], said[2], said[3].split(".moved").next().unwrap(), said[4]],
        [
            "board-prep: note: moved what lay in /workspace/memory (1) into /workspace/memory/board, the notes of the board's chat",
            "board-prep: note: /home/claude was mode 777; closed again (0700)",
            "board-prep: note: gave 2 entries of the database volume back to db",
            "board-prep: note: /files/kept was not the folder of kept originals; it was moved to /files/kept",
            "board-prep: the volumes are ready for this image",
        ]
    );
    assert_eq!(
        looks(&container, ". .git .git/hooks tiles/x tiles/x/index.html tiles/x/run memory/board/people memory/board/people/a.md /home/codex /home/work /files /files/own"),
        ". UNKNOWN:repo 2775\n.git UNKNOWN:repo 2770\n.git/hooks UNKNOWN:repo 2775\ntiles/x UNKNOWN:repo 2770\ntiles/x/index.html UNKNOWN:repo 660\n\
         tiles/x/run UNKNOWN:repo 770\nmemory/board/people runner:memory 2775\nmemory/board/people/a.md runner:memory 664\n/home/codex codex:codex 700\n\
         /home/work work:work 700\n/files root:files 2775\n/files/own script:files 2700\n"
    );
    assert_eq!(
        container.sh("cat /workspace/tiles/x/index.html /workspace/memory/board/people/a.md /files/kept.moved-aside-*; stat -c %U:%G /workspace/tiles/x/link"),
        "page\nnote\nmine\nUNKNOWN:UNKNOWN\n"
    );
}

#[test]
#[ignore = "needs root"]
fn volumes_that_are_not_ours_or_not_right_are_left_as_they_are() {
    for (before, args, expected) in [
        (
            "rm /home/.board-homes; mkdir /home/other; touch /home/file; mkdir /home/lost+found",
            "forward",
            "/home has no marker (.board-homes) and holds what this image does not make: file, other. These volumes were not prepared",
        ),
        ("rm /home/.board-homes; chown work /home/claude", "forward", "holds what this image does not make: claude. "),
        (
            "echo '{\"layout\": \"users\", \"phase\": \"moving\", \"manifest\": {}}' > /home/.board-homes",
            "forward",
            "/home/.board-homes says {\"layout\": \"users\", \"phase\": \"moving\", \"manifest\": {}}; this image takes",
        ),
        ("ln -sf /etc/passwd /home/.board-homes", "forward", "/home/.board-homes cannot be read (Too many symbolic links encountered)"),
        ("umount /workspace; rmdir /workspace; touch /workspace", "forward", "/workspace is not mounted"),
        ("", "forward --token-stdin < /dev/null", "the workspace token on stdin does not look like one (bw_ and 43 characters, from Settings, Workspace)"),
        ("printf 'bw_x\\n' > /tmp/token", "forward --token-file /tmp/token", "the first line of /tmp/token does not look like a workspace token ("),
        ("", "forward --token-file /dev/null", "the workspace token file /dev/null is not a plain file"),
        ("ln -s passwd /etc/token", "forward --token-file /etc/token", "the workspace token file /etc/token cannot be opened (ELOOP)"),
    ] {
        let said = refused(before, args);
        assert!(said.contains(expected), "{before}: {said}");
    }
}

/// These come to light only while the volumes are put right, and nothing is written through them.
#[test]
#[ignore = "needs root"]
fn nothing_is_written_through_a_link() {
    let token = format!("forward --token-stdin <<X\n{TOKEN}\nX\n");
    for (before, args, expected) in [
        ("rm -r /home/codex; ln -s /tmp /home/codex", "forward", "/home/codex is a symbolic link or no folder; look at it, then run this again."),
        (
            "rm -rf /home/runner/.board; ln -s /tmp /home/runner/.board",
            &*token,
            "the token could not be saved in /home/runner/.board (Too many symbolic links encountered); look at it",
        ),
    ] {
        let after = "cat /said >&2; grep -q 'exit 1' /ended; ls -A /tmp >&2; stat -c '%U %a' /tmp >&2; exit 1";
        let said = Start { before: &script(before, args, after), ..Start::default() }.refusal();
        assert!(said.starts_with("board-prep: ") && said.contains(expected) && said.contains("\nroot 1777\n") && said.lines().count() <= 3, "{said}");
    }
}
