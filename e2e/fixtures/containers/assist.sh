#!/bin/sh
# An assistant's commands (e2e/tests/containers.spec.ts): who runs them, the todo widget's data, and
# the todo widget into the Now zone, all through bin/board with the run's rights.
id -un
node bin/board data get todo
node bin/board now set todo --reason "Milk today" --until +2h
