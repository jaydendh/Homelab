#!/usr/bin/env bash
cmd=$(basename "$0")
S=$FAKE_STATE
{ printf '%s' "$cmd"; for a in "$@"; do printf '\t%s' "$a"; done; printf '\n'; } >> "$S/argv.log"
if [ -n "${FAKE_FAIL_ON:-}" ] && [[ "$cmd $*" == *"$FAKE_FAIL_ON"* ]]; then echo "fake failure" >&2; exit 1; fi
case $cmd in
  id) if [ "${1:-}" = -u ]; then echo 0; else exec /usr/bin/id "$@"; fi ;;
  pvesh) echo "${FAKE_GUESTS:-[{\"vmid\":100,\"name\":\"truenas\"},{\"vmid\":101,\"name\":\"jellyfin\"},{\"vmid\":103,\"name\":\"ai\"}]}" ;;
  pvesm)
    if [ "$1" = status ] && [ "$2" = --storage ]; then
      case $3 in
        nvme-vm | other) echo "Name Type Status Total Used Available %"; echo "$3 lvmthin active 500000000 100000000 ${FAKE_AVAIL_KB:-400000000} 20%" ;;
        *) echo "storage does not exist" >&2; exit 1 ;;
      esac
    else
      echo "Name Type Status Total Used Available %"; echo "nvme-vm lvmthin active 1 1 1 1%"; echo "other dir active 1 1 1 1%"
    fi ;;
  pveam)
    case $1 in
      list) echo "Name Size"; if [ "${FAKE_TEMPLATE:-1}" = 1 ] || [ -f "$S/downloaded" ]; then echo "local:vztmpl/ubuntu-22.04-standard_22.04-1_amd64.tar.zst 120MB"; echo "local:vztmpl/ubuntu-24.04-standard_24.04-2_amd64.tar.zst 130MB"; fi ;;
      update) ;;
      available) echo "system ubuntu-24.04-standard_24.04-2_amd64.tar.zst" ;;
      download) touch "$S/downloaded" ;;
    esac ;;
  pct)
    sub=$1; shift
    case $sub in
      status)
        if [ -f "$S/ct-$1" ] || { [ -n "${FAKE_EXISTS:-}" ] && [ "$1" = "$FAKE_EXISTS" ]; }; then echo "status: running"; else echo "Configuration file does not exist" >&2; exit 2; fi ;;
      create) touch "$S/ct-$1" ;;
      start | set) ;;
      push) cp "$2" "$S/pushed-$(basename "$2")" ;;
      exec)
        shift; [ "$1" = -- ] && shift
        all="$*"
        if [[ $all == *"cat >"* ]]; then n=$(ls "$S" | grep -c '^stdin-' || true); { echo "# $all"; cat; } > "$S/stdin-$n.log"; exit 0; fi
        if [[ $all == *'> /etc/code-workspace'* ]]; then touch "$S/marker"; fi
        if [[ $all == "test -f /etc/code-workspace" ]]; then [ -f "$S/marker" ] || [ "${FAKE_MARKER:-}" = 1 ]; exit; fi
        if [[ $all == "sh -c cat /etc/code-gate.env"* ]]; then printf '%s' "${FAKE_ENV_FILE:-}"; exit 0; fi
        if [[ $all == *"echo AI:"* ]]; then echo "AI:${FAKE_AI_CODE:-200}"; echo "OFFICE:${FAKE_OFFICE_CODE:-200}"; exit 0; fi
        if [[ $all == "test -e /etc/code-gate/"* ]]; then grep -qs "${all#test -e }" "$S"/stdin-*.log; exit; fi
        if [[ $all == *10.255.255.254* || $all == *"[fd00::1]"* || $all == *"[2606:"* ]]; then exit "${FAKE_PRIVATE_RC:-7}"; fi
        if [[ $all == *7070/ollama/v1/models* ]]; then echo "${FAKE_GATE_CODE:-503}"; exit 0; fi
        if [[ $all == *7070/anything-else* ]]; then echo 404; exit 0; fi
        if [[ $all == *"awk '{print"*"cut -d/ -f1"* ]]; then echo 192.0.2.10; exit 0; fi
        if [[ $all == *"sudo -n true"* && "${FAKE_SUDO:-}" = 1 ]]; then exit 1; fi
        exit 0 ;;
    esac ;;
esac
