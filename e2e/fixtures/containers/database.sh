#!/bin/sh
# A builder's commands (e2e/tests/containers.spec.ts, the database, the file space and jobs): the
# workspace's database at its first use (bin/board db create, before a direct connection), the
# test's table, made as `work`, and the test's widgets for the database, the file space and jobs
# into the repo, pinned.
set -e
node bin/board db create
psql -X -q -f /opt/board-e2e/tables.sql
exec node /opt/board-e2e/install.mjs weekly filer plain
