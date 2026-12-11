#!/bin/sh
# An assistant's command (e2e/tests/containers.spec.ts): it proposes a routine, which waits for the
# user. The routine's own run calls who.sh, so that the test sees who ran it.
node bin/board routine add --title "Who runs" --every 60 --prompt "Say who runs your commands. [fake:run /opt/board-e2e/who.sh]"
