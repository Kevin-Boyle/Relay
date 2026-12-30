#!/usr/bin/env bash
# The browser tests start the service directly. This checks the command that a person types.
# With -m the program gets its own group, so the script can stop all of it.
set -eum
folder=$(mktemp -d)
RELAY_DATA=$folder RELAY_PORT=4899 npm start >"$folder/log" 2>&1 &
program=$!
trap 'kill -- -$program 2>/dev/null || true' EXIT
for _ in $(seq 60); do
  if grep -q 'Relay is ready' "$folder/log"; then
    echo 'npm start works.'
    exit 0
  fi
  kill -0 $program 2>/dev/null || break
  sleep 0.5
done
sed 's/#login=.*/#login=(removed)/' "$folder/log"
exit 1
