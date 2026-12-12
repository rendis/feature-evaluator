#!/bin/bash
# Supervise the API directly so wait covers its graceful shutdown.
# Works with macOS Bash 3.2 (which lacks wait -n) as well as newer Bash.
set -euo pipefail
set -m
pids=()
build_dir=

stop_services() {
  trap '' HUP INT TERM
  if (( ${#pids[@]} )); then
    for pid in "${pids[@]}"; do
      kill -TERM -- "-$pid" 2>/dev/null || true
    done
    wait || true
  fi
  if [[ -n $build_dir ]]; then
    rm -f "$build_dir/server"
    rmdir "$build_dir"
  fi
}

trap stop_services EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

if [[ $1 == server || $1 == dev ]]; then
  build_dir=$(mktemp -d)
  go build -C server -o "$build_dir/server" ./cmd/server
  server=("$build_dir/server")
  if [[ -f .env ]]; then
    server+=(--env-file .env)
  fi
  "${server[@]}" </dev/null &
  pids+=("$!")
fi
if [[ $1 == console || $1 == dev ]]; then
  pnpm -C console run dev </dev/null &
  pids+=("$!")
fi

if [[ ${#pids[@]} == 1 ]]; then
  wait "${pids[0]}"
  exit $?
fi
while true; do
  for pid in "${pids[@]}"; do
    if ! kill -0 "$pid" 2>/dev/null; then
      wait "$pid"
      exit $?
    fi
  done
  sleep 0.25
done
