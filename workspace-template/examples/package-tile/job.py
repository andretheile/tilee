#!/usr/bin/env python3
# The jobs of the scaffold for a tile around a package from PyPI (manual/package-tiles.md): `./job.py
# import` runs the contract's backfill, which the user starts with the step "Import your history" on
# the tile's set-up card, or with Start on the tile. It may run for hours (widget.json, `limit`). Where
# they start it, they answer how far back it goes (widget.json, `ask`); the answer comes as
# BOARD_JOB_INPUT and fills the command's places (refresh.py, `fill`). Without one, nothing runs.
#
# Of what the program prints, this script passes on only lines of the form {"progress": 0.4, "note":
# "2025"} with a short note. When the program is busy (a refresh holds its lock), it waits and tries
# again. It marks the job's set-up step done only when the program ended with OK and its last line, where
# that is JSON with "finished", says true. Stopped before its end or rate limited, the import's progress
# is saved: the job says to start it again and ends with 0, since nothing failed. A sign-in the program
# renewed is kept however the job ends. At the end it says so: {"done": true, "message": "..."}.

import json
import os
import re
import subprocess
import sys
import time

sys.dont_write_bytecode = True  # no __pycache__ in the tile's folder
from refresh import (BUSY, JOBS, NOT_FINISHED, OK, RATE_LIMITED, SIGNIN_NEEDED, STEP_JOBS,  # noqa: E402
                     STEP_SIGNIN, Failed, Run, fill, mark)

# A note the tile shows beside the progress: a few printable characters, never more.
NOTE = re.compile(r'^[\w .,:/()+-]{1,40}$')
# While the program is busy: how often to try, and how long to wait between (a refresh lasts at most 60 s).
BUSY_TRIES, BUSY_WAIT_S = 4, 30


def say(line):
    print(json.dumps(line), flush=True)


def passed_on(found):
    """The progress of one of the program's lines (as JSON), or None for anything else."""
    if not isinstance(found, dict):
        return None
    progress = found.get('progress')
    if isinstance(progress, bool) or not isinstance(progress, (int, float)) or not 0 <= progress <= 1:
        return None
    note = found.get('note')
    return {'progress': progress, **({'note': note} if isinstance(note, str) and NOTE.match(note) else {})}


def program(run, argv):
    """Runs the job's command, passing on its progress; returns its exit code and whether it finished."""
    try:
        child = subprocess.Popen(argv, env=run.env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    except FileNotFoundError:
        raise Failed(f'the command {argv[0]} is not there: is the project set up?') from None
    last = None
    for line in child.stdout:
        try:
            last = json.loads(line)
        except ValueError:
            last = None
            continue
        step = passed_on(last)
        if step:
            say(step)
    finished = last.get('finished') is not False if isinstance(last, dict) else True
    return child.wait(), finished


def main(name):
    if name not in JOBS:
        raise Failed(f'there is no job {name!r}')
    places = fill(os.environ.get('BOARD_JOB_INPUT'))
    argv = [part.format_map(places) for part in JOBS[name]]
    with Run() as run:
        run.migrate()
        say({'progress': 0, 'note': 'Starting'})
        for _ in range(BUSY_TRIES):
            answer, finished = program(run, argv)
            if answer != BUSY:
                break
            say({'progress': 0, 'note': 'Waiting for a refresh'})
            time.sleep(BUSY_WAIT_S)
        if answer == SIGNIN_NEEDED:
            run.signed_out = True
            mark(STEP_SIGNIN, False)
            raise Failed('Example wants a new sign-in: sign in again on the tile, then start the import again')
        if answer == BUSY:
            raise Failed('example-sync is still busy with another run; start the import again later')
        if answer == RATE_LIMITED:
            message = 'Example limits requests right now. The progress is saved: start the import again later to go on.'
        elif answer == NOT_FINISHED or (answer == OK and not finished):
            message = 'The import stopped before its end. The progress is saved: start it again to go on.'
        elif answer == OK:
            mark(STEP_JOBS[name])
            message = 'The import is done. The tile shows it at its next refresh.'
        else:
            raise Failed('the import of example-sync failed; start it again to go on where it stopped')
    say({'done': True, 'message': message})


if __name__ == '__main__':
    try:
        main(sys.argv[1] if len(sys.argv) > 1 else '')
    except Failed as failure:
        print(f'job failed: {failure}', file=sys.stderr)
        sys.exit(1)
