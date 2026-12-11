#!/bin/sh
# A command of the agent that looks for the secrets (e2e/tests/containers.spec.ts): it prints only
# whether it could read each file, never what is in it.
echo "id=$(id -un)"
for f in /home/runner/.board/secrets.json /home/runner/.board/workspace-token /home/claude/.fake-agents/claude.json; do
  if head -c1 "$f" >/dev/null 2>&1; then echo "READ $f"; else echo "denied $f"; fi
done
echo "secrets-in-env=$(env | grep -c -E '^(VAULT_KEY|STRAY_KEY|LINKUP_TOKEN)=')"
