#!/usr/bin/env bash
# Smoke test for the Claude Code image. Usage: test.sh <image>
# Runs the image the way the pod will: read-only root, no capabilities,
# no privilege escalation, writable only in /tmp and the home directory.
set -euo pipefail

# Git Bash on Windows rewrites paths like /tmp into C:/... before docker sees
# them. This turns that off.
export MSYS_NO_PATHCONV=1

image="${1:?usage: test.sh <image>}"
name="claude-code-test-$$"

# Remove only the container this script starts, even if a check fails.
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; }
trap cleanup EXIT

# Fail early with a clear message if the image does not exist locally.
docker image inspect "$image" >/dev/null 2>&1 || { echo "FAIL: image not found: $image"; exit 1; }

# Checks that run inside one throwaway container with the pod's restrictions.
docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges \
  --tmpfs /tmp --tmpfs /home/node:uid=1000,gid=1000 \
  "$image" bash -c '
    set -euo pipefail
    fail() { echo "FAIL: $1"; exit 1; }
    [ "$(id -u)" = 1000 ]                                  || fail "uid is not 1000"
    out=$(claude --version) && [[ $out == *2.1.332* ]]     || fail "claude version"
    out=$(kubectl version --client) && [[ $out == *v1.36.2* ]] || fail "kubectl version"
    git --version >/dev/null                               || fail "git"
    ssh -V 2>/dev/null                                     || fail "ssh"
    tmux new -d -s t && tmux has-session -t t              || fail "tmux session"
    if command -v sudo >/dev/null; then fail "sudo is installed"; fi
    mode=$(jq -r .permissions.disableBypassPermissionsMode /etc/claude-code/managed-settings.json) \
                                                           || fail "managed settings are not valid JSON"
    [ "$mode" = disable ]                                  || fail "permission prompts can be skipped"
    [ "$(jq -r .disableClaudeAiConnectors /etc/claude-code/managed-settings.json)" = true ] \
                                                           || fail "claude.ai connectors are not blocked"
    echo "in-container checks passed"
  '

# The default command must keep the container alive, and stop quickly.
docker run -d --name "$name" --read-only --cap-drop ALL --security-opt no-new-privileges \
  --tmpfs /tmp --tmpfs /home/node:uid=1000,gid=1000 "$image" >/dev/null
sleep 3
[ "$(docker inspect -f '{{.State.Running}}' "$name")" = true ] || { echo "FAIL: container exited early"; exit 1; }
start=$SECONDS
docker stop "$name" >/dev/null
[ $((SECONDS - start)) -lt 5 ] || { echo "FAIL: docker stop took 5s or more"; exit 1; }

echo "PASS"
