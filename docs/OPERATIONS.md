# Sentinel Command: operations

How to keep Sentinel running on your Mac, back it up, and fix things when they go wrong.
Commands assume the clone is at `~/Margin-Agent-Army` and the `sentinel` alias from the README.
Sentinel's state is in `~/.sentinel/`. The folder shared with the Agent Council is
`~/.agent-ecosystem/`.

Reminder: Sentinel hasn't been run against the real Claude Code service yet. Watch the first
few missions closely.

## Contents

- [Running it always-on with launchd](#running-it-always-on-with-launchd)
- [Updating](#updating)
- [Backups](#backups)
- [Restoring](#restoring)
- [Rotating the token](#rotating-the-token)
- [The audit log](#the-audit-log)
- [Recovering from a stuck mission](#recovering-from-a-stuck-mission)
- [A merge approval failed](#a-merge-approval-failed)
- [Cleaning up worktrees and branches](#cleaning-up-worktrees-and-branches)
- [Uninstalling](#uninstalling)

## Running it always-on with launchd

`sentinel start` runs only while its terminal is open. To have HQ start when you log in and
restart if it crashes, use a macOS LaunchAgent.

The repository doesn't ship a LaunchAgent file or an install script yet. Create one yourself
with the commands below. The label is `com.sentinel.hq`. These commands were checked for
syntax and the plist was validated, but `launchctl` itself couldn't be tested here, so check
each step's output.

### 1. Create the LaunchAgent

Run this in Terminal, in the shell where `node`, `git` and `claude` all work. It copies that
shell's `PATH` into the file, because launchd's default `PATH` doesn't include Homebrew or
Claude Code.

```sh
REPO="$HOME/Margin-Agent-Army"
NODE="$(command -v node)"
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs/Sentinel"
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
`<string>start</string>`. CLI commands then need `--port 7272` too.

### 2. Load, check, stop

Stop any `sentinel start` running in a terminal first (Ctrl+C), or the port will be taken.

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

```sh
tail -f ~/Library/Logs/Sentinel/hq.out.log     # the "Sentinel HQ is running" banner and the link
tail -f ~/Library/Logs/Sentinel/hq.err.log     # errors, including uncaught exceptions
echo "http://127.0.0.1:7171/?token=$(cat ~/.sentinel/token)"
```

If the error log shows `EADDRINUSE`, something else is using port 7171, often a second HQ.
In the current code the process then stays up without an HQ, so `bootout`, free the port, and
`bootstrap` again.

Nothing runs while the Mac is asleep. With the lid closed on battery, expect Sentinel to pause.

## Updating

There are no dependencies to install. An update is a `git pull`.

```sh
launchctl bootout gui/$(id -u)/com.sentinel.hq     # or Ctrl+C in the terminal running it
cd ~/Margin-Agent-Army
git pull
sentinel doctor
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.sentinel.hq.plist   # or: sentinel start
```

If you installed the envoy skill, run `sentinel install-envoy` again so the council gets the
new version.

There is no data migration system. On start, Sentinel only adds missing config keys with their
defaults. Read the release notes or the commit log before pulling a big change, and take a backup
first.

## Backups

Stop HQ first so every file is written out (it flushes on SIGTERM/Ctrl+C).

| Path | What it is | Back up? |
|---|---|---|
| `~/.sentinel/data/` | Organization, missions, memory, proposals, reports, approvals, runs, config, spend | **Yes**. This is the important part. |
| `~/.sentinel/logs/` | `audit.jsonl` (and any helper files next to it) | **Yes** |
| `~/.sentinel/token` | HQ access token | Optional. A new one is made if it's missing. Treat it like a password. |
| `~/.sentinel/workspaces/` | Git worktrees of missions in progress | No. They belong to your projects' git data and can't be restored on their own. |
| `~/.agent-ecosystem/` | Shared registry, requests, claims, intel, inbox | **Yes**, but the Agent Council uses it too. Back it up, and restore it with care. |
| Your projects | The real code | Push to GitHub as usual. Mission branches (`sentinel/m-*`) live in each project's own git. |

```sh
launchctl bootout gui/$(id -u)/com.sentinel.hq
STAMP=$(date +%Y%m%d-%H%M)
mkdir -p ~/SentinelBackups
tar -czf ~/SentinelBackups/sentinel-$STAMP.tgz -C ~ \
  .sentinel/data .sentinel/logs .agent-ecosystem
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.sentinel.hq.plist
```

Don't put the backup inside the repository. The repository is public, and the data includes your
project paths, agent memory and council exchanges.

## Restoring

```sh
launchctl bootout gui/$(id -u)/com.sentinel.hq
mv ~/.sentinel/data ~/.sentinel/data.before-restore     # keep what you had, just in case
tar -xzf ~/SentinelBackups/sentinel-YYYYMMDD-HHMM.tgz -C ~ .sentinel/data .sentinel/logs
# only if the shared folder is damaged, and the Agent Council isn't in the middle of something:
# tar -xzf ~/SentinelBackups/sentinel-YYYYMMDD-HHMM.tgz -C ~ .agent-ecosystem
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.sentinel.hq.plist
```

After a restore:

- Missions that were active in the backup resume at their stage. If their worktree no longer
  exists, cancel them (see below) and clean up with `git worktree prune` in the project.
- If HQ finds a file it can't parse at start, it renames it to `<name>.json.corrupt-<time>` and
  starts that collection empty. If you see one in `~/.sentinel/data/`, stop HQ and restore that
  file. An empty `personnel.json` makes Sentinel found a fresh roster, losing performance history.

## Rotating the token

The token is in `~/.sentinel/token` (readable only by you). Rotate it if the HQ link was shared
or shown on screen.

```sh
launchctl bootout gui/$(id -u)/com.sentinel.hq     # or Ctrl+C
rm ~/.sentinel/token
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.sentinel.hq.plist   # or: sentinel start
echo "http://127.0.0.1:7171/?token=$(cat ~/.sentinel/token)"
```

A new random token is created at start. Old browser cookies stop working: open the new link once
in each browser. CLI commands read the file each time, so they keep working.

## The audit log

Every significant action is one JSON line in `~/.sentinel/logs/audit.jsonl`:

```json
{"at":"2026-11-29T18:02:11.512Z","actor":"USER","action":"approval.approved","detail":{"id":"A-0003","action":"merge","mission":"M-0004"},"prev":"1f0c9e2a7b3d4c5e6f708192","hash":"a41b2c3d4e5f60718293a4b5"}
```

- `actor` is a personnel id, `USER` (you), `system`, `scheduler` or `sentinel`.
- `action` examples: `hq.start`, `org.founded`, `order.received`, `mission.<stage>`,
  `mission.duplicate`, `tests.run`, `tests.watch`, `approval.requested`, `approval.approved`,
  `approval.denied`, `proposal.accepted`, `proposal.rejected`, `project.register`,
  `config.update`, `personnel.<act>`, `council.request`, `council.inbound`, `inbox.error`,
  `org.halt`, `org.resume`, `job.<name>`, `job.error`, `uncaught`.
- `hash` is the first 24 hex characters of the SHA-256 of the entry without `hash`. `prev` is the
  previous entry's hash, and the first entry's `prev` is `genesis`. Changing or deleting any
  entry breaks every hash after it.

**Read it.** HQ → Audit log shows the latest 400 entries and says "intact" or "BROKEN at entry N".
From the terminal:

```sh
tail -n 20 ~/.sentinel/logs/audit.jsonl
grep '"approval\.' ~/.sentinel/logs/audit.jsonl | tail      # every approval decision
```

**Verify it yourself**, without HQ running:

```sh
node -e '
const fs = require("fs"), crypto = require("crypto");
let prev = "genesis", n = 0;
for (const line of fs.readFileSync(process.argv[1], "utf8").split("\n").filter(Boolean)) {
  const { hash, ...rest } = JSON.parse(line);
  const ok = rest.prev === prev && crypto.createHash("sha256").update(JSON.stringify(rest)).digest("hex").slice(0, 24) === hash;
  if (!ok) { console.log("BROKEN at entry " + n + " (counting from 0)"); process.exit(1); }
  prev = hash; n++;
}
console.log("Intact: " + n + " entries. Last hash: " + prev);
' ~/.sentinel/logs/audit.jsonl
```

Limits of the check:

- A chain can't show that lines were removed **from the end**. Write down the entry count and
  last hash now and then (or keep backups), and compare.
- In the committed code, HQ's built-in check stops quietly at an unreadable line and still says
  "intact". The script above stops with an error instead. A torn last line can happen if the
  Mac loses power mid-write.
- Anyone who can write to your home folder could rewrite the whole chain. This detects accidents
  and casual edits, not a determined attacker on your own account.

## Recovering from a stuck mission

Start with `sentinel status`. Each active mission shows its stage and what it's waiting for.
Then open the mission in HQ to read its history.

| You see | Meaning | What to do |
|---|---|---|
| `waiting: approval` | A high-risk mission needs you | `sentinel approvals`, then `sentinel approve A-…` or `deny` |
| `waiting: budget` | Today's budget is spent | Wait for midnight UTC, or raise the budget in Settings |
| `waiting: conflict` | The Agent Council claims the same files | Check `~/.agent-ecosystem/claims.json`. It continues when the council removes its claim. Don't delete the council's claim unless you know its work is over. |
| `waiting: council` | Waiting for a council answer | Normal for up to 60 minutes. If HQ restarted while the council was running, the request stays `running` and the mission waits forever. Fix it with cancel + retry (below). |
| No wait, but no progress | A run may be stuck or HQ hit an error | HQ → Headquarters → Running agents. An attempt times out after 25 minutes (engineers) or 6 minutes (officers), and timeouts are retried up to 3 times, so one step can take over an hour. If nothing is running, restart HQ. |
| `failed` | 3 rework attempts or 3 errors in one stage | Read the history. Fix the cause (tests, test command, Claude Code login), then **Retry** in HQ. |

**Cancel + retry** clears any wait and resumes the mission at its current stage, with its
attempts and error counts reset. Use it for a mission waiting on something that will never
happen:

1. HQ → open the mission → **Cancel mission**.
2. Open it again → **Retry**.

The mission's claim in `claims.json` isn't re-added by a retry, so the council won't see it as
in progress.

**Restarting HQ** is safe. Active missions resume at their stage. Runs that were in progress are
marked failed ("Interrupted by a restart") and that stage runs again. A halt is kept until you
resume.

**If Claude Code itself is the problem** (logged out, plan limit reached), every run fails the
same way. Halt (`sentinel halt`), fix Claude Code (`claude` in a terminal), then `sentinel resume`
and retry the failed missions.

## A merge approval failed

Merging needs your project checkout on the base branch with no uncommitted changes. If it isn't,
the approve step shows an error and nothing is merged. In the current code the approval is
**still marked approved**, and HQ can't create a new one for that mission. Merge by hand
instead:

```sh
cd ~/code/margin                 # your project
git status                       # commit or stash your changes
git switch main                  # the mission's base branch
git log --oneline main..sentinel/m-0004     # what you're about to merge
git merge --no-ff sentinel/m-0004 -m "Merge M-0004"
npm test                         # your test command
git worktree remove ~/.sentinel/workspaces/margin/M-0004
```

HQ won't know about a hand merge, so its **Roll back the merge** button won't work for it. To undo:
`git revert -m 1 <merge commit>`.

The same applies to a failed rollback approval: run `git revert --no-edit -m 1 <merge sha>`
yourself. The sha is in the mission history ("Merged into main: abc12345 → def67890"; use the
second one).

## Cleaning up worktrees and branches

Worktrees are removed after a merge. Failed, cancelled and rejected missions keep theirs, and every
mission keeps its branch. In each project:

```sh
cd ~/code/margin
git worktree list                                   # Sentinel's are under ~/.sentinel/workspaces/
git worktree remove --force ~/.sentinel/workspaces/margin/M-0002
git worktree prune                                  # forget worktrees whose folder is gone
git branch --list 'sentinel/*'
git branch -D sentinel/m-0002                       # only once you're sure you don't need it
```

Only remove worktrees of missions that are not active.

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
   [Cleaning up worktrees and branches](#cleaning-up-worktrees-and-branches). Merged changes stay
   in your history; they are your code now.

3. **Remove the envoy skill** (if you installed it):

   ```sh
   rm -rf ~/.claude/skills/council-envoy
   ```

4. **Decide about the data.** Take a backup first if you might want it back.

   ```sh
   rm -rf ~/.sentinel          # all of Sentinel's state, logs and token
   ```

   Leave `~/.agent-ecosystem/` if you use the Agent Council. It holds the shared project registry
   and the council's own claims and intel. If you're sure nothing else uses it, you can delete
   `~/.agent-ecosystem/intel/sentinel-*.md` or the whole folder.

5. **Remove the clone and the alias.**

   ```sh
   rm -rf ~/Margin-Agent-Army
   ```

   Then delete the `alias sentinel=...` line from `~/.zshrc`.
