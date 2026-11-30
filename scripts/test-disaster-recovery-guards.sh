#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
rehearsal="$root/scripts/test-disaster-recovery.sh"

expect_refusal() {
  expected=$1
  shift
  if output=$("$@" 2>&1); then
    printf '%s\n' 'Expected the disposable rehearsal to reject the input.' >&2
    exit 1
  fi
  case "$output" in
    *"$expected"*) ;;
    *) printf 'Unexpected refusal: %s\n' "$output" >&2; exit 1 ;;
  esac
}

expect_refusal 'Usage:' env -i PATH=/usr/bin:/bin "$rehearsal"
expect_refusal 'Usage:' env -i PATH=/usr/bin:/bin "$rehearsal" --disposable --dbname=operator
expect_refusal 'Unset database connection variables' \
  env -i PATH=/usr/bin:/bin PGHOST=/invalid/operator/socket "$rehearsal" --disposable
expect_refusal 'Unset database connection variables' \
  env -i PATH=/usr/bin:/bin DATABASE_URL= "$rehearsal" --disposable
expect_refusal 'Unset database connection variables' \
  env -i PATH=/usr/bin:/bin PGSERVICE=operator "$rehearsal" --disposable

printf '%s\n' 'Disposable rehearsal input guards passed.'
