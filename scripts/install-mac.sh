#!/bin/sh
# Install Sentinel HQ as a macOS LaunchAgent (label com.sentinel.hq), so HQ starts when you log
# in and restarts if it crashes. This automates docs/OPERATIONS.md, "Running it always-on with
# launchd": it fills in deploy/com.sentinel.hq.plist, writes it to ~/Library/LaunchAgents,
# creates the private log folder, validates the file with plutil and loads it with launchctl.
#
# Run it from the shell where `node`, `git` and `claude` all work: that shell's PATH goes into
# the plist, because launchd's default PATH has neither Homebrew nor Claude Code.
#
#   scripts/install-mac.sh                 install (or update) and start HQ
#   scripts/install-mac.sh --port 7272     same, on another port (CLI commands need --port too)
#   scripts/install-mac.sh --no-load       write the plist and logs, don't start anything
#   scripts/install-mac.sh --print         print the plist it would write, change nothing
#   scripts/install-mac.sh --uninstall     stop HQ, remove the plist and the logs
#
# SENTINEL_HOME, ECOSYSTEM_HOME, SENTINEL_CLAUDE_BIN, SENTINEL_SANDBOX and CLAUDE_CONFIG_DIR are
# copied into the plist when they are set in your shell. Nothing else from your environment is,
# so tokens for other services stay out of it. SENTINEL_PORT is used as the default port.
set -eu

LABEL=com.sentinel.hq
REPO=$(cd "$(dirname "$0")/.." && pwd -P)
TEMPLATE="$REPO/deploy/$LABEL.plist"
AGENTS="$HOME/Library/LaunchAgents"
PLIST="$AGENTS/$LABEL.plist"
LOGS="$HOME/Library/Logs/Sentinel"
OUT="$LOGS/hq.out.log"
ERR="$LOGS/hq.err.log"
PORT=${SENTINEL_PORT:-}
MODE=install
LOAD=1
WAIT=${SENTINEL_INSTALL_WAIT:-20} # seconds to wait for HQ to print its link

die() { echo "install-mac: $*" >&2; exit 1; }
usage() { sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; }

while [ $# -gt 0 ]; do
  case "$1" in
    --port) { [ $# -ge 2 ] && [ -n "$2" ]; } || die "--port needs a number"; PORT=$2; shift 2 ;;
    --port=*) PORT=${1#--port=}; [ -n "$PORT" ] || die "--port needs a number"; shift ;;
    --no-load) LOAD=0; shift ;;
    --print) MODE=print; shift ;;
    --uninstall) MODE=uninstall; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
