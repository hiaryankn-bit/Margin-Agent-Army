# Backlog

The daily agent-army task takes the **first unchecked item**, does it, runs the tests, ships it if they pass, and ticks it off here with the date. One item per day. Add new items anywhere in the list; order is priority.

Repos: Sentinel is this repo (hiaryankn-bit/Margin-Agent-Army). Margin is hiaryankn-bit/Margin, source in `source/`.

## To do


## Needs Aryan's Mac (not for the daily task)

- Run Sentinel against the real Claude Code CLI: `sentinel doctor`, then one small order on a test project.
- Check the macOS sandbox for real: `sentinel doctor` must show every `sandbox:` probe ok (token unreadable, home not writable, localhost blocked, Claude Code starts). Then watch one engineer run and one council run finish under it; if Claude Code fails inside the sandbox, set `sandbox: off` and note what it tried to touch.
- Try Learn mode in Margin with a real API key.
- Run `scripts/install-mac.sh` for real, check `launchctl print gui/$(id -u)/com.sentinel.hq` shows it running and the printed link signs in, then `--uninstall`.

## Done

- [x] 2026-12-14 Margin second derivatives: d²/dx² f (also d^2/dx^2, \frac{d^2}{dx^2}, d/dx d/dx — previously misread as products of a variable d) shows as d²/dx²[f] with step checks; "d/dx of last step" after d/dx f writes d²/dx² f; derivatives are tidied (one rational coefficient × integer powers, factors merge/cancel, like terms add: −1/(4x√x) not −(2·1/(2√x))/(2√x)²), with a fallback if a tidy ever evaluates differently; unused TUT.notesHold removed. test_mathx.js 410 → 2190 checks; all suites, build and browser smoke test pass. APP_VER 2026.12.14.1.
- [x] 2026-12-13 Sentinel council slots: new Engine.withSlot(fn) shares the agent semaphore's FIFO queue (released in finally, halt rejects waiters); each Agent Council session now runs inside it, with halt/budget re-checked after the wait, so councils count toward maxAgents. +5 unit, +2 liaison checks (run.js 83, unit 124, pipeline 47, liaison 64 all pass); README/ARCHITECTURE updated, known gap removed.
- [x] 2026-12-08 Sentinel orders collection: orders now live in data/orders.json (last 60) instead of meta.orders; the store moves old meta.orders on start (orders.json first, then meta.json, matched by id, so a crash can't lose or duplicate one) and ORD ids are reconciled from it; Command view refreshes on it. +5 unit checks, +1 end-to-end (run.js 83, unit 119, pipeline 47, liaison 62 all pass); ARCHITECTURE updated, known gap removed.
- [x] 2026-12-07 Margin nested absolute values and unfinished unit conversions: bars get an open/close role before parsing (after a term, close is tried first, then open), so |2|x|| = |2·|x|| while |a|b|c| stays |a|·b·|c| and an unbalanced bar says it isn't closed; "1 m in" / "to" / "->" with nothing after is an error with a hint ("5 in" alone is still inches). test_mathx.js now 410 checks; new tests/units_test.js (22, in CI). APP_VER 2026.12.07.2.
- [x] 2026-12-06 Sentinel launchd: deploy/com.sentinel.hq.plist template + scripts/install-mac.sh (copies PATH, XML-escapes values, private logs, plutil lint, refuses while a terminal HQ holds the lock, reloads on re-run, prints the sign-in link; --port, --no-load, --print, --uninstall). +13 unit checks with stand-in launchctl/plutil; OPERATIONS rewritten around it. Not yet run on a real Mac.
- [x] 2026-12-03 Sentinel CLI: `cancel`, `retry`, `rollback` (files an approval, still approved in HQ), `settings` (show; `key=value` only tightens with the token alone, server-enforced, loosening points to HQ) and `audit [--limit N] [--verify]` (reads the log directly, works without HQ, exits 1 if broken). +24 tests across run.js and unit.js; docs updated.
- [x] 2026-12-02 Margin workspace degrees mode: derivatives of sin, cos, tan, sec, csc, cot get the π/180 chain factor (inverse trig gets 180/π), merged with any coefficient (d/dx 3cos(4x) → −π/15·sin(4x)); step checker follows it; radians unchanged. New source/test_mathx.js (375 checks, runs in CI). APP_VER 2026.12.02.2.
- [x] 2026-12-01 Sentinel docs: README, docs/ARCHITECTURE.md and docs/OPERATIONS.md rewritten against the current code (profiles, verification, merges, council approval, locked shared files, signed inbox, HQ sign-in session, sandbox, routes, config, test suites); banner removed; known gaps trimmed to what is still true; launchd section says the sign-in link lands in hq.out.log.
- [x] 2026-11-30 Sentinel security: macOS sandbox-exec profiles for test commands (no network, no secret reads, writes only in worktree/temp) and for engineer/tester and council sessions (no secrets, no localhost, Claude config read-only); unsandboxed elsewhere with warnings in `start` and `doctor` (doctor probes the sandbox on a Mac); approvals, settings and loosening a project need an in-memory HQ browser session from the start link's sign-in key. New tests in unit, run and liaison suites.
