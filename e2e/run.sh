#!/bin/sh
# Drives the real app on Linux: npm run e2e
# Needs: webkit2gtk-driver, gnome-keyring, libsecret-tools, dbus, xvfb, and "cargo install tauri-driver".
set -e
cd "$(dirname "$0")/.."
export SNOW_E2E_HOME="$(mktemp -d)"
trap 'rm -rf "$SNOW_E2E_HOME"' EXIT
exec_in_session='
  printf "test" | gnome-keyring-daemon --unlock --components=secrets >/dev/null 2>&1
  node e2e/run.mjs'
HOME="$SNOW_E2E_HOME" XDG_DATA_HOME="$SNOW_E2E_HOME/data" XDG_CONFIG_HOME="$SNOW_E2E_HOME/config" XDG_CACHE_HOME="$SNOW_E2E_HOME/cache" \
  PATH="$PATH:${CARGO_HOME:-$HOME/.cargo}/bin" \
  xvfb-run -a -s "-screen 0 1440x940x24" dbus-run-session -- sh -c "$exec_in_session"
