# Sentinel Command: operations

How to keep Sentinel running on your Mac, back it up, and fix things when they go wrong.
Commands assume the clone is at `~/Margin-Agent-Army` and the `sentinel` alias from the README.
Sentinel's state is in `~/.sentinel/`. The folder shared with the Agent Council is
`~/.agent-ecosystem/`.

Reminder: Sentinel hasn't been run against the real Claude Code service or a real macOS sandbox
yet. Run `sentinel doctor` and watch the first few missions closely.

## Contents

- [Running it always-on with launchd](#running-it-always-on-with-launchd)
- [Updating](#updating)
- [Backups](#backups)
- [Restoring](#restoring)
- [Rotating the token and keys](#rotating-the-token-and-keys)
- [The sandbox](#the-sandbox)
- [The audit log](#the-audit-log)
- [Recovering from a stuck mission](#recovering-from-a-stuck-mission)
- [A merge approval failed](#a-merge-approval-failed)
- [Cleaning up worktrees and branches](#cleaning-up-worktrees-and-branches)
- [Uninstalling](#uninstalling)

## Running it always-on with launchd

`sentinel start` runs only while its terminal is open. To have HQ start when you log in and
restart if it crashes, use a macOS LaunchAgent.

The repository doesn't ship a LaunchAgent file or an install script yet (it is on the backlog).
Create one yourself with the commands below. The label is `com.sentinel.hq`. These commands were
checked for syntax and the plist was validated, but `launchctl` itself couldn't be tested here, so
check each step's output.

### 1. Create the LaunchAgent

Run this in Terminal, in the shell where `node`, `git` and `claude` all work. It copies that
shell's `PATH` into the file, because launchd's default `PATH` doesn't include Homebrew or
Claude Code. It also creates the log files first, readable only by you, because the output log
will hold HQ's sign-in link (see step 3).

```sh
REPO="$HOME/Margin-Agent-Army"
NODE="$(command -v node)"
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs/Sentinel"
chmod 700 "$HOME/Library/Logs/Sentinel"
touch "$HOME/Library/Logs/Sentinel/hq.out.log" "$HOME/Library/Logs/Sentinel/hq.err.log"
chmod 600 "$HOME/Library/Logs/Sentinel/hq.out.log" "$HOME/Library/Logs/Sentinel/hq.err.log"
cat > "$HOME/Library/LaunchAgents/com.sentinel.hq.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.sentinel.hq</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE</string>
    <string>$REPO/bin/sentinel.js</string>
    <string>start</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$REPO</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>$PATH</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>$HOME/Library/Logs/Sentinel/hq.out.log</string>
  <key>StandardErrorPath</key>
  <string>$HOME/Library/Logs/Sentinel/hq.err.log</string>
</dict>
</plist>
EOF
plutil -lint "$HOME/Library/LaunchAgents/com.sentinel.hq.plist"
```

`plutil` should print `OK`. If a path contains `&` or `<`, the file won't be valid XML. Move the
clone to a plain path.

To use another port, add `<string>--port</string>` and `<string>7272</string>` after
`<string>start</string>`. CLI commands then need `--port 7272` too. Other environment variables
(`SENTINEL_CLAUDE_BIN`, `SENTINEL_SANDBOX`) go in the `EnvironmentVariables` dict next to `PATH`.

The test command and the agents inherit HQ's environment (agents only an allowlisted part of it),
so don't put tokens for other services in this plist.

### 2. Load, check, stop

Stop any `sentinel start` running in a terminal first (Ctrl+C). Only one HQ can run per
`~/.sentinel`: while another one runs, the launchd copy exits with "Sentinel is already running
for ... (pid N)" in `hq.err.log`, and launchd keeps restarting it every few seconds.

```sh
# start it now and at every login
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.sentinel.hq.plist

# is it running? (look for "state = running" and a pid)
launchctl print gui/$(id -u)/com.sentinel.hq | head -20

# restart it (after an update, for example)
launchctl kickstart -k gui/$(id -u)/com.sentinel.hq

# stop it and keep it stopped until you bootstrap again
launchctl bootout gui/$(id -u)/com.sentinel.hq
```

On older macOS versions, the equivalents are
`launchctl load -w ~/Library/LaunchAgents/com.sentinel.hq.plist` and
`launchctl unload -w ~/Library/LaunchAgents/com.sentinel.hq.plist`.

`KeepAlive` means that if you `kill` the process, launchd starts it again. Use `bootout` to
really stop it. `sentinel halt` stops the agents, not HQ.

### 3. Logs and the HQ link

Under launchd there is no terminal, so **the start link, with its sign-in key, is written to
`~/Library/Logs/Sentinel/hq.out.log`**, after "Sentinel HQ is running." and "Open:". Every start
(login, crash, `kickstart`) appends a new link with a new key; only the newest one can sign in.

```sh
# the current sign-in link: open it in your browser to approve and change settings
grep -o 'http://127.0.0.1:[0-9]*/?token=[^ ]*' ~/Library/Logs/Sentinel/hq.out.log | tail -1

# whether the sandbox is on (printed at every start)
grep -E '^(Sandbox: on|WARNING: sandbox off)' ~/Library/Logs/Sentinel/hq.out.log | tail -1

tail -f ~/Library/Logs/Sentinel/hq.err.log     # errors, including uncaught exceptions

# a view-only link (no sign-in key: look around, give orders, deny, but not approve)
echo "http://127.0.0.1:7171/?token=$(cat ~/.sentinel/token)"
```

Treat `hq.out.log` like a password while HQ is running: anything that can read it and reach
`127.0.0.1` can approve merges until the next restart. It lives outside `~/.sentinel`, so the
macOS sandbox doesn't hide it from test commands and agent sessions; it does stop them from
reaching localhost to use it. After you've opened the link, you can clear the file with
`: > ~/Library/Logs/Sentinel/hq.out.log` (the browser session stays signed in until HQ restarts).
To get a fresh link, restart HQ with `launchctl kickstart -k gui/$(id -u)/com.sentinel.hq`.

If the error log shows `EADDRINUSE`, something else is using port 7171. In the current code the
process then stays up without an HQ (the log still shows a link, but nothing answers), so
`bootout`, free the port, and `bootstrap` again.

Nothing runs while the Mac is asleep. With the lid closed on battery, expect Sentinel to pause.

## Updating

There are no dependencies to install. An update is a `git pull`.

```sh
launchctl bootout gui/$(id -u)/com.sentinel.hq     # or Ctrl+C in the terminal running it
cd ~/Margin-Agent-Army
git pull
sentinel install-envoy                             # if you use the Agent Council: keeps the skill current
sentinel doctor
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.sentinel.hq.plist   # or: sentinel start
```

`doctor` fails the envoy check until the installed skill matches the repository's copy.

There is no data migration system. On start, Sentinel only adds missing config keys with their
defaults, and moves its id counters past any id already on disk. Read the commit log before
pulling a big change, and take a backup first.

## Backups

Stop HQ first so every file is written out (it flushes on SIGTERM/Ctrl+C).

| Path | What it is | Back up? |
|---|---|---|
| `~/.sentinel/data/` | Organization, missions, memory, proposals, reports, approvals, runs, config, spend, orders | **Yes**. This is the important part. |
| `~/.sentinel/logs/` | `audit.jsonl` and `audit.head` (keep them together), any `audit.jsonl.torn-*` | **Yes** |
| `~/.sentinel/token` | HQ access token | Optional. A new one is made if it's missing. Treat it like a password. |
| `~/.sentinel/agent-settings*.json`, `sentinel.lock` | Rewritten at every start | No |
| `~/.sentinel/workspaces/` | Git worktrees of missions in progress, and the council's `council-*` worktrees with its session records | No. Worktrees belong to your projects' git data and can't be restored on their own. Copy a council session folder out if you want to keep it. |
| `~/.agent-ecosystem/` | Shared registry, requests, claims, intel, inbox, `envoy.key` | **Yes**, but the Agent Council uses it too. Back it up, and restore it with care. It contains the envoy signing key. |
| Your projects | The real code | Push to GitHub as usual. Mission branches (`sentinel/m-*`) live in each project's own git. |

```sh
launchctl bootout gui/$(id -u)/com.sentinel.hq
STAMP=$(date +%Y%m%d-%H%M)
mkdir -p ~/SentinelBackups && chmod 700 ~/SentinelBackups
tar -czf ~/SentinelBackups/sentinel-$STAMP.tgz -C ~ \
  .sentinel/data .sentinel/logs .agent-ecosystem
chmod 600 ~/SentinelBackups/sentinel-$STAMP.tgz
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.sentinel.hq.plist
```

Don't put the backup inside the repository. The repository is public, and the data includes your
project paths, agent memory, council exchanges and the envoy key.

## Restoring

```sh
launchctl bootout gui/$(id -u)/com.sentinel.hq
mv ~/.sentinel/data ~/.sentinel/data.before-restore     # keep what you had, just in case
mv ~/.sentinel/logs ~/.sentinel/logs.before-restore
tar -xzf ~/SentinelBackups/sentinel-YYYYMMDD-HHMM.tgz -C ~ .sentinel/data .sentinel/logs
# only if the shared folder is damaged, and the Agent Council isn't in the middle of something:
# tar -xzf ~/SentinelBackups/sentinel-YYYYMMDD-HHMM.tgz -C ~ .agent-ecosystem
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.sentinel.hq.plist
```

Restore `audit.jsonl` and `audit.head` together. A log restored without its matching head file
looks truncated or rewritten to the integrity check.

After a restore:

- Missions that were active in the backup resume at their stage. A mission past delegation
  whose worktree no longer exists fails after three errors. Cancel those (see below) and clean
  up with `git worktree prune` in the project.
- If HQ finds a private data file it can't parse at start, it renames it to
  `<name>.json.corrupt-<time>` and starts that collection empty. If you see one in
  `~/.sentinel/data/`, stop HQ and restore that file. An empty `personnel.json` makes Sentinel
  found a fresh roster, losing performance history.
- A shared file in `~/.agent-ecosystem/` that doesn't parse is copied to `.corrupt-<time>` and
  left alone; Sentinel won't write it until it parses again. Fix or restore it.

## Rotating the token and keys

**The HQ token** is in `~/.sentinel/token` (readable only by you). Rotate it if the HQ link was
shared or shown on screen.

```sh
launchctl bootout gui/$(id -u)/com.sentinel.hq     # or Ctrl+C
rm ~/.sentinel/token
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.sentinel.hq.plist   # or: sentinel start
```

A new random token is created at start. Old browser cookies stop working: open the new link once
in each browser. CLI commands read the file each time, so they keep working.

**The sign-in key** changes every time HQ starts and is never stored, so a restart is a rotation.
Browser sessions end with it.

**The envoy signing key** (`~/.agent-ecosystem/envoy.key`) signs messages from the Agent Council.
Rotate it if it was copied anywhere:

```sh
launchctl bootout gui/$(id -u)/com.sentinel.hq
rm ~/.agent-ecosystem/envoy.key
sentinel install-envoy                             # writes a new key (mode 600)
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.sentinel.hq.plist
```

The envoy skill reads the key file each time it signs, so the council needs nothing else. Messages
signed with the old key that are still in `inbox/` will be set aside as `.badsig`.

## The sandbox

On macOS, Sentinel runs test commands, engineer/tester sessions and Agent Council runs under
`sandbox-exec` (details in [ARCHITECTURE.md](ARCHITECTURE.md#the-sandbox)). It has only been tested
with a stand-in, so check it on your Mac:

1. `sentinel doctor`: the `sandbox` line and every `sandbox: ...` probe must be `ok`. In
   particular "tests can't read Sentinel's token", "tests can't reach localhost (HQ)" and
   "Claude Code starts in the agent sandbox".
2. `sentinel start` prints `Sandbox: on.` (under launchd, check the log as in step 3 above).
3. Watch the first engineer run and the first council run finish. Test runs are audited with
   `sandboxed: true` (`grep '"tests.run"' ~/.sentinel/logs/audit.jsonl | tail`), and agent runs
   and council requests record it too.

If Claude Code or your tests fail inside the sandbox:

- **Tests that need their own local servers** (a test database, a dev server): turn on the
  project's `testLoopback` (see the README, "Register a project"). Localhost then works for the
  tests, except HQ's port. Tests that need the internet can't run in the test sandbox.
- **Something else** (Claude Code can't start, a tool needs a folder it can't write): turn the
  sandbox off for now and note the error, so the profile can be fixed. Either set
  `SENTINEL_SANDBOX=off` in the environment HQ starts with (the plist's `EnvironmentVariables`, or
  `SENTINEL_SANDBOX=off sentinel start`), or set `"sandbox": "off"` in
  `~/.sentinel/data/config.json` while HQ is stopped. `sentinel start` and `doctor` will then warn
  that runs are unsandboxed. Remove it to turn the sandbox back on.

## The audit log

Every significant action is one JSON line in `~/.sentinel/logs/audit.jsonl`:

```json
{"at":"2026-11-29T18:02:11.512Z","actor":"USER","action":"approval.approved","detail":{"id":"A-0003","action":"merge","mission":"M-0004"},"prev":"1f0c9e2a7b3d4c5e6f708192","hash":"a41b2c3d4e5f60718293a4b5"}
```

- `actor` is a personnel id, `USER` (you), `system`, `scheduler` or `sentinel`.
- `action` examples: `hq.start`, `hq.signin`, `hq.error`, `org.founded`, `order.received`,
  `mission.<stage>`, `mission.duplicate`, `mission.runs.killed`, `tests.run`, `tests.watch`,
  `approval.requested`, `approval.approved`, `approval.denied`, `proposal.accepted`,
  `proposal.rejected`, `proposal.duplicate`, `project.register`, `project.update`,
  `config.update`, `personnel.<act>`, `ops.<op>`, `council.request`, `council.inbound`,
  `council.escalation`, `inbox.unsigned`, `inbox.badsig`, `inbox.invalid`, `inbox.duplicate`,
  `inbox.error`, `claim.error`, `org.halt`, `org.resume`, `job.<name>`, `job.error`,
  `audit.recovered`, `uncaught`, `unhandled`.
- `hash` is the first 24 hex characters of the SHA-256 of the entry without `hash`. `prev` is the
  previous entry's hash, and the first entry's `prev` is `genesis`. Changing or deleting any
  entry breaks every hash after it.
- `~/.sentinel/logs/audit.head` holds `{hash, n}` of the last entry written. If entries are
  removed from the end (or the whole log is rewritten), the log no longer reaches that head.
- If the Mac loses power mid-write, the next start moves the partial last line to
  `audit.jsonl.torn-<time>` and adds an `audit.recovered` entry, so the chain stays intact.

**Read it.** HQ → Audit log shows the latest entries and says "intact" or "BROKEN at entry N". It
fails on an unreadable line, a broken chain, an altered entry, or a log that doesn't reach the
head file. From the terminal:

```sh
tail -n 20 ~/.sentinel/logs/audit.jsonl
grep '"approval\.' ~/.sentinel/logs/audit.jsonl | tail      # every approval decision
grep '"hq.signin"' ~/.sentinel/logs/audit.jsonl | tail      # every browser sign-in
```

`sentinel audit` prints the latest entries (`--limit N`) and the result of the same check;
`sentinel audit --verify` prints only the check and exits 1 if the log is broken, so it fits in a
script. It reads the files directly (head file first, so a write by a running HQ can't give a
false alarm) and works whether or not HQ is running.

**Verify it yourself**, without Sentinel's code, and without HQ running (with HQ running, a write
between reading the log and the head file can give a false alarm):

```sh
node -e '
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const file = process.argv[1]; let head = null, prev = "genesis", n = 0, headOk = false;
try { head = JSON.parse(fs.readFileSync(path.join(path.dirname(file), "audit.head"), "utf8")); } catch {}
for (const line of fs.readFileSync(file, "utf8").split("\n").filter(Boolean)) {
  let e; try { e = JSON.parse(line); } catch { console.log("BROKEN: entry " + n + " is unreadable"); process.exit(1); }
  const { hash, ...rest } = e;
  if (rest.prev !== prev || crypto.createHash("sha256").update(JSON.stringify(rest)).digest("hex").slice(0, 24) !== hash) { console.log("BROKEN at entry " + n + " (counting from 0)"); process.exit(1); }
  prev = hash; n++; if (head && n === head.n && hash === head.hash) headOk = true;
}
if (head && head.n > 0 && !headOk) { console.log("BROKEN: audit.head expects " + head.n + " entries ending in " + head.hash + "; the log has " + n); process.exit(1); }
console.log("Intact: " + n + " entries. Last hash: " + prev);
' ~/.sentinel/logs/audit.jsonl
```

Limits of the check:

- The head file sits next to the log. Anyone who can write to your home folder could rewrite the
  log and the head file together. This detects accidents and casual edits, not a determined
  attacker on your own account. Writing down the entry count and last hash now and then (or
  keeping backups) lets you compare later.

## Recovering from a stuck mission

Start with `sentinel status`. Each active mission shows its stage and what it's waiting for.
Then open the mission in HQ to read its history.

| You see | Meaning | What to do |
|---|---|---|
| `waiting: approval` | A high-risk mission, or a joint mission proposed by the Agent Council, needs you | `sentinel approvals`, then approve in HQ (signed-in browser) or `sentinel deny A-…` |
| `waiting: budget` | Today's budget is spent | Wait for midnight UTC, or raise the budget in Settings |
| `waiting: conflict` | The Agent Council claims the same files (or the whole project) | Check `~/.agent-ecosystem/claims.json`. It continues when the council removes its claim. Don't delete the council's claim unless you know its work is over (take the `claims.json.lock` folder lock if you edit it). |
| `waiting: council` | Waiting for a council answer | Normal while the session runs (up to 60 minutes). The mission continues on its own after 90 minutes without an answer. |
| No wait, but no progress | A run may be stuck, or HQ hit an error | HQ → Headquarters → Running agents. An attempt times out after 25 minutes (engineers) or 6 minutes (officers), and timeouts are retried up to 3 times, so one step can take over an hour. If nothing is running, restart HQ. |
| `failed` | 3 rework attempts, 3 errors in one stage, a failed code dependency, or no agent to staff it | Read the history. Fix the cause (tests, test command, Claude Code login, inactive agents), then **Retry** in HQ. |

**Cancel + retry** stops the mission's running agents, clears any wait and resumes the mission at
its current stage, with its attempts and error counts reset and its work claim back in
`claims.json`. Use it for a mission waiting on something that will never happen:

1. HQ → open the mission → **Cancel mission**.
2. Open it again → **Retry**.

**Restarting HQ** is safe. Active missions resume at their stage. Runs that were in progress are
marked failed ("Interrupted by a restart") and that stage runs again. A halt is kept until you
resume. A council session that was running is lost: its request stays `running` in
`requests.json`, and asking the council the same thing again for that project returns the stale
request instead of a new session (a known gap). Ask with a differently worded topic.

**If Claude Code itself is the problem** (logged out, plan limit reached), every run fails the
same way. Halt (`sentinel halt`), fix Claude Code (`claude` in a terminal), then `sentinel resume`
and retry the failed missions.

## A merge approval failed

Before merging, Sentinel checks that your checkout is on the base branch with no uncommitted
changes, and dry-runs the merge. If anything fails, nothing is changed, HQ shows the reason, and
the approval **stays pending**.

- **Wrong branch, detached HEAD or uncommitted changes:** in your project, `git status`, switch to
  the base branch, commit or stash, then approve again in HQ.
- **"... conflicts with main in: ..."**: your base branch moved on and the mission branch no
  longer merges cleanly. A complete mission can't be sent back for rework from HQ. Either merge it
  by hand and resolve the conflict yourself, or deny the approval and give the order again.

To merge by hand:

```sh
cd ~/code/margin                 # your project
git status                       # commit or stash your changes
git switch main                  # the mission's base branch
git log --oneline main..sentinel/m-0004     # what you're about to merge
git merge --no-ff sentinel/m-0004 -m "Merge M-0004"
npm test                         # your test command
git worktree remove ~/.sentinel/workspaces/margin/M-0004
sentinel deny A-0007             # close the pending approval so it doesn't linger
```

HQ won't know about a hand merge, so its **Roll back the merge** button won't work for it. To undo:
`git revert -m 1 <merge commit>`.

A rollback approval works the same way: a dirty checkout or a revert that conflicts with later
changes leaves it pending and changes nothing. To revert by hand: `git revert -m 1 <merge sha>`.
The sha is in the mission history ("Merged into main: abc12345 → def67890"; use the second one).

## Cleaning up worktrees and branches

Mission worktrees are removed after a merge. Failed, cancelled and rejected missions keep theirs,
and every mission keeps its branch. In each project:

```sh
cd ~/code/margin
git worktree list                                   # Sentinel's are under ~/.sentinel/workspaces/
git worktree remove --force ~/.sentinel/workspaces/margin/M-0002
git worktree prune                                  # forget worktrees whose folder is gone
git branch --list 'sentinel/*'
git branch -D sentinel/m-0002                       # only once you're sure you don't need it
```

Only remove worktrees of missions that are not active.

`council-x-*` worktrees hold the records of council sessions Sentinel asked for. Sentinel never
removes them. When you no longer need a session's records (copy
`.claude/council/sessions/<slug>/` somewhere first if you do), remove it the same way:
`git worktree remove --force ~/.sentinel/workspaces/margin/council-x-0001`. Its files are
read-only, which `--force` handles.

A `<folder>.stale-<time>` folder under `workspaces/` is a leftover that was no longer a worktree.
Sentinel set it aside instead of deleting it; delete it once you've checked it.

## Uninstalling

This removes Sentinel and leaves your projects and the Agent Council intact.

1. **Stop HQ.**

   ```sh
   launchctl bootout gui/$(id -u)/com.sentinel.hq 2>/dev/null
   rm -f ~/Library/LaunchAgents/com.sentinel.hq.plist
   rm -rf ~/Library/Logs/Sentinel
   ```

   If you ran it in a terminal instead, press Ctrl+C.

2. **Clean up each project** with the commands in
   [Cleaning up worktrees and branches](#cleaning-up-worktrees-and-branches), including the
   `council-*` worktrees. Merged changes stay in your history; they are your code now.

3. **Remove the envoy skill** (if you installed it):

   ```sh
   rm -rf ~/.claude/skills/council-envoy
   ```

4. **Decide about the data.** Take a backup first if you might want it back.

   ```sh
   rm -rf ~/.sentinel          # all of Sentinel's state, logs, worktree folders and token
   ```

   Leave `~/.agent-ecosystem/` if you use the Agent Council. It holds the shared project registry
   and the council's own claims and intel. If you're sure nothing else uses it, you can delete
   `~/.agent-ecosystem/envoy.key`, `~/.agent-ecosystem/intel/sentinel-*.md`, or the whole folder.

5. **Remove the clone and the alias.**

   ```sh
   rm -rf ~/Margin-Agent-Army
   ```

   Then delete the `alias sentinel=...` line from `~/.zshrc`.
