//! What a run of an agent may ask the hub for, by the kind of run. The hub refuses every other request that comes with a
//! run's token, and the socket in the workspace answers it itself, so that nothing else ever reaches the hub that way,
//! least of all a path that needs no sign-in, by which a run could hand something to somebody else.
//!
//! No run may use the runner's own paths, nor any that is a person's: it sets no secret, starts no connect script,
//! switches or deletes no rule, and makes no push address.
//!
//! At the workspace's socket a routine's run is the assistant's, as the two cannot be told apart there: a routine's
//! request for what only a chat may use is passed on, and the hub refuses it.

use Kinds::{Assistant, Builder, Chat, Every, NoRoutine};

/// What an agent runs for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RunKind {
    Builder,
    /// The assistant, in a chat with its person.
    Assistant,
    /// The assistant, for a routine.
    Routine,
}

/// Which runs a path is for.
#[derive(Clone, Copy)]
enum Kinds {
    Every,
    /// Those that answer their person in a chat: the builder's, and the assistant's but for a routine.
    NoRoutine,
    /// The assistant's, for a routine too.
    Assistant,
    /// The assistant's in a chat alone.
    Chat,
    Builder,
}

/// A path has `*` for one part of it. Reading is `GET` and `HEAD`. A path may still need more where it is answered:
/// whose run it is, which tile, what a share allows.
const TABLE: &[(Kinds, &str, &str)] = &[
    // The tiles of the run's own account.
    (Every, "GET PUT", "/api/data/*"),
    (Every, "GET", "/api/check"),
    (Every, "GET", "/api/workspace/shares"),
    (Every, "GET", "/api/workspace/shared-with-me"),
    (Every, "GET", "/api/db/assistant-grants"),
    (Every, "GET PUT", "/api/now"),
    // A tile's name, or `@owner/name`.
    (Every, "DELETE", "/api/now/**"),
    // What a run makes is a proposal.
    (Every, "GET POST", "/api/routines"),
    (Every, "PATCH DELETE", "/api/routines/*"),
    // The next steps that it suggests.
    (Every, "POST", "/api/workspace/runs/*/next"),
    (Every, "POST", "/api/workspace/projects/*/settings/proposals"),
    // What was given to the person. Giving is the runner's own.
    (Every, "GET", "/api/workspace/files"),
    (Every, "DELETE", "/api/workspace/files/*"),
    // What it asks its person to change in the settings, the keys it asks them for, and the pages it hands them.
    (NoRoutine, "GET", "/api/workspace/settings"),
    (NoRoutine, "POST", "/api/workspace/runs/*/settings"),
    // A change of a routine that goes on as it is until its person takes that over.
    (NoRoutine, "POST", "/api/routines/*/change"),
    (Assistant, "PUT DELETE", "/api/now-note"),
    (Assistant, "GET", "/api/rules"),
    (Assistant, "POST", "/api/workspace/runs/*/suggestion"),
    (Assistant, "POST", "/api/workspace/runs/*/tell"),
    // A question it prepares, which its person sends or not.
    (Assistant, "GET", "/api/workspace/asks"),
    (Assistant, "GET", "/api/workspace/asks/people/*"),
    (Assistant, "GET", "/api/workspace/asks/people/*/*"),
    (Assistant, "POST", "/api/workspace/runs/*/asks"),
    // New contents for a tile, which wait for the person's yes.
    (Assistant, "POST", "/api/workspace/runs/*/propose"),
    (Assistant, "GET", "/api/workspace/arrange"),
    (Assistant, "PUT", "/api/workspace/runs/*/arrange"),
    // What others share with its person.
    (Chat, "GET PUT", "/api/shared/*/*/data"),
    (Chat, "GET", "/api/workspace/shown-notes"),
    // What its person talked about with the server's model, when they ask it to look there.
    (Chat, "GET", "/api/workspace/talks"),
    (Chat, "GET", "/api/workspace/talks/*"),
    (Chat, "POST", "/api/workspace/runs/*/undo"),
    (Chat, "POST", "/api/rules"),
    (Builder, "POST", "/api/db/assistant-grants"),
    (Builder, "POST", "/api/workspace/refresh/*"),
    // The names, never the values.
    (Builder, "GET", "/api/workspace/secrets"),
    (Builder, "POST", "/api/library/check"),
    (Builder, "GET", "/api/library"),
    (Builder, "GET", "/api/library/*"),
    (Builder, "POST", "/api/workspace/runs/*/offers"),
    // Asks the person to start a job, and starts none.
    (Builder, "POST", "/api/workspace/jobs/requests"),
    (Builder, "POST", "/api/widgets/search"),
    // What the board would show of a look that it writes. Nothing is stored.
    (Builder, "POST", "/api/workspace/look"),
];

