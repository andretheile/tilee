#!/usr/bin/env bash
# Starts the program for a computer at home as somebody does who has just fetched it (action.yml, ai-at-home.yml).
#
#   .github/actions/ai-at-home/starts.sh <program>
set -euo pipefail

"$1" models
# Without a code and without anybody to ask it ends, and says what is missing.
if said="$("$1" < /dev/null 2>&1)"; then echo "::error::It went on without a code: $said"; exit 1; fi
echo "$said"
grep -q 'get a code' <<< "$said"
"$1" remove
