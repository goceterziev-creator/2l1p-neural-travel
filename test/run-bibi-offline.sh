#!/usr/bin/env bash
# Bibi pilot: fail-closed, offline, disposable Linux execution.
set -euo pipefail
umask 077
mode=0
operational_work=""
case "$#:${1-}" in
  0:) ;;
  1:--unknown-meal) mode=1 ;;
  1:--v7-price-delta) mode=2 ;;
  1:AYA-PRICE-HALF-CENT-PARITY|1:AYA-SELECTED-PDF-SAME-NAME-DISTINCT-ID) operational_work="$1" ;;
  *) exit 2 ;;
esac
fail() { printf 'BIBI BLOCKED: %s\n' "$*" >&2; exit 1; }
command -v bwrap >/dev/null || fail "bubblewrap is required"
command -v git >/dev/null || fail "git is required"
command -v tar >/dev/null || fail "tar is required"
repo="$(git rev-parse --show-toplevel)" || fail "not a Git checkout"
commit="$(git -C "$repo" rev-parse HEAD)"
[[ -d "$repo/node_modules" ]] || fail "locked npm dependencies must already be installed"
browser=/usr/bin/chromium
browser_mount=()
if [[ ! -x "$browser" ]]; then
  browser=/opt/google/chrome/google-chrome
  [[ -x "$browser" ]] || fail "Chromium or Google Chrome is required"
  browser_mount=(--ro-bind /opt/google/chrome /opt/google/chrome)
fi
[[ -x /usr/bin/pdftotext ]] || fail "pdftotext is required"
if [[ "$operational_work" == "AYA-SELECTED-PDF-SAME-NAME-DISTINCT-ID" ]]; then
  [[ -x /usr/bin/pdfimages ]] || fail "pdfimages is required"
fi
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
# Only tracked source from exact HEAD; never copy local .env files or runtime databases.
git -C "$repo" archive "$commit" | tar -x -C "$work" \
  --exclude='.env' --exclude='.env.*' --exclude='*/.env' --exclude='*/.env.*' \
  --exclude='DATABASE' --exclude='storage' --exclude='SOURCE_EVIDENCE' \
  --exclude='HOTEL_PRINT_IMAGES' --exclude='HOTEL_APPROVED_IMAGES'
mkdir -p "$work/node_modules"
printf 'BIBI baseline: %s\n' "$commit"
# Fresh root, no host home, no host data and no external network.
# If namespace setup fails, do not run the pilot outside the sandbox.
timeout 180s bwrap --unshare-all --die-with-parent --new-session \
  --ro-bind /usr /usr --ro-bind-try /bin /bin --ro-bind-try /sbin /sbin \
  --ro-bind-try /lib /lib --ro-bind-try /lib64 /lib64 \
  --ro-bind-try /etc/fonts /etc/fonts --ro-bind-try /etc/ld.so.cache /etc/ld.so.cache \
  --ro-bind-try /etc/chromium /etc/chromium \
  "${browser_mount[@]}" \
  --dev /dev --proc /proc --tmpfs /tmp --dir /home \
  --ro-bind "$work" /work --ro-bind "$repo/node_modules" /work/node_modules \
  --chdir /work --clearenv \
  --setenv PATH /usr/local/bin:/usr/bin:/bin --setenv HOME /tmp \
  --setenv TMPDIR /tmp --setenv NODE_ENV test --setenv BIBI_UNKNOWN_MEAL "$mode" \
  --setenv BIBI_OPERATIONAL_WORK "$operational_work" \
  --setenv PUPPETEER_EXECUTABLE_PATH "$browser" \
  --setenv REGRESSION_LIBRARY_DIR /tmp/regression-library \
  --setenv GEMINI_INTAKE_TEST_DIR /tmp/gemini-intake-test \
  /bin/bash -euc '
    # Require operational IPv4 loopback and no non-loopback interfaces.
    node -e "const n=require(\"node:os\").networkInterfaces(); if(Object.keys(n).some(k=>k!==\"lo\") || !n.lo?.some(a=>a.address===\"127.0.0.1\" && a.internal)) process.exit(1)"
    if [[ -n "$BIBI_OPERATIONAL_WORK" ]]; then
      if node --test test/admin-selected-pdf-regression.js; then
        printf "BIBI WORK RESULT: PASS\n"
      else
        printf "BIBI WORK RESULT: FAIL\n"
        exit 10
      fi
      exit 0
    fi
    if [[ "$BIBI_UNKNOWN_MEAL" == "2" ]]; then node test/bibi-v7-worker.js --fixture; else node --test test/bibi-ai-pilot-regression.js; fi
  ' || {
    status=$?
    if [[ -n "$operational_work" && "$status" -eq 10 ]]; then exit 10; fi
    fail "isolated pilot unavailable or failed; no outside-sandbox retry"
  }