/// Whether a run of this kind may use `method` on `path`, which is without its query.
pub fn may(kind: RunKind, method: &str, path: &str) -> bool {
    let method = if method == "HEAD" { "GET" } else { method };
    TABLE.iter().any(|(kinds, methods, pattern)| kinds.have(kind) && methods.split(' ').any(|one| one == method) && fits(pattern, path))
}

impl Kinds {
    fn have(self, kind: RunKind) -> bool {
        match self {
            Every => true,
            NoRoutine => kind != RunKind::Routine,
            Assistant => kind != RunKind::Builder,
            Chat => kind == RunKind::Assistant,
            Builder => kind == RunKind::Builder,
        }
    }
}

/// `*` is one part of a path that is not empty, `**` at its end is anything.
fn fits(pattern: &str, path: &str) -> bool {
    if let Some(before) = pattern.strip_suffix("**") {
        return path.starts_with(before);
    }
    let (mut pattern, mut path) = (pattern.split('/'), path.split('/'));
    loop {
        match (pattern.next(), path.next()) {
            (None, None) => return true,
            (Some("*"), Some(part)) if !part.is_empty() => {}
            (Some(one), Some(part)) if one == part => {}
            _ => return false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::RunKind::{Assistant, Builder, Routine};
    use super::*;

    #[test]
    fn each_kind_of_run_has_its_own() {
        for (method, path, kinds) in [
            ("GET", "/api/data/todo", &[Builder, Assistant, Routine][..]),
            ("HEAD", "/api/data/todo", &[Builder, Assistant, Routine]),
            ("DELETE", "/api/data/todo", &[]),
            ("GET", "/api/data/", &[]),
            ("GET", "/api/data/todo/history", &[]),
            ("DELETE", "/api/now/@anna/todo", &[Builder, Assistant, Routine]),
            ("PUT", "/api/now-note", &[Assistant, Routine]),
            ("GET", "/api/rules", &[Assistant, Routine]),
            ("POST", "/api/rules", &[Assistant]),
            ("PATCH", "/api/rules/1", &[]),
            ("GET", "/api/db/assistant-grants", &[Builder, Assistant, Routine]),
            ("POST", "/api/db/assistant-grants", &[Builder]),
            ("PUT", "/api/shared/anna/todo/data", &[Assistant]),
            ("GET", "/api/workspace/settings", &[Builder, Assistant]),
            ("POST", "/api/workspace/runs/run_1/settings", &[Builder, Assistant]),
            ("POST", "/api/routines/r1/change", &[Builder, Assistant]),
            ("DELETE", "/api/routines/r1/change", &[]),
            // What only a person does there.
            ("GET", "/api/chat/settings", &[]),
            ("POST", "/api/chat/settings/run_1", &[]),
            ("PUT", "/api/me", &[]),
            ("PUT", "/api/agents/models", &[]),
            ("PATCH", "/api/account", &[]),
            ("PATCH", "/api/channels/mail", &[]),
            ("GET", "/api/secrets", &[]),
            ("PUT", "/api/secrets/WEATHER_KEY", &[]),
            ("GET", "/api/workspace/asks/people/anna/todo", &[Assistant, Routine]),
            ("GET", "/api/workspace/asks/people", &[]),
            // The assistant looks into the plain chat, and never talks there.
            ("GET", "/api/workspace/talks", &[Assistant]),
            ("GET", "/api/workspace/talks/talk0001", &[Assistant]),
            ("GET", "/api/talks", &[]),
            ("POST", "/api/talks/talk0001/lines", &[]),
            ("POST", "/api/library/check", &[Builder]),
            ("POST", "/api/workspace/look", &[Builder]),
            ("GET", "/api/workspace/look", &[]),
            ("GET", "/api/library/7", &[Builder]),
            ("POST", "/api/library/7", &[]),
            ("PUT", "/api/workspace/files", &[]),
            ("GET", "/api/workspace/triggers", &[]),
            ("GET", "/api/pages/anna", &[]),
            ("GET", "/api/public/x", &[]),
            ("GET", "/", &[]),
            // The library is read and offered by the builder; what a person does with it on the page is no run's.
            ("GET", "/api/library", &[Builder]),
            ("GET", "/api/library/prepared/clock", &[]),
            ("POST", "/api/library", &[]),
            ("POST", "/api/library/7/take", &[]),
            ("GET", "/api/gallery/ideas", &[]),
            ("PUT", "/api/workspace/offers/clock", &[]),
            ("POST", "/api/workspace/runs/run_1/offers", &[Builder]),
            ("POST", "/api/widgets/search", &[Builder]),
            // What a run proposes, asks and orders is the assistant's; what becomes of it is the person's.
            ("POST", "/api/workspace/runs/run_1/undo", &[Assistant]),
            ("POST", "/api/workspace/runs/run_1/propose", &[Assistant, Routine]),
            ("POST", "/api/proposed/1/take", &[]),
            ("POST", "/api/workspace/runs/run_1/asks", &[Assistant, Routine]),
            ("POST", "/api/asks/prepared/pa_1/send", &[]),
            ("PUT", "/api/workspace/runs/run_1/arrange", &[Assistant, Routine]),
            ("DELETE", "/api/arranged", &[]),
            ("GET", "/api/now", &[Builder, Assistant, Routine]),
            ("PUT", "/api/tile-lines/todo", &[]),
            ("POST", "/api/workspace/refresh/todo", &[Builder]),
        ] {
            for kind in [Builder, Assistant, Routine] {
                assert_eq!(may(kind, method, path), kinds.contains(&kind), "{kind:?} {method} {path}");
            }
        }
    }

    #[test]
    fn what_needs_no_sign_in_is_no_runs_however_it_is_written() {
        let public = [
            "/api/health",
            "/api/explore",
            "/api/session",
            "/api/pages/ann",
            "/api/pages/ann/data/todo",
            "/api/public/pl_0123456789abcdef/data",
            "/api/push/pa_0123456789abcdef",
            "/api/probe/pr_0123456789abcdef",
            "/api/invites/abc",
            "/api/password-resets/abc",
            "/api/mcp",
            "/api/oauth/token",
        ];
        for path in public {
            let (folder, last) = path.rsplit_once('/').unwrap();
            let near = [
                path.to_owned(),
                format!("{path}/"),
                format!("{path}/x"),
                format!("{path}//"),
                format!("{path}/.."),
                format!("{path}?x=1"),
                format!("{path}#x"),
                format!("{path}%2F"),
                format!("{path}\0"),
                format!(" {path}"),
                format!("{folder}/%2e%2e/{last}"),
                format!("{folder}/%{last}"),
                path.to_uppercase(),
                path.replace("/api/", "/api//"),
                path.replace("/api/", "/API/"),
                path.replace('/', "\\"),
            ];
            for (kind, method) in [Builder, Assistant, Routine].into_iter().flat_map(|kind| ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].map(|method| (kind, method))) {
                for path in &near {
                    assert!(!may(kind, method, path), "{kind:?} {method} {path:?}");
                }
            }
        }
    }
}
