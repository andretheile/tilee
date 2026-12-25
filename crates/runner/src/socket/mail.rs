//! `bin/board mail` and `bin/board connections`: who may read the person's mailbox.
//!
//! A mail is text that a stranger wrote, and most of it is nobody else's business. So it is read only where it cannot
//! leave: by the commands of an assistant's run, which run as a user that reaches no network, and not in a run whose
//! agent opens pages, as an address could carry a mail's text out.

use axum::Json;
use axum::extract::Request;
use axum::http::{Method, StatusCode};
use axum::response::{IntoResponse, Response};
use tilee_rules::run_paths::RunKind;

use super::{No, Socket, body, forbidden, is, no};
use crate::callers::{Caller, Does, Run, Script};
use crate::mail::NotRead;
use crate::users::User;

const QUESTION_MAX: usize = 8 * 1024;

impl Socket {
    /// The run that asks, if it may read mail; `user` is whose the program is that asks for it.
    fn reads_mail<'a>(&self, caller: &'a Caller, user: u32) -> Result<&'a Run, No> {
        let no = |code, said: &str| Err(forbidden(code, format!("mail: {caller}"), said.to_owned()));
        let run = match caller {
            Caller::Script(Script { does: Does::Job, .. }) => return no("not_for_scripts", "A tile's job does not read mail; the assistant does, in a chat or a routine."),
            Caller::Script(_) => return no("not_for_scripts", "A tile's script does not read mail; the assistant does, in a chat or a routine."),
            Caller::Run(run) if run.kind == RunKind::Builder => {
                return no("not_for_builder", "A builder run does not read mail; the assistant does, in a chat or a routine.");
            }
            Caller::Run(run) => run,
        };
        match self.parts.users.number(User::Quiet) {
            Ok(Some(quiet)) if quiet == user => {}
            Ok(Some(_)) => return no("not_a_command", "Mail is read only from the run's commands, which have no network; call bin/board mail as a command."),
            _ => return no("mail_not_here", "This workspace runs without separate users, so a run's commands have the network; mail is not read here."),
        }
        if run.opens_pages {
            return no(
                "web_open",
                "This run may open web pages (the person's internet setting for it is \"sites\" or \"open\"), and a page's address could carry a mail's text out, so mail is not read in it. The person can set it to \"off\" or \"search\" in Settings, Models and internet.",
            );
        }
        Ok(run)
    }

    pub(super) async fn mail(&self, caller: &Caller, user: u32, request: Request) -> Result<Response, No> {
        is(request.method(), &Method::POST)?;
        let run = self.reads_mail(caller, user)?;
        let question = body(request, QUESTION_MAX, || no(StatusCode::PAYLOAD_TOO_LARGE, "too_large", "a mail question is at most 8 KB")).await?;
        Ok(Json(self.parts.mail.ask(&run.id, &question).await?).into_response())
    }

    /// What is connected, and whether whoever asks may read there.
    pub(super) fn connections(&self, caller: &Caller, user: u32, method: &Method) -> Result<Response, No> {
        is(method, &Method::GET)?;
        let refusal = self.reads_mail(caller, user).err().map(|no| no.said);
        Ok(Json(self.parts.mail.connection(refusal.as_deref())).into_response())
    }
}

impl From<NotRead> for No {
    fn from(NotRead { code, message }: NotRead) -> Self {
        let status = match code {
            "invalid" | "input" => StatusCode::BAD_REQUEST,
            "not_public" => StatusCode::FORBIDDEN,
            "no_folder" | "no_message" | "no_attachment" => StatusCode::NOT_FOUND,
            "not_connected" | "mail_refused" | "not_saved" | "changed" => StatusCode::CONFLICT,
            "file_too_large" | "mail_too_large" => StatusCode::PAYLOAD_TOO_LARGE,
            "kind" => StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "damaged" => StatusCode::UNPROCESSABLE_ENTITY,
            "busy" | "limit" => StatusCode::TOO_MANY_REQUESTS,
            "helper" => StatusCode::INTERNAL_SERVER_ERROR,
            "unavailable" => StatusCode::SERVICE_UNAVAILABLE,
            "timeout" => StatusCode::GATEWAY_TIMEOUT,
            _ => StatusCode::BAD_GATEWAY,
        };
        no(status, code, message)
    }
}
