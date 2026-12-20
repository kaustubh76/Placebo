#!/usr/bin/env bash
# PLACEBO pre-submission check. Run from anywhere:  scripts/check_submission.sh [--fast]
#   --fast  skips the test suite and the frontend build
# Prints PASS / WARN / FAIL per check; exits 1 if anything FAILs.
set -u
cd "$(dirname "$0")/.." || exit 2

DEADLINE_UTC="2026-12-21T07:59:00Z"   # Fireworks Ultra-fast Buildathon submission deadline
REPO="kaustubh76/Placebo"
LIVE_URL="${PLACEBO_LIVE_URL:-https://placebo-trials.onrender.com}"   # hosted copy (Render)
FAST=0
[ "${1:-}" = "--fast" ] && FAST=1

fails=0; warns=0
pass() { printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
warn() { printf '  \033[33mWARN\033[0m  %s\n' "$1"; warns=$((warns + 1)); }
fail() { printf '  \033[31mFAIL\033[0m  %s\n' "$1"; fails=$((fails + 1)); }
section() { printf '\n%s\n' "$1"; }

PY=".venv/bin/python"; [ -x "$PY" ] || PY="python3"

section "Files"
for f in README.md LICENSE PROTOCOL.md requirements.txt .env.example .github/workflows/ci.yml \
         docs/PLACEBO_Spec.md docs/screenshots/report.png; do
  if git ls-files --error-unmatch "$f" >/dev/null 2>&1; then pass "$f is committed"; else fail "$f is missing or not committed"; fi
done
missing_links=$(grep -oE '\]\([^)#]+\)' README.md | sed -E 's/^\]\(//; s/\)$//' | grep -vE '^(https?:|mailto:)' | sort -u |
  while read -r p; do [ -e "$p" ] || echo "$p"; done)
if [ -z "$missing_links" ]; then pass "every relative link in README.md resolves"; else fail "README links to missing files: $(echo $missing_links)"; fi

section "Secrets"
if git ls-files | grep -qE '(^|/)\.env$'; then fail ".env is tracked by git"; else pass ".env is not tracked"; fi
hits=$(git grep -nIE 'fw_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|(FIREWORKS|ANTHROPIC)_API_KEY *= *["'"'"']?[A-Za-z0-9_-]{12,}' \
  -- . ':!scripts/check_submission.sh' 2>/dev/null | cut -d: -f1,2)
if [ -z "$hits" ]; then pass "no API keys or tokens in tracked files"; else fail "possible secrets at: $(echo $hits)"; fi

section "Tests and build"
if [ "$FAST" = 1 ]; then
  warn "skipped (--fast)"
else
  if out=$(PLACEBO_FORWARD_LOOP=0 "$PY" -m pytest -q tests/ 2>&1); then
    pass "pytest: $(echo "$out" | tail -1)"
  else
    fail "pytest: $(echo "$out" | tail -1)"
  fi
  if [ -d frontend/node_modules ]; then
    if (cd frontend && npx tsc --noEmit -p . >/dev/null 2>&1); then pass "frontend type-check"; else fail "frontend type-check (run: cd frontend && npx tsc --noEmit)"; fi
    if (cd frontend && npm run build >/dev/null 2>&1); then pass "frontend build"; else fail "frontend build (run: cd frontend && npm run build)"; fi
  else
    warn "frontend/node_modules missing; run: cd frontend && npm ci"
  fi
fi

section "Git and GitHub"
if [ -z "$(git status --porcelain)" ]; then pass "working tree clean"; else warn "uncommitted changes: $(git status --porcelain | wc -l | tr -d ' ') file(s)"; fi
if git fetch -q origin 2>/dev/null; then
  ahead=$(git rev-list --count origin/main..HEAD 2>/dev/null || echo "?")
  if [ "$ahead" = "0" ]; then pass "everything is pushed to origin/main"; else fail "$ahead commit(s) not pushed (run: git push)"; fi
else
  warn "could not reach origin to check push state"
fi
if command -v gh >/dev/null 2>&1; then
  head=$(git rev-parse HEAD)
  run=$(gh run list -R "$REPO" --branch main --limit 1 --json headSha,status,conclusion,databaseId \
        --jq '.[0] | "\(.headSha) \(.status) \(.conclusion) \(.databaseId)"' 2>/dev/null)
  set -- $run
  if [ -z "$run" ] || [ "$1" = "null" ]; then warn "no CI run found on main yet"
  elif [ "$1" != "$head" ]; then warn "latest CI run is for ${1:0:7}, not HEAD ${head:0:7} (push, then wait for CI)"
  elif [ "$2" != "completed" ]; then warn "CI on HEAD is still $2"
  elif [ "${3:-}" = "success" ]; then pass "CI is green on HEAD ${head:0:7}"
  elif [ "$(gh run view "${4:-0}" -R "$REPO" --json jobs --jq '[.jobs[].steps | length] | add' 2>/dev/null)" = "0" ]; then
    warn "CI on HEAD never started: GitHub refused the jobs (billing / spending limit on private repos); local tests above are the check"
  else fail "CI on HEAD ended: ${3:-unknown} (gh run view ${4:-} -R $REPO --log-failed)"; fi
  vis=$(gh repo view "$REPO" --json visibility --jq .visibility 2>/dev/null)
  if [ "$vis" = "PUBLIC" ]; then pass "repo is public"
  elif [ -n "$vis" ]; then warn "repo is $vis: judges cannot open it until it is public (gh repo edit $REPO --visibility public --accept-visibility-change-consequences)"
  else warn "could not read repo visibility"; fi
else
  warn "gh CLI not installed: CI status and visibility not checked"
fi

section "Live site"
# the free plan sleeps after 15 idle minutes; the first request can take about a minute to wake it
health=$(curl -s -m 90 "$LIVE_URL/api/health" 2>/dev/null)
live=$(printf '%s' "$health" | "$PY" -c "
import json, sys
try:
    h = json.load(sys.stdin)
except Exception:
    print('down'); raise SystemExit
data = h.get('data_available') or {}
print('ok' if h.get('status') == 'ok' and h.get('protocol_version') == 2.1 and data and all(data.values())
      else 'degraded protocol=%s data=%d/%d' % (h.get('protocol_version'), sum(data.values()), len(data)))
" 2>/dev/null)
if [ "$live" = "ok" ]; then pass "$LIVE_URL is up (protocol 2.1, all market data present)"
elif [ -z "$live" ] || [ "$live" = "down" ]; then fail "$LIVE_URL did not answer /api/health within 90 s"
else fail "$LIVE_URL answers but is $live"; fi
if [ "$live" = "ok" ]; then
  speed=$(curl -s -m 30 "$LIVE_URL/api/speed" 2>/dev/null | "$PY" -c "
import json, sys
try:
    d = json.load(sys.stdin)
except Exception:
    print('down'); raise SystemExit
b = d.get('benchmark') or {}
u = (b.get('lanes') or {}).get('ultra') or {}
s = (b.get('lanes') or {}).get('standard') or {}
print('ok %s vs %s tok/s' % (u.get('decode_median_tok_s'), s.get('decode_median_tok_s'))
      if u.get('decode_median_tok_s') and s.get('decode_median_tok_s') else 'no benchmark')
" 2>/dev/null)
  case "$speed" in
    ok*) pass "/speed has the benchmark (${speed#ok })" ;;
    *) fail "/api/speed: ${speed:-no answer}" ;;
  esac
fi

section "Deadline"
left=$("$PY" -c "
from datetime import datetime, timezone
d = datetime.fromisoformat('$DEADLINE_UTC'.replace('Z', '+00:00')) - datetime.now(timezone.utc)
s = int(d.total_seconds())
print('PASSED' if s <= 0 else f'{s // 86400}d {s % 86400 // 3600}h {s % 3600 // 60}m')" 2>/dev/null)
if [ "$left" = "PASSED" ]; then fail "deadline $DEADLINE_UTC has passed"
elif [ -n "$left" ]; then pass "$left left until $DEADLINE_UTC"
else warn "could not compute time left"; fi

printf '\n%s failure(s), %s warning(s)\n' "$fails" "$warns"
[ "$fails" = 0 ]
