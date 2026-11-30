# Backlog

The daily agent-army task takes the **first unchecked item**, does it, runs the tests, ships it if they pass, and ticks it off here with the date. One item per day. Add new items anywhere in the list; order is priority.

Repos: Sentinel is this repo (hiaryankn-bit/Margin-Agent-Army). Margin is hiaryankn-bit/Margin, source in `source/`.

## To do

- [ ] Sentinel: refresh README.md, docs/ARCHITECTURE.md and docs/OPERATIONS.md so they describe the current code (permission profiles, verification, merges, locked shared files, signed inbox, HQ security, new routes, test suites). Remove the "Docs update pending" banner. Rewrite Known gaps to list only what is still true. Include the macOS sandbox (src/sandbox.js, `testLoopback`, `sandbox: off`) and the HQ sign-in key / browser session that approvals and settings need (the launchd section must say where the start link ends up).
- [ ] Margin: degrees mode in the workspace. d/dx sin x should be (π/180)·cos x when degrees are on (and likewise for cos and tan). Add tests.
- [ ] Sentinel: CLI commands for settings, cancel, retry, rollback and viewing/verifying the audit log (today these are HQ only). Note: changing settings needs the HQ browser session, so a CLI settings command can only make changes that tighten things (or must point to HQ).
- [ ] Sentinel: ship a launchd plist (deploy/com.sentinel.hq.plist) and scripts/install-mac.sh matching docs/OPERATIONS.md.
- [ ] Margin: parse nested absolute values like `|2|x||`, and treat "1 m in" with no target unit as an error instead of metres × inches.
- [ ] Sentinel: store orders in their own `orders` collection instead of `meta.orders`.
- [ ] Sentinel: make Agent Council runs take an agent slot from the engine's semaphore.
- [ ] Margin: remove the unused `TUT.notesHold` and simplify how second derivatives are displayed.

## Needs Aryan's Mac (not for the daily task)

- Run Sentinel against the real Claude Code CLI: `sentinel doctor`, then one small order on a test project.
- Check the macOS sandbox for real: `sentinel doctor` must show every `sandbox:` probe ok (token unreadable, home not writable, localhost blocked, Claude Code starts). Then watch one engineer run and one council run finish under it; if Claude Code fails inside the sandbox, set `sandbox: off` and note what it tried to touch.
- Try Learn mode in Margin with a real API key.

## Done

- [x] 2026-11-30 Sentinel security: macOS sandbox-exec profiles for test commands (no network, no secret reads, writes only in worktree/temp) and for engineer/tester and council sessions (no secrets, no localhost, Claude config read-only); unsandboxed elsewhere with warnings in `start` and `doctor` (doctor probes the sandbox on a Mac); approvals, settings and loosening a project need an in-memory HQ browser session from the start link's sign-in key. New tests in unit, run and liaison suites.
