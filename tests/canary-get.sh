#!/usr/bin/env bash
set -euo pipefail
source .github/scripts/canary-get.sh

RUNNER_TEMP=$(mktemp -d)
trap 'rm -f "$RUNNER_TEMP/calls"; rmdir "$RUNNER_TEMP"' EXIT
api=https://example.invalid

# Simulate curl writing a partial response before the HTTP/2 stream resets.
curl() {
  local code=$first output
  if [[ $1 == --http1.1 ]]; then
    code=$fallback
  fi
  echo "$1" >> "$RUNNER_TEMP/calls"
  while [[ $# -gt 0 ]]; do
    case "$1" in
      -o) output=$2 ;;
      -X|--request|-d|--data*) return 99 ;;
    esac
    shift
  done
  if (( code )); then
    printf '{"partial":' > "$output"
    return "$code"
  fi
  printf '%s' "$payload" > "$output"
}

first=92 fallback=0 payload='{"data":{"status":"SUCCEEDED"}}'
result=$(canary_get fake 75 "$api/actor-runs/test?waitForFinish=60")
[[ "$result" == "$payload" ]]
[[ $(cat "$RUNNER_TEMP/calls") == $'--retry\n--http1.1' ]]

first=16 payload='[{"sample":true}]'
verify_canary_dataset fake "$api" test sample
first=0
verify_canary_dataset fake "$api" test sample

expect_failure() {
  local message slug=${3:-sample}
  if message=$(verify_canary_dataset fake "$api" "$1" "$slug"); then
    echo "Expected failure: $2" >&2
    exit 1
  fi
  [[ "$message" == "::error::$2 for $slug" ]]
}

expect_failure '' 'Missing dataset ID'
payload='[]' expect_failure test 'Empty dataset'
payload='{}' expect_failure test 'Invalid dataset response'
payload='[{' expect_failure test 'Invalid dataset response'
payload='[] [{}]' expect_failure test 'Invalid dataset response'

shopify=shopify-store-products-scraper
payload='[{"variants":[{"variantId":"1","price":null},{"variantId":"2","price":0}]}]'
verify_canary_dataset fake "$api" test "$shopify"
payload='[{}]' expect_failure test 'Missing variant ID or price' "$shopify"
payload='[{"variants":[{"variantId":"1","price":null},{"variantId":"","price":12}]}]'
expect_failure test 'Missing variant ID or price' "$shopify"
payload='[{"variants":[{"variantId":"1","price":"12"}]}]'
expect_failure test 'Missing variant ID or price' "$shopify"

: > "$RUNNER_TEMP/calls"
first=22 expect_failure test 'Could not read dataset'
[[ $(cat "$RUNNER_TEMP/calls") == '--retry' ]]
: > "$RUNNER_TEMP/calls"
first=92 fallback=56 expect_failure test 'Could not read dataset'
[[ $(cat "$RUNNER_TEMP/calls") == $'--retry\n--http1.1' ]]
[[ -z $(find "$RUNNER_TEMP" -name 'canary-body.*') ]]
