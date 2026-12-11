#!/bin/sh
# A builder's commands (e2e/tests/sleep-containers.spec.ts): the workspace's database at its first
# use (bin/board db create, before a direct connection, as manual/storage.md says), a
# table with one row, made as `work`, and a file in the file space.
set -e
node bin/board db create
psql -X -q -v ON_ERROR_STOP=1 -c 'create table kept (n int)' -c 'insert into kept values (42)'
echo still here > /files/kept.txt
echo 'kept 42 and /files/kept.txt'
