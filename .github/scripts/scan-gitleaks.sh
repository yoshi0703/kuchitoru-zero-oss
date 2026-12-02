#!/usr/bin/env bash
set -euo pipefail

fail() {
  printf '::error::%s\n' "$1" >&2
  exit 1
}

require_commit() {
  local sha="$1"
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || fail "Expected a full commit SHA in the GitHub event."
  # An updated branch may no longer advertise the old tip in a force push.
  if ! git cat-file -e "$sha^{commit}" 2>/dev/null; then
    git fetch --no-tags origin "$sha" || fail "The event commit could not be fetched."
  fi
  [[ "$(git rev-parse "$sha^{commit}")" == "$sha" ]] || fail "The event SHA must identify a commit."
}

[[ "$(git rev-parse --is-shallow-repository)" == false ]] || fail "The Gitleaks scan requires full Git history."

base=
head=
case "$GITHUB_EVENT_NAME" in
  pull_request)
    base="$(jq -er '.pull_request.base.sha' "$GITHUB_EVENT_PATH")"
    head="$(jq -er '.pull_request.head.sha' "$GITHUB_EVENT_PATH")"
    require_commit "$base"
    ;;
  push)
    base="$(jq -er '.before' "$GITHUB_EVENT_PATH")"
    head="$(jq -er '.after' "$GITHUB_EVENT_PATH")"
    if [[ "$base" == 0000000000000000000000000000000000000000 ]]; then
      base=
    else
      require_commit "$base"
    fi
    ;;
  workflow_dispatch)
    base="$(jq -r '.inputs.scan_base // empty' "$GITHUB_EVENT_PATH")"
    if [[ -n "$base" ]]; then
      head="$GITHUB_SHA"
      require_commit "$base"
      require_commit "$head"
      [[ "$base" != "$head" ]] && git merge-base --is-ancestor "$base" "$head" \
        || fail "A scoped manual scan requires an ancestor of the dispatched commit."
    fi
    ;;
  schedule) ;;
  *) fail "Unsupported GitHub event for the Gitleaks scan." ;;
esac

# Include merged branch commits and the patch introduced by each merge.
log_opts="--full-history --diff-merges=first-parent"
if [[ -n "$head" ]]; then
  require_commit "$head"
  revision="${base:+$base..}$head"
else
  revision=--all
fi
log_opts="$log_opts $revision"
printf 'Gitleaks revisions: %s\n' "$revision"
printf 'Commits in range: %s\n' "$(git rev-list --count "$revision")"

# The report is private and redacted. Print only the matched commit and rule.
report="$(mktemp -d)"
trap 'rm -rf "$report"' EXIT
status=0
gitleaks git --log-opts="$log_opts" --redact=100 --no-banner --exit-code=2 \
  --report-format=json --report-path="$report/findings.json" . >"$report/scan.log" 2>&1 || status=$?
case "$status" in
  0) printf 'Gitleaks found no leaks.\n' ;;
  2)
    jq -r '.[] | select((.Commit | test("^[0-9a-f]{40}$")) and (.RuleID | test("^[a-z0-9_-]+$"))) | [.Commit, .RuleID] | @tsv' "$report/findings.json"
    printf '::error::Gitleaks detected potential leaks in the selected history.\n' >&2
    ;;
  *) printf '::error::Gitleaks failed to scan the selected history (exit %s).\n' "$status" >&2 ;;
esac
exit "$status"
