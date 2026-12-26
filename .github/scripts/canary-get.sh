#!/usr/bin/env bash

# Never replay a POST that could create a paid run.
canary_get() (
  local config=$1 timeout=$2 url=$3 body rc=0
  body=$(mktemp "${RUNNER_TEMP:-/tmp}/canary-body.XXXXXX") || return 1
  trap 'rm -f "$body"' EXIT
  local args=(-fsS --max-time "$timeout" -K "$config" -o "$body" "$url")

  # A file lets curl discard partial JSON between retries, unlike a pipe.
  curl --retry 2 --retry-delay 2 "${args[@]}" || rc=$?
  # HTTP/2 framing (16) and stream (92) errors can interrupt a long poll.
  case "$rc" in
    0) ;;
    16|92)
      echo "Canary GET interrupted by HTTP/2 (curl $rc), retrying once over HTTP/1.1" >&2
      curl --http1.1 "${args[@]}" || return $?
      ;;
    *) return "$rc" ;;
  esac
  cat "$body"
)

verify_canary_dataset() {
  local config=$1 api=$2 dataset=$3 slug=$4 items
  if [[ -z "$dataset" ]]; then
    echo "::error::Missing dataset ID for $slug"
  elif ! items=$(canary_get "$config" 30 "$api/datasets/$dataset/items?limit=1"); then
    echo "::error::Could not read dataset for $slug"
  elif ! jq -se 'length == 1 and (.[0] | type == "array")' <<< "$items" >/dev/null 2>&1; then
    echo "::error::Invalid dataset response for $slug"
  elif ! jq -e 'length >= 1' <<< "$items" >/dev/null; then
    echo "::error::Empty dataset for $slug"
  elif [[ "$slug" == shopify-store-products-scraper ]] && ! jq -e '
    any(.[].variants[]?;
      (.variantId | type == "string" and length > 0) and
      (.price | type == "number" and . >= 0))
  ' <<< "$items" >/dev/null 2>&1; then
    echo "::error::Missing variant ID or price for $slug"
  else
    return 0
  fi
  return 1
}
