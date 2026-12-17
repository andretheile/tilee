#!/bin/sh
# A builder's commands (e2e/tests/containers.spec.ts): the template's reference to-do list
# (examples/todo, a tooling file of every workspace) copied to the board as a widget, pinned.
exec node /opt/board-e2e/install.mjs examples/todo
