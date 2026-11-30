# Backlog

The daily agent-army task takes the **first unchecked item**, does it, runs the tests, ships it if they pass, and ticks it off here with the date. One item per day. Add new items anywhere in the list; order is priority.

Repos: Sentinel is this repo (hiaryankn-bit/Margin-Agent-Army). Margin is hiaryankn-bit/Margin, source in `source/`.

## To do

- [ ] Sentinel (security, do first): the registered test command runs code the engineer agents wrote, as Aryan's user, with network access. That code could read ~/.sentinel/token and approve its own merge through HQ. On macOS, run test commands (and Council runs) under `sandbox-exec` with a profile that denies network (including localhost) and reads of ~/.sentinel, ~/.agent-ecosystem/envoy.key, ~/.ssh and ~/.aws, and allows writes only inside the worktree and temp dirs. Fall back to running unsandboxed with a clear warning in `sentinel doctor` on other systems. Also make approval POSTs require a per-browser-session secret held only in HQ's memory, not derivable from the token file. Add tests.
- [ ] Sentinel: refresh README.md, docs/ARCHITECTURE.md and docs/OPERATIONS.md so they describe the current code (permission profiles, verification, merges, locked shared files, signed inbox, HQ security, new routes, test suites). Remove the "Docs update pending" banner. Rewrite Known gaps to list only what is still true.
- [ ] Margin: degrees mode in the workspace. d/dx sin x should be (π/180)·cos x when degrees are on (and likewise for cos and tan). Add tests.
- [ ] Sentinel: CLI commands for settings, cancel, retry, rollback and viewing/verifying the audit log (today these are HQ only).
- [ ] Sentinel: ship a launchd plist (deploy/com.sentinel.hq.plist) and scripts/install-mac.sh matching docs/OPERATIONS.md.
- [ ] Margin: parse nested absolute values like `|2|x||`, and treat "1 m in" with no target unit as an error instead of metres × inches.
- [ ] Sentinel: store orders in their own `orders` collection instead of `meta.orders`.
- [ ] Sentinel: make Agent Council runs take an agent slot from the engine's semaphore.
- [ ] Margin: remove the unused `TUT.notesHold` and simplify how second derivatives are displayed.

## Needs Aryan's Mac (not for the daily task)

- Run Sentinel against the real Claude Code CLI: `sentinel doctor`, then one small order on a test project.
- Try Learn mode in Margin with a real API key.

## Done

