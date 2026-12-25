#!/bin/sh
# The daily pick: first a cheap check (precheck.mjs) says weekly, refill or skip. On skip Claude does not
# run. Otherwise Claude runs without a chat, with only Anytype's MCP tools, the script checks that the
# pick note exists, then tells Uptime Kuma.
# Environment: PICK_MODEL (model alias), CLAUDE_CODE_OAUTH_TOKEN and ANYTYPE_API_KEY (read by Claude and
# by mcp.json), KUMA_PUSH_URL (optional). For tests only: PICK_DATE (any date(1) -d value) and
# PICK_PRECHECK (the command that decides weekly, refill or skip; it gets the date as its last argument)
# and PICK_CHECK (the command that checks the note; it gets the date YYYY-MM-DD as its last argument).
# Nothing here prints a key. Claude's answer is not printed: only three safe fields of it are.
set -u

cd "${HOME:-/tmp}" || exit 1

TZ=America/Chicago
export TZ
when="${PICK_DATE:-now}"
day=$(date -d "$when" '+%Y-%m-%d') || exit 1
weekday=$(date -d "$when" '+%A') || exit 1

# The cheap check prints one word: weekly, refill or skip. Anything else, or a failure, is a failed run.
# shellcheck disable=SC2086
if ! outcome=$(${PICK_PRECHECK:-node /pick/precheck.mjs} "$day"); then
  echo "pick failed: the pre-check failed"
  exit 1
fi
push() {
  if [ -n "${KUMA_PUSH_URL:-}" ]; then
    # Errors are hidden because curl may print the URL, which holds a secret token.
    if curl -fsS --max-time 20 "$KUMA_PUSH_URL" >/dev/null 2>&1; then
      echo "pushed to Uptime Kuma"
    else
      echo "push to Uptime Kuma failed"
    fi
  fi
}
case "$outcome" in
  weekly) prompt="Do the week's first pick for $weekday $day in America/Chicago. Follow the roadmap-coach instructions." ;;
  refill) prompt="This week is all done: pull the next 10 for $weekday $day in America/Chicago. Follow the roadmap-coach instructions." ;;
  skip)
    echo "nothing to pick"
    push
    exit 0
    ;;
  *)
    echo "pick failed: the pre-check gave no answer"
    exit 1
    ;;
esac

out=$(claude -p "$prompt" \
  --tools "" \
  --strict-mcp-config \
  --mcp-config /pick/mcp.json \
  --allowedTools mcp__anytype \
  --append-system-prompt-file /pick/SKILL.md \
  --model "${PICK_MODEL:-sonnet}" \
  --output-format json)
code=$?

# Only subtype, is_error and num_turns are printed, never the result text, which may hold task text.
printf '%s' "$out" | node -e '
let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
  const safe = (v) => String(v).replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 40);
  try {
    const r = JSON.parse(s);
    console.log(`claude: subtype=${safe(r.subtype)} is_error=${safe(r.is_error)} num_turns=${safe(r.num_turns)}`);
  } catch { console.log("claude: no readable result"); }
});' || true

if [ "$code" -ne 0 ]; then
  echo "pick failed: claude exited with code $code"
  exit "$code"
fi

# Claude exits 0 even when every Anytype call failed, so look for the note before saying all is well.
# check.mjs prints "check failed: <reason>" itself.
# shellcheck disable=SC2086
if ! ${PICK_CHECK:-node /pick/check.mjs} "$day"; then
  echo "pick failed: the note check failed"
  exit 1
fi
echo "pick done"

push