done
if [ -n "$PORT" ]; then
  BAD="--port must be a number from 1 to 65535, got '$PORT'"
  case "$PORT" in *[!0-9]*) die "$BAD" ;; esac
  PORT=$(printf '%s' "$PORT" | sed 's/^0*//') # drop leading zeros
  { [ -n "$PORT" ] && [ ${#PORT} -le 5 ] && [ "$PORT" -le 65535 ]; } || die "$BAD"
fi

[ -f "$REPO/bin/sentinel.js" ] || die "can't find bin/sentinel.js next to this script ($REPO)"
[ -f "$TEMPLATE" ] || die "can't find the template $TEMPLATE"

# Fill in the template. Node does it (Sentinel needs Node anyway) so every value is XML-escaped
# exactly, whatever characters the paths contain.
render() {
  R_TEMPLATE="$TEMPLATE" R_NODE="$NODE" R_REPO="$REPO" R_PATH="$PATH" R_LOGS="$LOGS" R_PORT="$PORT" "$NODE" -e '
    const fs = require("fs"); const e = process.env;
    const x = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    let t = fs.readFileSync(e.R_TEMPLATE, "utf8").replace(/<!--\n[\s\S]*?-->\n/, "");
    const args = e.R_PORT ? `    <string>--port</string>\n    <string>${x(e.R_PORT)}</string>\n` : "";
    const env = ["SENTINEL_HOME", "ECOSYSTEM_HOME", "SENTINEL_CLAUDE_BIN", "SENTINEL_SANDBOX", "CLAUDE_CONFIG_DIR"]
      .filter(k => e[k]).map(k => `    <key>${k}</key>\n    <string>${x(e[k])}</string>\n`).join("");
    t = t.replace(/^[ \t]*<!--@@EXTRA_ARGS@@-->\n/m, () => args).replace(/^[ \t]*<!--@@EXTRA_ENV@@-->\n/m, () => env);
    for (const [k, v] of Object.entries({ NODE: e.R_NODE, REPO: e.R_REPO, PATH: e.R_PATH, LOGS: e.R_LOGS })) t = t.split(`@@${k}@@`).join(x(v));
    if (/@@[A-Z_]+@@/.test(t)) { console.error("install-mac: template placeholder left unfilled"); process.exit(1); }
    process.stdout.write(t);'
}

find_node() {
  NODE=$(command -v node || true)
  [ -n "$NODE" ] || die "node isn't on your PATH. Run this from the shell where 'node' works."
  "$NODE" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)' || die "Sentinel needs Node 20 or newer ($NODE is $("$NODE" --version))"
}

if [ "$MODE" = print ]; then find_node; render; exit 0; fi

[ "$(uname -s)" = Darwin ] || die "this installs a macOS LaunchAgent; on other systems run 'sentinel start' (use --print to see the plist)"
UID_=$(id -u)
[ "$UID_" -ne 0 ] || die "run this as yourself, not as root or with sudo: HQ is a per-user LaunchAgent"
DOMAIN="gui/$UID_"
loaded() { launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; }

if [ "$MODE" = uninstall ]; then
  if loaded; then launchctl bootout "$DOMAIN/$LABEL" && echo "Stopped $LABEL."; else echo "$LABEL wasn't loaded."; fi
  rm -f "$PLIST" && echo "Removed $PLIST."
  rm -rf "$LOGS" && echo "Removed $LOGS."
  echo "Your projects, ~/.sentinel and the Agent Council are untouched (docs/OPERATIONS.md, \"Uninstalling\", has the rest)."
  exit 0
fi

find_node
command -v git >/dev/null 2>&1 || die "git isn't on your PATH. Sentinel needs it."
CLAUDE=${SENTINEL_CLAUDE_BIN:-claude}
if ! command -v "$CLAUDE" >/dev/null 2>&1; then
  echo "WARNING: '$CLAUDE' isn't on this shell's PATH, so agent runs will fail under launchd. Install Claude Code or set SENTINEL_CLAUDE_BIN, then run this again." >&2
fi

# Logs first, private: hq.out.log will hold HQ's sign-in link.
mkdir -p "$AGENTS" "$LOGS"
chmod 700 "$LOGS"
touch "$OUT" "$ERR"
chmod 600 "$OUT" "$ERR"

# Write through a temporary file, lint it, then move it into place.
TMP=$(mktemp "$AGENTS/.$LABEL.XXXXXX")
trap 'rm -f "$TMP"' EXIT
render > "$TMP"
plutil -lint "$TMP" >/dev/null || { plutil -lint "$TMP" >&2 || true; die "the generated plist didn't validate; nothing was installed"; }
chmod 644 "$TMP"
mv "$TMP" "$PLIST"
trap - EXIT
echo "Wrote $PLIST (node $NODE, repo $REPO${PORT:+, port $PORT})."

if [ "$LOAD" = 0 ]; then
  echo "Not loaded (--no-load). Start it with: launchctl bootstrap $DOMAIN $PLIST"
  exit 0
fi

# Reload if it's already loaded, so the new plist takes effect.
WAS_LOADED=0
if loaded; then WAS_LOADED=1; launchctl bootout "$DOMAIN/$LABEL" || die "couldn't stop the running $LABEL to reload it"; fi

# Only one HQ per Sentinel home. If another one (say, in a terminal) holds the lock, launchd's copy
# would exit with "already running" and be restarted every few seconds, so don't load it.
LOCK="${SENTINEL_HOME:-$HOME/.sentinel}/sentinel.lock"
lock_pid() { [ -f "$LOCK" ] && "$NODE" -e 'try { const p = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).pid; if (Number.isInteger(p) && p > 0) console.log(p); } catch {}' "$LOCK" || true; }
running() { P=$(lock_pid); [ -n "$P" ] && kill -0 "$P" 2>/dev/null; }
if [ "$WAS_LOADED" = 1 ]; then i=0; while running && [ $i -lt 20 ]; do sleep 0.5; i=$((i + 1)); done; fi
if running; then
  die "Sentinel is already running (pid $P, lock $LOCK), probably in a terminal. Stop it with Ctrl+C, then start the LaunchAgent with: launchctl bootstrap $DOMAIN $PLIST"
fi

BEFORE=$(wc -l < "$OUT" | tr -d ' ')
launchctl bootstrap "$DOMAIN" "$PLIST" || die "launchctl bootstrap failed. Check: launchctl print $DOMAIN/$LABEL"

# Wait for HQ to print its start link (it holds the sign-in key, so it only goes to the private log).
i=0; LINK=""
while [ $i -lt $((WAIT * 2)) ]; do
  LINK=$(tail -n +"$((BEFORE + 1))" "$OUT" | grep -o 'http://127\.0\.0\.1:[0-9]*/?token=[^ ]*' | tail -1 || true)
  [ -n "$LINK" ] && break
  sleep 0.5; i=$((i + 1))
done
if [ -z "$LINK" ]; then
  echo "Loaded, but HQ didn't print its link within ${WAIT}s. Look at: tail $ERR ; launchctl print $DOMAIN/$LABEL | head -20" >&2
  exit 1
fi
SANDBOX=$(tail -n +"$((BEFORE + 1))" "$OUT" | grep -E '^(Sandbox: on|WARNING: sandbox off)' | tail -1 || true)
echo "Sentinel HQ is running under launchd and starts at every login."
echo "Open (keep it private; it changes at every restart): $LINK"
[ -n "$SANDBOX" ] && echo "$SANDBOX"
echo "Get the current link later with: grep -o 'http://127.0.0.1:[0-9]*/?token=[^ ]*' $OUT | tail -1"
echo "Restart: launchctl kickstart -k $DOMAIN/$LABEL    Stop: launchctl bootout $DOMAIN/$LABEL    Remove: $0 --uninstall"
