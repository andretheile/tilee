#!/usr/bin/env python3
# Connect script of the scaffold for a tile around a package from PyPI (manual/package-tiles.md): the
# program's sign-in, in steps. The user starts it with the step "Sign in to Example" on the tile's
# set-up card (or "Connect" in its menu), never a schedule.
#
# It talks to the runner in lines of JSON on stdout, as examples/connect/connect.mjs does, and nothing
# else goes there. The contract's two sign-in commands answer with the exit codes of the settings: signed
# in, a code is needed (sent by mail or an app), rate limited, anything else an error. The first gets the
# e-mail address and the password; the second gets the code the person pastes: as one line on its stdin,
# where no other user of the container can read it, or in its place {code} when the command has one.
# Both run in the same private folder, so that what the first leaves for the second is there and is gone
# after the run.
# What it signed in with (the contract's persistent outputs) is kept only as the secret EXAMPLE_SESSION;
# then the step `signin` is marked done in the tile's data.

import json
import os
import re
import sys

sys.dont_write_bytecode = True  # no __pycache__ in the tile's folder
from refresh import (CODE_LABEL, CODE_NEEDED, CODE_PATTERN, LOGIN_CODE, LOGIN_START, OK, RATE_LIMITED,  # noqa: E402
                     SIGNIN_ENV, STEP_SIGNIN, Failed, Run, mark)

# A code: a few letters and digits, never more, whatever the contract's pattern allows.
CODE = re.compile(r'^[A-Za-z0-9-]{4,12}$')
# How often the person may try a code before the sign-in starts again.
CODE_TRIES = 3


def say(step):
    print(json.dumps(step), flush=True)


def finish(ok, message):
    say({'step': 'done', 'ok': ok, 'message': message})
    sys.exit(0 if ok else 1)


def ask_code():
    say({'step': 'need-code', 'label': CODE_LABEL})
    code = sys.stdin.readline().strip()
    if not CODE.match(code) or (CODE_PATTERN and not re.search(CODE_PATTERN, code)):
        finish(False, 'That is not a code from Example. Start the sign-in again.')
    return code


def send_code(run, code):
    """The second sign-in command with the code: in its place {code}, or as one line on its stdin."""
    if any('{code}' in part for part in LOGIN_CODE):
        return run.command(LOGIN_CODE, 120, fill={'code': code})
    return run.command(LOGIN_CODE, 120, stdin=f'{code}\n')


def main():
    if not all(os.environ.get(name) for name in SIGNIN_ENV):
        finish(False, 'Enter the e-mail address and the password of Example first, in the steps above.')
    with Run(signin=True) as run:
        run.migrate()
        answer = run.command(LOGIN_START, 120)
        tries = 0
        while answer == CODE_NEEDED and tries < CODE_TRIES:
            tries += 1
            answer = send_code(run, ask_code())
        if answer == RATE_LIMITED:
            finish(False, 'Example limits sign-ins right now. Try again later.')
        if answer == CODE_NEEDED:
            finish(False, 'That was not the right code. Start the sign-in again.')
        if answer != OK and tries:
            finish(False, 'The waiting sign-in has run out. Start the sign-in again.')
        if answer != OK:
            finish(False, 'Example did not accept the sign-in. Check the e-mail address and the password, then try again.')
        try:
            if not run.keep():
                raise Failed('the program kept nothing of the sign-in')
            mark(STEP_SIGNIN)
        except Failed:
            finish(False, 'The sign-in worked, but it could not be kept. Start it again later.')
    finish(True, 'Signed in to Example. The tile fills at its next refresh.')


if __name__ == '__main__':
    try:
        main()
    except Failed as failure:
        print(f'connect failed: {failure}', file=sys.stderr)
        finish(False, 'The sign-in could not run. Try again later.')
