# Sentinel Command: architecture

This describes the code as of 2026-12-01 (commit `9e12199` and the docs refresh after it).
Sentinel is a single Node process (ESM, Node 20+) with no npm dependencies. It has not been run
against the real Claude Code service or a real macOS sandbox yet: the test suites replace `claude`
with `test/mock-claude.js` (and `test/mock-council.js`) and `sandbox-exec` with
`test/fake-sandbox-exec.js`.

```
 you ──► bin/sentinel.js (CLI) ──┐
 you ──► browser: ui/ (HQ app) ──┼──► src/server.js  HTTP API on 127.0.0.1:7171, token + sign-in session, SSE
                                 │         │
                                 │         ▼
              src/scheduler.js ──┼──► src/command.js + src/intel.js   chain of command, missions,
              (30 s tick)        │         │                          reconnaissance, backlog
                                 │         ├──► src/engine.js ──► `claude -p ...` (one process per agent run)
                                 │         ├──► src/workspace.js ──► git worktrees, test command, merge
                                 │         └──► src/memory.js
                                 │                    │
                                 │         src/sandbox.js ──► sandbox-exec profiles (macOS) around
                                 │                            test commands, engineer/tester and council runs
              src/liaison.js ◄───┴──► ~/.agent-ecosystem/  (shared with the Agent Council, locked writes)
                                 │
              src/store.js ──► ~/.sentinel/data/*.json, logs/audit.jsonl + audit.head, token, workspaces/
```

`src/app.js` wires these together (`boot()`): it takes the single-instance lock, fills in default
config, founds the organization on first run, configures the sandbox, recovers state after a
restart, and starts HQ and the scheduler.

## The 12 modules from the specification

| # | Spec module | Where it lives |
|---|---|---|
| 1 | Organizational hierarchy manager | `src/org.js` (ranks, departments, roster, permission profiles); personnel routes in `src/server.js` |
| 2 | Agent orchestration engine | `src/engine.js` (`Engine.run`) |
| 3 | Mission management system | `src/command.js` (pipeline, approvals); `src/intel.js` (reconnaissance, backlog, research, reviews) |
| 4 | Task queue | No separate module. `Engine` keeps a counting semaphore and FIFO queue for agent slots (`maxAgents`); `Command.work()` picks ready missions by priority, age and dependencies (`maxMissions`). In memory only. |
| 5 | Persistent memory system | `src/memory.js` (remember, recall, shared intel); stored by `src/store.js` |
| 6 | Communication system | `Command.send()` → `messages` collection; live updates to HQ over server-sent events (`/api/events`) |
| 7 | Tool execution environment | `PROFILES`, `FORBIDDEN`, `denyRules` and `testCommandRule` in `src/org.js`, passed to Claude Code by `src/engine.js`; `src/sandbox.js` for the OS sandbox; `runCommand` in `src/workspace.js` for test commands |
| 8 | Development workspace manager | `src/workspace.js` (worktrees, diffs, commits, protected paths, merge dry runs, merge, revert, project facts) |
| 9 | Scheduling engine | `src/scheduler.js` |
| 10 | Resource management system | `src/engine.js` (daily budget, concurrency, timeouts, cost and token tracking); limits in `config` |
| 11 | Approval and permissions system | `requestApproval` / `decide` in `src/command.js`; profiles in `src/org.js`; token, sign-in session, Host and Origin checks in `src/server.js` |
| 12 | Monitoring and analytics | Audit log in `src/store.js`; `performanceReport` and `score` in `src/command.js`; `/api/state`, `/api/report`, `/api/audit`; the HQ app in `ui/` |

Outside the twelve: `src/liaison.js` (the Agent Council link), `bin/sentinel.js` (CLI),
`skills/council-envoy/SKILL.md` (the skill the council uses to write to Sentinel), `test/`.

**Model providers.** Each member has a model alias (`opus`, `sonnet` or `haiku`) passed to
Claude Code with `--model`. The binary is `SENTINEL_CLAUDE_BIN`, else `config.claudeBin`, else
`claude`. There is no provider other than Claude Code. Council sessions get no `--model`.

## Persistent state

`src/store.js` keeps every collection in memory and writes it as a JSON file. Writes are
debounced (flushed within about 120 ms of the first change) and atomic: write a temp file, then
rename. Files are mode 600 and folders 700. On SIGINT/SIGTERM it flushes before exiting. If a
private data file can't be parsed at start, it is copied to `<file>.corrupt-<ms>` and replaced
with an empty collection.

```
~/.sentinel/                          (SENTINEL_HOME)
  data/<collection>.json              personnel, departments, missions, messages, memory, proposals,
                                      reports, approvals, runs, config, meta
  logs/audit.jsonl                    append-only, hash-chained
  logs/audit.head                     {hash, n} of the last entry, to detect truncation
  logs/audit.jsonl.torn-<ms>          a partial last line set aside at start (only after a crash)
  workspaces/<project>/<M-id>/        git worktrees, one per code mission
  workspaces/<project>/council-<x>/   read-only worktrees the Agent Council ran in (council-owned)
  agent-settings.json                 Claude Code settings Sentinel passes to every agent
  agent-settings-sandboxed.json       the same with Claude Code's own sandbox off (for sandboxed runs)
  token                               HQ access token (mode 600)
  sentinel.lock                       {pid, at}: one HQ per home

~/.agent-ecosystem/                   (ECOSYSTEM_HOME, shared with the Agent Council)
  projects.json requests.json claims.json intel.json   (+ <file>.lock folders while being written)
  intel/*.md
  inbox/*.json + *.json.sig   inbox/processing/   inbox/processed/
  envoy.key                           HMAC key for inbox messages (mode 600)
```

**Shared files.** `projects`, `requests`, `claims` and `intel` are re-read (`reloadShared`) before
use, because the council may have changed them. Every write is a locked read-merge-write:
`mkdir <file>.lock` succeeds for exactly one writer (the envoy skill uses the same lock), a lock
older than 30 s is stale, and the file is re-read under the lock. In `claims` and `intel` Sentinel
writes only `org: "sentinel"` records and takes everything else from disk. In `projects` only the
records Sentinel added, changed or removed since its last read are applied. `requests.json` is
written only by the liaison, record by record (`Store.mutateShared`). A shared file that doesn't
parse is copied to `.corrupt-<ms>` and never overwritten; writes to it are retried with backoff.
Records keep their object identity across reloads, so code holding one across an `await` still
writes to the live copy.

IDs are `PREFIX-0001`, counted in `meta.seq` and moved past the highest id found on disk at start
(so ids are never reused): `M` missions, `PR` proposals, `A` approvals, `R` runs, `RPT` reports,
`MSG` messages, `MEM` memory, `ORD` orders, `X` council requests. Requests the council creates are
`C-<anything>`. Joint missions are `J-<request id>` when the council proposed them, or
`J-<mission id>` when a Sentinel mission asked the council.

## Data model

Fields as the code writes them.

### personnel

| Field | Notes |
|---|---|
| `id`, `callsign` | e.g. `COL-INT` / `HAWKEYE`. Recruits get `AG-<CALLSIGN>` unless an id is given. |
| `rank` | `SUPREME`, `CHIEF`, `COLONEL`, `MAJOR`, `CAPTAIN`, `LIEUTENANT`, `SPECIALIST`, `PRIVATE` |
| `dept`, `superior` | Department id; superior's personnel id (`null` for the Supreme Commander) |
| `specialization`, `skills[]`, `instructions` | Part of the agent's system prompt |
| `profile` | `command`, `intel`, `research`, `engineer` or `tester` (see [permission profiles](#permission-profiles)) |
| `model` | `opus`, `sonnet` or `haiku` |
| `status` | `active`, `deployed` (a run is in progress), `inactive` |
| `assignment` | Mission id while assigned |
| `recruitedAt`, `updatedAt` | ms timestamps |
| `perf` | `missions, verified, failed, rejectedWork, bugsFound, bugsFixed, proposals, proposalsAccepted, costUsd, runs, ms` |

The founding roster is 36 members: 1 Supreme Commander, 1 Chief of Staff, 7 Colonels, 1 Major,
6 Captains, 1 Lieutenant, 18 Specialists, 1 Junior Agent. Opus: SUPREME, CHIEF, COL-ENG,
AG-ARCHT. Haiku: COL-LOG, LT-SWE, AG-FEAT, AG-PERF, AG-UX, AG-PROD, AG-DOC. The rest use sonnet.
Recruits can be SPECIALIST, PRIVATE or LIEUTENANT and must be outranked by their superior.
Promotion stops at Captain, the top two can't be demoted, command officers (SUPREME, CHIEF,
Colonels) can't be deactivated, and nobody can be deactivated while assigned, commanding a
department or with active subordinates.

### departments

`id, name, colonel, commander, objective, history[{mission, outcome: 'verified'|'unverified'|'reviewed', at}]`.
The commander is the department's Captain, or its Colonel when there is none.

| id | Name | Colonel | Commander |
|---|---|---|---|
| intel | Intelligence and Reconnaissance | COL-INT | CPT-INT |
| rnd | Research and Development | COL-RES | CPT-RND |
| swe | Software Engineering | COL-ENG | CPT-SWE |
| ai | AI Systems | COL-ENG | COL-ENG |
| fe | Frontend Engineering | COL-ENG | CPT-FE |
| be | Backend Engineering | COL-ENG | CPT-BE |
| db | Database Engineering | COL-ENG | COL-ENG |
| sec | Cybersecurity | COL-SEC | COL-SEC |
| qa | Quality Assurance | COL-QA | CPT-QA |
| acad | Academic Research | COL-RES | COL-RES |
| prod | Product Development | COL-OPS | COL-OPS |
| log | Infrastructure and Logistics | COL-LOG | COL-LOG |
| strat | Strategic Planning | CHIEF | CHIEF |

A mission's supervisor is its department's Colonel (for `strat`, COL-ENG).

### missions

| Field | Notes |
|---|---|
| `id, objective, description, project, kind` | `kind` is `code` or `research` |
| `dept, supervisor, captain, agents[]` | Supervising Colonel, commanding officer, assigned agents |
| `priority` | `P1`–`P4` |
| `risk` | `low`, `medium`, `high`. Only ever raised. |
| `deps[]` | Mission ids that must be `complete` first |
| `tools[]` | Always empty in the current code |
| `acceptance[]` | Up to 8 criteria |
| `stage, progress` | One of the 9 stages; progress 0–100 from the stage index |
| `status` | `active`, `complete`, `failed`, `rejected`, `cancelled` |
| `waiting` | `null`, `approval`, `budget`, `conflict`, `council` |
| `attempts, faults` | Rework count (fail at 3), consecutive stage errors (fail at 3) |
| `origin` | `order`, `recon`, `event`, `council`, `escalation` |
| `fingerprint` | For duplicate detection |
| `joint` | `{id: 'J-…', request, councilSupervisor, sentinelSupervisor}` for joint missions |
| `proposal` | Source proposal id |
| `tasks[]` | `{agent, instructions, files[]}` |
| `worktree, branch, base, baseSha` | Set at delegation for code missions. `baseSha` is the fork point. |
| `highRiskApproved, councilApproved` | Set when you approve those approvals |
| `results` | `investigation, evaluation, riskReasons[], testPlan, baseline, work[], protectedUndone[], diff{stat, files, tests, risky}, tests{ran, ok, code, ms, sandboxed, tail, baselineOk, targetsTests}, review, feedback, report, councilRequest, councilAnswer, skippedDeps[]` |
| `history[]` | `{at, stage, actor, note}` |
| `verified, completedAt, failedAt, merge{before, after, at, reverted}` | Set on completion, failure and merge |
| `createdAt, updatedAt` | ms timestamps |

### Other collections

| Collection | Fields |
|---|---|
| `messages` | `id, org: 'sentinel', from, to, kind, subject, body, mission, at, read`. Kinds: `order, report, briefing, intel, escalation, review, liaison, recommendation`. `to: 'USER'` is you. |
| `memory` | `id, owner, dept, kind, text, tags[], project, mission, scope, at`. Kinds used: `decision, finding, lesson, assignment`. Scope: `private` (default), `dept`, `org`, `shared` (also published to `intel/`). Capped at 6000 entries. |
| `proposals` | `id, project, from, trigger, category, problem, evidence, solution, benefit, difficulty (1–5), risk, dependencies, resources, fingerprint, status, score, at, evaluation{by, verdict, value, note}, mission, acceptedBy, decidedBy`. Status: `proposed, mission, rejected, done, duplicate, failed`. |
| `reports` | `id, kind (recon, research, briefing, strategy), project, mission, title, body, by[], at`, and `restructure[]` on strategy reports |
| `approvals` | `id, action (merge, highrisk, council, rollback), mission, detail, status (pending, approved, denied), requestedBy, at, decidedAt, note` |
| `runs` | `id, agent, mission, purpose, cwd, startedAt, status (running, done, failed), attempt, sandboxed, ms, costUsd, costEstimated, tokens, turns, denials, error, exit, timedOut` |
| `config` | See [configuration](#configuration) |
| `orders` | Last 60 orders from the Command Terminal: `id, text, at, status (interpreting, done, failed, interrupted), messageId, result, error, doneAt`. An order still `interpreting` when HQ starts is marked `interrupted`. Older versions kept these in `meta.orders`; the store moves them here on start (orders.json first, then meta.json, matched by id, so a crash in between can't lose or duplicate one). |
| `meta` | `seq{prefix: n}, halted, spend{'YYYY-MM-DD' (UTC): usd}, jobs{name: ms}, auto{date: n}, seenSessions{'project:slug': ms}, inboxSeen{key: ms}` (last 3000) |

Shared collections:

| File | Fields |
|---|---|
| `projects.json` | `id, name, path, objective, testCommand, baseBranch, watch, autonomy, testLoopback, organizations[], registeredBy, registeredAt, status (active, archived), architecture, weaknesses[], completed[]`, plus `lastTests{ok, code, tail, at, head}` and `lastRecon` once used. `architecture`, `weaknesses` and `completed` are created empty and not filled in. Optional `testTimeoutMin` (default 15) is read but has no API or UI. |
| `requests.json` | See [the protocol](#inter-organizational-protocol) |
| `claims.json` | `{org, mission, project, objective, joint, files[], at}` |
| `intel.json` | Index of shared intelligence: `{id, org, title, file, project, at}`, plus `about` (`council-request`, `council-session`) and `readOnly` on some |

## Chain of command

```
 order (you) ─► SUPREME interprets ─► CHIEF plans 1–3 missions ─► Colonel evaluates
                                                                        │
    reconnaissance ─► proposals ─► COL-ENG scores ─► accepted ──────────┘
    (COL-INT)                       (you or autonomy)
                                                                        ▼
  merge approval ◄─ COL-QA review ◄─ tests ◄─ agents execute ◄─ Captain plans tasks
     (you)            (criteria)    (Sentinel)  (worktree)
```

| Step | Who | Model call returns | Decisions possible |
|---|---|---|---|
| Order | SUPREME | `intent, reply, directives[], councilTopic` | `directive`, `recon`, `research`, `council`, `report`, `question`, `clarify`. Up to 4 directives are planned. |
| Plan directive | CHIEF (cwd = project) | `missions[{objective, description, department, kind, acceptance[], priority, risk}], notes` | 1–3 missions. Duplicates are dropped by code. |
| Investigation | First intel/research Specialist in the mission's department, else AG-ARCH | `findings, files[], verification, risks, estimate, feasible` | None: it only reports |
| Evaluation | Supervising Colonel | `decision, reasoning, acceptance[], risk, researchQuestion, councilTopic` | `approve`, `revise` (once), `reject`, `research` (adds a research mission as a dependency), `council` (waits). Risk can only go up. `risk: high`, or investigation files on a sensitive path, creates a `highrisk` approval. |
| Planning | Department commander | `tasks[{agent, instructions, files[]}], testPlan` | Picks 1–3 agents from active Specialists and Privates with a write profile (code) or the research profile (research). Unknown ids are replaced by a free agent. No suitable agent fails the mission. |
| Execution | Assigned agents (cwd = worktree) | `summary, filesChanged[], testsRun, blockers` (code) or `report, recommendation, sources[]` (research) | Sentinel commits after each code task, then undoes changes under `.claude/` and `.git/`. A diff on a sensitive path creates a `highrisk` approval. |
| Testing | Sentinel (no model) | Exit code of the test command | Fail → back to execution, unless the baseline also failed and the mission isn't about the tests (`targetsTests`) |
| Review | COL-QA for code, the supervisor for research | `verdict, criteria[{criterion, met, evidence}], issues[]` | Approve only if every criterion is `met: true`. Otherwise back to execution with the issues. |
| Complete | Sentinel | | Merge approval (code) or a report published to `intel/` (research) |

**Sensitive paths** (`riskyPaths` in `src/command.js`): auth, login, session, password, permission,
ACL and RBAC paths; `.env`, secrets, credentials and key files; migrations and schema files; CI
configuration; dependency manifests and lock files; `.claude/`.

**`targetsTests`** is true for event-driven missions (tests started failing), objectives about
failing or broken tests, and acceptance criteria saying the tests (or the registered test command)
pass, unless they say "existing", "still", "other" or "remaining".

Other model calls:

| Job | Who | Returns |
|---|---|---|
| Reconnaissance | COL-INT (cwd = project) | `proposals[{category, problem, evidence, solution, benefit, difficulty, risk, dependencies, resources}], summary`. Up to 5; ones without evidence are skipped. |
| Proposal evaluation | COL-ENG | `evaluations[{id, verdict: accept, reject or needs-research, value 1–5, note}]`. Only the proposals it was shown can be judged. |
| Periodic research | COL-RES | `finding, recommendation, proposal` |
| Strategic review | SUPREME | `assessment, priorities[], restructure[{action, target, reason}]`. Restructuring is only recommended; you apply it in HQ. |
| Council request evaluation | SUPREME | `decision: accept, decline or clarify, reason, question, responsibilities, acceptance[], objective, priority, risk` |

The daily briefing (`intel.js`, credited to CHIEF) uses no model. It summarizes counts from the
store.

**Scoring proposals.** `score = value × 2 / difficulty × (1 for low risk, 0.8 medium, 0.5 high)`.
Accepted proposals become missions with priority P1 (score ≥ 4), P2 (≥ 2) or P3. A proposal that
duplicates existing work is closed as `duplicate`.

**Duplicate detection.** A fingerprint is the sorted set of meaningful words (up to 64; numbers,
commit hashes and the project id are dropped). Similarity is Jaccard (overlap divided by the
union). Texts with fewer than 3 meaningful words only match when identical.

- New mission vs. the same project's active, blocked or recently completed (14 days) missions:
  ≥ 0.8 is a duplicate. Completed missions don't block event-driven (test-failure) missions.
- New proposal vs. every proposal for that project: ≥ 0.75.
- New council request vs. open requests in the same direction on the same project: ≥ 0.8.

**Memory.** `recall()` returns up to 6 entries for an agent's system prompt. It searches the
agent's own memory, `org` and `shared` entries, and `dept` entries from its department. Entries
are scored by keyword overlap weighted by rarity, with boosts for own entries (×1.4), lessons
(×1.3) and up to +25% for the last 30 days. A memory must share a meaningful word with the query.
Lessons are written when a mission completes or fails.

## The engine

Each agent run is one child process in its own process group:

```
claude -p <prompt> --output-format json --model <opus|sonnet|haiku>
       --append-system-prompt <identity, role, instructions, permissions, honesty rules, recalled memory>
       --permission-mode dontAsk --max-turns <60 for write profiles, 25 otherwise>
       --no-session-persistence
       --settings ~/.sentinel/agent-settings.json   (agent-settings-sandboxed.json when sandboxed)
       --setting-sources user --strict-mcp-config
       --allowedTools <profile tools...> [Bash(<registered test command>)]
       --disallowedTools <FORBIDDEN...> <interpreters...>
```

- **Settings file.** `{permissions: {deny: FORBIDDEN, defaultMode: 'dontAsk'}, disableAllHooks: true, enableAllProjectMcpServers: false}`,
  written at start. The sandboxed copy adds `sandbox: {enabled: false}` (Claude Code's own sandbox
  can't run inside Sentinel's). `--setting-sources` is `config.agentSettingSources` (default
  `user`), so a project's `.claude/settings.json` is never loaded.
- **Environment.** Only `PATH, HOME, USER, LOGNAME, SHELL, LANG, LC_ALL, LC_CTYPE, TERM, TMPDIR, TZ, XDG_CONFIG_HOME, NODE_EXTRA_CA_CERTS, SSL_CERT_FILE`,
  the proxy variables, `ANTHROPIC_*`, `CLAUDE_CODE_*` and `CLAUDE_CONFIG_DIR`, plus names in
  `config.agentEnv` or `SENTINEL_AGENT_ENV`. Every run also gets `SENTINEL_RUN=<run id>`, and
  sandboxed runs `DISABLE_AUTOUPDATER=1`.
- **Working directory.** The project (officers, investigators), the worktree (engineers and the
  code reviewer) or `~/.sentinel`.
- **Sandbox.** Write profiles with a working directory run under `sandbox-exec` with the agent
  profile when the sandbox is on (see [the sandbox](#the-sandbox)).
- `Engine.run` also accepts `addDirs` (`--add-dir`), which nothing uses.

When the caller expects JSON, the prompt ends with the required shape. The engine uses
`structured_output` if Claude Code returns it, otherwise the last parseable JSON code block or
object in `result`.

### Permission profiles

`--permission-mode dontAsk` refuses any tool not allowed. No profile gets a general interpreter:
`node`, `npx`, `python3`, `npm run` or `pytest` would run arbitrary code. Write profiles get exactly
one shell command, the project's registered test command, added per run.

| Profile | Allowed tools | Used by |
|---|---|---|
| `command` | `Read, Glob, Grep` | SUPREME, CHIEF, COL-ENG, COL-OPS, COL-QA, COL-LOG, LIAISON, CPT-SWE, CPT-FE, CPT-BE, CPT-QA, LT-SWE |
| `intel` | `Read, Glob, Grep, Bash(git status), Bash(wc:*)` | COL-INT, COL-SEC, CPT-INT, AG-HUNT, AG-ARCH, AG-SEC |
| `research` | `Read, Glob, Grep, WebSearch, WebFetch` | COL-RES, CPT-RND, AG-FEAT, AG-TECH, AG-ACAD, AG-AIR, AG-UX, AG-PROD |
| `engineer` | `Read, Glob, Grep, Edit, Write, MultiEdit, TodoWrite, Bash(git status), Bash(ls:*)` + the test command | AG-FS, AG-FE, AG-BE, AG-DB, AG-AIE, AG-ARCHT, AG-DOC |
| `tester` | `Read, Glob, Grep, Edit, Write, Bash(git status)` + the test command | AG-UNIT, AG-REG, AG-PERF |

**The test command rule** (`testCommandRule`): `Bash(<command>)`, verbatim, only if the command is
at most 200 characters and has none of `` ; & | ` $ < > ( ) { } \ `` or a newline. Otherwise
agents get no shell command for tests.

**Deny rules** (`denyRules`, always `--disallowedTools`, and the deny list in the settings file):

- `FORBIDDEN`: `Read/Edit/Write` of `~/.sentinel/**`, `~/.agent-ecosystem/envoy.key`, `~/.ssh/**`,
  `~/.aws/**`, `~/.gnupg/**`, `~/.config/gh/**`, `~/.netrc`, `~/.npmrc`, `**/.env`, `**/.env.*`,
  `~/Library/Keychains/**`; `Bash(git push:*)`, `git merge`, `git reset`, `git checkout`,
  `git branch -D`, `git worktree`, `git diff/log/show --output`, `rm -rf`, `sudo`, `curl`, `wget`,
  `npm publish`, `ssh`, `scp`; `Edit/Write/MultiEdit(.claude/**)`, `Edit/Write(.git/**)`.
- Interpreters: `Bash(<x>:*)` for `node, npx, python3, python, pytest, sh, bash, zsh, eval, deno, bun, ruby, perl`,
  except the first word of the registered test command (a deny would override its exact allow).

These are Claude Code rules, not an OS boundary. The OS boundary is the sandbox, on macOS only.

### Concurrency, retries, timeouts, budget

- **Concurrency.** A counting semaphore allows at most `maxAgents` (default 2) runs at once; others
  wait in a FIFO queue. A slot is released in `finally`, and backoff waits happen without a slot.
  At most `maxMissions` (default 2) missions are stepped at once; ready missions are sorted by
  priority, then age. Missions whose `deps` aren't complete are skipped. Agent Council sessions
  take a slot too (`Engine.withSlot`), held for as long as the session process runs: a council
  request waits in the same FIFO queue while every slot is busy, and a halt rejects it there.
- **Timeouts.** Write profiles: `agentTimeoutMin` (default 25 min). Others: `officerTimeoutMin`
  (default 6 min). On timeout: SIGTERM to the process group, then SIGKILL 4 s later. Test
  commands: the project's `testTimeoutMin` (default 15 min), SIGTERM then SIGKILL 3 s later.
- **Retries.** Up to 3 attempts per run. Retried: timeouts and errors matching overload, rate
  limit, temporary, network, `ECONN*`, `ETIMEDOUT`, `EAI_AGAIN`, socket hang up, `api_error` or 5xx,
  with a wait of 15 s × attempt. A missing JSON reply is retried once, at once. Runs stopped by a
  cancel are never retried. Other errors fail at once.
- **Budget.** Before each attempt, if `dailyBudgetUsd > 0` and today's spend is at or over it, the
  run is refused with code `budget`, and the mission waits with `waiting: 'budget'`. Spend is
  Claude Code's `total_cost_usd`, summed into `meta.spend` by UTC date. A run killed before it
  reports a cost is charged an estimate (per minute: opus $0.60, sonnet $0.20, haiku $0.05) and
  marked `costEstimated`. Council sessions add their reported cost when they finish.
- **Tracking.** Each run records duration, cost, tokens (input + output + cache read + cache
  creation), turns, permission denials, exit code, timeout and whether it was sandboxed.
- **Halt.** `halt()` kills active runs and council sessions (process groups), kills running test
  commands, rejects queued runs and sets `meta.halted`. New runs throw `halted` until `resume()`.
- **Cancel.** `killMission()` kills that mission's running agents.

## The sandbox

`src/sandbox.js`. On macOS, code Sentinel didn't write runs under `/usr/bin/sandbox-exec` with a
Seatbelt profile generated per run (`-p <profile>`). Elsewhere, or with `config.sandbox = 'off'`
or `SENTINEL_SANDBOX=off`, it runs unwrapped and `sandboxStatus()` says why. `boot()` configures it
with Sentinel's home, the shared folder, the HQ port and the live `sandbox` setting (a change
applies to the next run).

| | Test profile (`testProfile`) | Agent profile (`agentProfile`) |
|---|---|---|
| Used for | Every test command Sentinel runs (`wrapTest`): baseline, testing, reconnaissance, commit watching | Engineer and tester runs, Agent Council runs (`wrap`) |
| Unreadable | `~/.sentinel` (and the configured home), the envoy key, `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.config/gh`, `~/.netrc` | The same, except the settings file the session needs |
| Writable | The folder it runs in, temp folders, a few devices | The same, plus Claude Code's state (`~/.claude`, `~/.claude.json*`, `~/.cache/claude`, `~/.local/state/claude`, `~/Library/Caches`, `~/Library/Logs/Claude`) |
| Read-only inside writable areas | | Claude Code's `settings.json`, `settings.local.json`, `CLAUDE.md`, `skills/`, `plugins/`, `commands/`, `agents/`, `hooks/` |
| Network | None at all, localhost included. With the project's `testLoopback`: localhost bind and connect, except HQ's port. | Internet allowed; localhost denied, except loopback proxies named in `HTTPS_PROXY` and similar (never HQ's port) |
| Always denied | LaunchServices and Apple Events lookups, the launchd ssh-agent socket, `docker.sock` | The same |

Seatbelt uses the last matching rule, so each profile starts from `allow default` and narrows.
Paths are canonicalized (`/tmp` → `/private/tmp`). A run whose folder contains Sentinel's home is
refused. Inside the test sandbox, npm and XDG caches point to the temp folder.

`selfTest()` (used by `sentinel doctor` on a Mac) builds a fake Sentinel home in a temp folder and
runs probes in the real sandbox: it starts, `cat` of the token is denied, writing in the worktree
works, writing in your home folder is denied, connecting to a localhost server is denied, and
`claude --version` runs in the agent profile.

## Development workspaces

- A code mission gets `git worktree add -b sentinel/<m-id> ~/.sentinel/workspaces/<project>/<M-id> <base sha>`.
  The base is the project's `baseBranch`, else the branch your checkout is on, else the remote's
  default, else `main`/`master`/`trunk`/`develop`. If the branch name exists already, `-2`, `-3`
  and so on is added. A leftover folder that isn't a worktree is renamed `<folder>.stale-<ms>`,
  never deleted. After a restart an existing worktree is reused.
- The test command runs as `/bin/sh -c <command>` (inside `sandbox-exec` on macOS) in the worktree,
  in its own process group, with HQ's environment plus `CI=1` and `FORCE_COLOR=0`, once as the
  baseline and again after the change. The last 4000 characters of output are kept.
- After each task Sentinel runs `git add -A` (never `node_modules/`, `__pycache__/` or `.DS_Store`)
  and commits as `Sentinel Command <sentinel@localhost>`. After all tasks, changes under `.claude/`
  and `.git/` are restored to the base and that is committed too.
- On merge approval, Sentinel checks your checkout is on the base branch and clean, dry-runs the
  merge with `git merge-tree --write-tree`, runs `git merge --no-ff` (aborting on any error), then
  removes the worktree (the branch stays). Worktrees and branches of failed, cancelled and rejected
  missions are left in place.
- Rollback checks the checkout is clean, dry-runs the revert, and runs
  `git revert --no-edit -m 1 <merge sha>` (aborting on any error).
- `council-*` folders under `workspaces/` belong to the council; mission code never creates, sets
  aside or removes them.
- Reconnaissance facts (`projectFacts`) come from git and the filesystem: branch, HEAD, dirty
  flag, last 15 commits, file count, the 8 largest source files, TODO/FIXME/HACK/XXX markers,
  `package.json` scripts and dependencies, and which of README.md / CLAUDE.md exist.
  Reconnaissance and commit watching run the test command **in your checkout**.

## Inter-organizational protocol

`src/liaison.js` and `skills/council-envoy/SKILL.md`. Each organization writes only its own
entries; `requests.json` and `claims.json` are changed only under the shared `mkdir` lock.
Sentinel never edits council session files. The envoy skill tells the council never to edit
`~/.sentinel/`, `envoy.key`, `sentinel-*.md`, `intel.json`, existing request records or Sentinel's
claims. Everything the council writes is untrusted data: it is fenced as quoted text
(`quoteCouncil`) when shown to an agent and never stored in Sentinel's memory.

### Sentinel → Council

`requestCouncil({topic, project, mode, mission, reason, type})` appends to `requests.json` (an open
request on a similar topic is returned instead):

```json
{
  "status": "sent",
  "history": [],
  "from": "sentinel",
  "to": "council",
  "type": "deliberation",
  "mode": "quick",
  "topic": "How should the tutor's hint generation be structured?",
  "project": "margin",
  "mission": "M-0004",
  "reason": "Design is contested between two approaches",
  "requestedBy": "LIAISON",
  "joint": { "id": "J-M-0004", "sentinelSupervisor": "COL-ENG", "councilSupervisor": "Steward" },
  "responsibilities": { "council": "Deliberate independently and recommend", "sentinel": "Implement, test and verify" },
  "id": "X-0001",
  "at": 1764400000000
}
```

Sessions run one at a time per project. Before starting, Sentinel checks the halt flag and the
budget. It creates a detached worktree of the project's base commit at
`~/.sentinel/workspaces/<project>/council-<request id>/`, makes every tracked file read-only, and
runs there:

```
claude -p "/agentic-council:council --quick <topic>\n\nContext: request X-0001 from Sentinel Command ... headless ... stop once the design/plan/audit is written ..."
       --output-format json --permission-mode dontAsk --max-turns 120 --no-session-persistence
       [--settings '{"sandbox":{"enabled":false}}' when sandboxed]
       --allowedTools Agent Task Workflow TeamCreate TeamDelete SendMessage TaskCreate TaskUpdate TaskList TaskGet
                      TodoWrite Skill Read Glob Grep WebSearch WebFetch
                      "Write/Edit(.claude/council/**)" "Write/Edit(.claude/prd/**)" "Write/Edit(~/.claude/council/**)"
                      "Bash(printenv CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS)" "Bash(printenv CLAUDE_CODE_DISABLE_WORKFLOWS)"
                      "Bash(date:*)" "Bash(ls:*)" "Bash(git branch --show-current)" "Bash(git log --oneline:*)" "Bash(git status:*)"
       --disallowedTools git push/commit/add/-C/checkout/reset/merge, gh, rm, python3, mkdir, cp, curl
```

`mode` maps to a flag: `brainstorm`, `quick`, `audit`, `deep`, `meet` → `--<mode>` (HQ offers the
first four; never `--auto`). The session runs under the agent sandbox profile on macOS, with the
agent environment plus `SENTINEL_REQUEST_ID`, registered with the engine so a halt kills it. It
times out after `councilTimeoutMin` (60) minutes. No `--model` is passed.

Status goes `sent` → `running` (with `startedAt, workspace, sandboxed`) → `answered` (or `failed`
with `error`). The session is the newest folder in `<worktree>/.claude/council/sessions/` that
wasn't there before the run (else one named in the reply). On success Sentinel adds:

```json
"response": {
  "summary": "the council's reply plus its main session files, first 6000 characters",
  "session": "/Users/you/.sentinel/workspaces/margin/council-x-0001/.claude/council/sessions/<slug>",
  "slug": "<slug>",
  "files": ["design-sketch.md", "plan.md"],
  "workspace": "/Users/you/.sentinel/workspaces/margin/council-x-0001",
  "costUsd": 0.42,
  "at": 1764400900000,
  "via": "session"
}
```

The answer is written to `intel/sentinel-X-0001.md` (quoted), sent to the Supreme Commander, and a
waiting mission gets it as `results.councilAnswer` and continues. On failure the mission continues
without it. The scheduler also releases a mission whose request is answered, failed, declined,
reviewed or gone, or older than `councilWaitMin` (90) minutes.

### Council → Sentinel (signed inbox)

The envoy skill writes `~/.agent-ecosystem/inbox/<unix-ms>-council.json` and, next to it,
`<unix-ms>-council.json.sig`: the hex HMAC-SHA256 of the file's exact bytes keyed with the text of
`envoy.key` (what `openssl dgst -sha256 -hmac "$(cat envoy.key)"` prints).

```json
{
  "id": "C-20261129-1432-a7f3",
  "type": "finding",
  "title": "Hints repeat the full solution in Margin's tutor",
  "body": "Evidence: src/tutor/hints.js:88 returns step.solution. Done means hints never include the final answer.",
  "project": "margin",
  "priority": "P2",
  "author": "Steward",
  "session": ".claude/council/sessions/tutor-review-20261129-1432",
  "responsibilities": { "council": "Review the fix", "sentinel": "Implement and test" }
}
```

`pollInbox()` runs every 25 s, not while halted. A `.json` without a `.sig` is left for 2 minutes,
then moved to `processed/` with `.unsigned`. Signed files are claimed by an atomic rename into
`inbox/processing/`, then: a wrong signature → `.badsig`; not a JSON object → `.invalid`; already
seen (by `id`, else a hash of the content) → `.duplicate`; otherwise handled once and moved to
`processed/`. Set-aside files are audited (`inbox.unsigned`, `inbox.badsig`, `inbox.invalid`,
`inbox.duplicate`).

Handling by `type`:

- `response` with `ref` to a Sentinel request: sets it `answered` with `response.via: "envoy"`
  (or adds to `responses[]` if already answered). `disagree: true` also escalates it.
- `review` with `ref` and `verdict` (`approve`, `changes` or `comment`): stores
  `review{verdict, body, by, session, at}`, sets status `reviewed`, and tells the Supreme
  Commander. `changes` is escalated.
- `clarification` (or `response`) with `ref` to a council request: added to `clarifications[]`,
  status back to `received`, evaluated again.
- `disagreement` with `ref`: escalated to the Supreme Commander (`escalated{by, at}`).
- Any other type with `ref`: added to `responses[]`. A `ref` that doesn't exist is reported and
  otherwise ignored.
- `finding`, `request` or `joint` without `ref`: a new request
  `{id (the message's C- id, else X-…), from: "council", to: "sentinel", type, topic, body, project, priority, councilSession, councilRep, proposedSplit, status: "received", signed: true, inboxKeys[]}`.
  A similar open request from the council on the same project absorbs it instead. If the council
  had logged a record with the same `id` first (`status: "logged"`), that record is adopted.

The Supreme Commander then decides. The request gets `decision{decision, reason, by, at}` and a
status: `accepted`, `declined` or `clarification-needed` (with `question`). On `accept`, Sentinel
creates a code mission in `swe` with `origin: "council"`, `joint: {id: "J-<request id>", request, councilSupervisor, sentinelSupervisor}`,
the council's text as `results.councilAnswer`, `waiting: "approval"` and a `council` approval. The
request gets `mission`, `joint{id, councilSupervisor, sentinelSupervisor, responsibilities, acceptance, approval: "pending"}`,
`responsibilities` and `acceptance`. If the mission would duplicate one in progress, the request
becomes `declined`. Each decision is appended to `intel/sentinel-<request id>.md`.

### Claims

Sentinel adds a claim when it creates a mission (and again whenever it steps one, so a retried
mission gets it back), fills in `files` after execution, and removes it when the mission
completes, fails, is rejected or cancelled:

```json
[
  { "org": "sentinel", "mission": "M-0004", "project": "margin", "objective": "Stop hints from revealing the answer", "joint": null, "files": ["src/tutor/hints.js"], "at": 1764400000000 },
  { "org": "council", "mission": "tutor-review", "project": "margin", "objective": "Rewrite hint prompts", "files": ["src/tutor/prompts.md"], "at": 1764400000000 }
]
```

At delegation, a mission waits (`waiting: "conflict"`) if any non-Sentinel claim on the same
project has no files, or shares a file with the investigation's or the diff's files. The scheduler
clears the wait once the claim is gone.

### Shared intelligence

`intel/sentinel-<id>.md` from `publishIntel` (research reports, `shared`-scope memory):

```
---
from: sentinel
author: AG-TECH
project: margin
mission: M-0007
at: 2026-11-29T18:00:00.000Z
---
# <title>

<body>
```

`intel/sentinel-<request id>.md` collects everything about one request (answers, reviews,
decisions), one dated section per event. Joint missions also write `intel/sentinel-<M-id>.md`
with `from`, `joint`, `request`, `project` and `supervisors` front matter, status, branch, files
and the acceptance-review results. When a council-originated joint code mission completes and
`config.jointReview` is on, Sentinel sends a `review`-type request in `config.jointReviewMode`
(default `quick`).

`scanSessions()` (every 10 min, not while halted) records each new folder in a registered
project's `.claude/council/sessions/` as an `intel.json` entry (`about: "council-session"`,
`readOnly: true`) and a memory entry. Sessions still in their interview, assembly or deliberation
phase (updated in the last 6 hours) are left for a later scan.

## Scheduling

`src/scheduler.js` ticks every 30 s (first tick 3 s after start). Each job records its last run
time in `meta.jobs`. A job is skipped if it is already running or ran too recently. A failed job
is retried after 30 minutes. Long jobs run in the background, so a tick never waits on them. Hours
and weekdays use your Mac's local time.

| Job | Runs | Uses a model |
|---|---|---|
| unwait | Every tick, even while halted | No |
| *everything below is skipped while halted* | | |
| `inbox` | Every 25 s | Only when a message needs a decision |
| `councilScan` | Every 10 min | No |
| *the jobs below are also skipped when `autonomous` is false* | | |
| mission worker kick | Every tick | Yes, for ready missions |
| `briefing` | Once per 20 h, after `briefingHour` (8) | No |
| `recon:<project>` | Once per 20 h per project with `autonomy` on, after `reconHour` (9) | Yes (COL-INT, COL-ENG) |
| `testWatch` | Every `testWatchMin` (30) min | Only if a fix mission is created |
| `research:<project>` | On `researchWeekday` (1 = Monday) after 10:00, every 6+ days, projects with `autonomy` on | Yes (COL-RES, COL-ENG) |
| `strategy` | On `reviewWeekday` (0 = Sunday) after `reviewHour` (18), every 6+ days | Yes (SUPREME) |
| `autoExecute` | Hourly, and after every proposal evaluation | No (it creates missions) |

Unwait releases `conflict` (claim gone), `budget` (spend under the budget, or no budget) and
`council` (see above). Missions interrupted by a restart are kicked at start even when
`autonomous` is off.

Commit watching runs the test command when HEAD has changed since the last test, for projects
with `watch` on. If the tests fail and they passed last time (or had never run), it creates a P1
`qa` mission (`origin: "event"`) to fix them.

Nothing runs while the Mac is asleep. Jobs catch up on the next tick after it wakes.

## Configuration

`~/.sentinel/data/config.json`. `POST /api/config` (HQ → Settings, `sentinel settings`) accepts
only the keys marked "API", only within range; every value is validated before anything changes.
With the token alone (no browser session) it accepts a change only if every key in it tightens
(`loosening()` in `src/server.js`): a lower `dailyBudgetUsd` above 0, lower `maxAgents`,
`maxMissions`, `maxAutoMissionsPerDay` or `agentTimeoutMin`, lower `autonomy`,
`autonomous: false`, `jointReview: true`, `sandbox: "auto"`. Schedule hours always need the
session. Changes are audited; token-only ones with `via: "token, tightening only"`.

| Key | Default | API range | Used by |
|---|---|---|---|
| `autonomy` | `assisted` | `manual`, `assisted`, `full` | autoExecute |
| `autonomous` | `true` | boolean | scheduler |
| `dailyBudgetUsd` | `10` | 0–500 | engine, liaison |
| `maxAgents` | `2` | 1–8 | engine |
| `maxMissions` | `2` | 1–6 | mission worker |
| `maxAutoMissionsPerDay` | `2` | 0–20 | autoExecute (UTC day) |
| `reconHour` | `9` | 0–23 | scheduler |
| `briefingHour` | `8` | 0–23 | scheduler |
| `jointReview` | `true` | boolean | liaison |
| `agentTimeoutMin` | `25` | 2–120 | engine |
| `sandbox` | `auto` | `auto`, `off` (no HQ control) | sandbox |
| `officerTimeoutMin` | `6` | not in API | engine |
| `researchWeekday` | `1` | not in API | scheduler |
| `reviewWeekday` | `0` | not in API | scheduler |
| `reviewHour` | `18` | not in API | scheduler |
| `testWatchMin` | `30` | not in API | scheduler |
| `councilWaitMin` | `90` | not in API | scheduler |
| `councilTimeoutMin` | `60` | not in API | liaison |
| `jointReviewMode` | `quick` | not in API | liaison |
| `claudeBin` | `claude` | not in API | engine, liaison, doctor |
| `agentEnv` | `[]` | not in API | engine, liaison |
| `agentSettingSources` | `user` | not in API | engine |

Keys "not in API" (and `sandbox`) can be added to `config.json` by hand while HQ is stopped. At
start, `autonomy`, `autonomous`, `dailyBudgetUsd`, `maxAgents`, `maxMissions`,
`maxAutoMissionsPerDay` and `jointReview` are written if missing; the rest use their defaults in
code.

## HQ server and HTTP API

`src/server.js`, on `127.0.0.1` only.

**Authentication.**

- **Token.** 18 random bytes in `~/.sentinel/token` (mode 600). Opening `/?token=<token>` sets the
  `st` cookie (HttpOnly, SameSite=Strict, one year) and redirects to `/`. Every `/api/` call needs
  it, as the cookie or the `x-sentinel-token` header.
- **Sign-in key and browser sessions.** A new random key every start, only in memory, printed in
  the start link as `&key=`. Opening `/?token=…&key=…` also sets the `ss` cookie (HttpOnly,
  SameSite=Strict, no expiry: ends with the browser or HQ). At most 16 sessions; audited as
  `hq.signin`. A key from an earlier start is refused. These need a session: approving
  (`POST /api/approvals/:id` with `approve: true`), `POST /api/config` unless every change tightens, registering a project with
  `testLoopback: true`, and changing a project's `autonomy` from false to true or `testLoopback`
  from false to true. Denying, orders, halts and everything else work with the token alone.

**Request checks.** The `Host` header must be `127.0.0.1`, `localhost` or `[::1]` on HQ's own
port (against DNS rebinding). Every POST needs the `x-sentinel-token` header (a cookie alone is
not enough; the HQ app reads the token from `/api/session`), `content-type: application/json`, a
JSON object body of at most 256 KB, and, when an `Origin` is sent, exactly
`http://127.0.0.1:<port>` or `http://localhost:<port>`. Path parameters are limited to 64
characters. Static files come only from `ui/` with a fixed MIME list. Every response carries
`nosniff`, `no-referrer`, `DENY` framing and same-origin policies; pages get a strict
Content-Security-Policy. At most 32 event streams. Unexpected errors return 500 and are audited
as `hq.error`.

| Method and path | Purpose |
|---|---|
| `GET /api/session` | `{token, port, signedIn, sandbox}` for the HQ app |
| `GET /api/events` | Server-sent events: `hello`, `change` (collections changed, coalesced over 150 ms), `order` |
| `GET /api/state` | Everything the HQ dashboard needs |
| `GET /api/personnel`, `GET /api/personnel/:id` | Roster; full profile with memory, missions, messages, runs |
| `GET /api/personnel/:id/memory` | Search a member's memory: `?q=`, `?kind=`, `?limit=` |
| `POST /api/personnel` | Recruit (`callsign, specialization, instructions, dept, superior, profile`, optional `id, rank, model, skills`) |
| `POST /api/personnel/:id/:act` | `promote`, `demote`, `deactivate`, `activate`, `reassign` (`dept, superior, model`); optional `reason` |
| `GET /api/departments` | Departments |
| `GET /api/missions`, `GET /api/missions/:id` | Missions (`?status=`, `?project=`); one mission with its messages, runs, approvals, council requests and proposal |
| `GET /api/missions/:id/thread` | A mission's messages |
| `POST /api/missions/:id/:act` | `cancel` (optional `reason`), `retry`, `rollback` (creates a rollback approval) |
| `POST /api/order` | `{text}` → `{accepted: "ORD-…", order}`; the result arrives as an `order` event. Refused while halted. |
| `GET /api/orders`, `GET /api/orders/:id` | Recent orders and their missions |
| `GET /api/messages` | `?to=`, `?mission=`, `?limit=` |
| `GET /api/intel` | Proposals, reports, shared intel, organization knowledge |
| `GET /api/knowledge` | Search organization knowledge: `?q=`, `?limit=` |
| `GET /api/reports/:id` | One report |
| `POST /api/proposals/:id/:act` | `accept` or `reject` |
| `POST /api/ops/:op` | `recon` (`{project}`), `research` (`{project, question}`), `briefing`, `review`, `tests`. Refused while halted. |
| `GET /api/report` | Performance report |
| `GET /api/projects`, `POST /api/projects`, `POST /api/projects/:id` | Registry; register (`path, testCommand, name, objective, baseBranch, watch, autonomy, testLoopback, id`); update (`name, objective, testCommand, baseBranch, watch, autonomy, testLoopback, status`) |
| `GET /api/approvals`, `POST /api/approvals/:id` | List; decide with `{approve: true or false, note}` |
| `GET /api/liaison`, `POST /api/liaison/request` | Council requests, claims, inbox count, shared intel, liaison messages; send `{topic, project, mode}` (refused while halted) |
| `GET /api/audit` | Last 400 entries (`?limit=` up to 2000) and an integrity check |
| `POST /api/halt`, `POST /api/resume` | Emergency stop |
| `GET /api/config`, `POST /api/config` | Settings (with the schedule in effect) |

## Failure handling

| Failure | What happens |
|---|---|
| An agent run errors | Retried if transient (see the engine). Otherwise the stage throws, `faults` goes up by 1 and the mission is retried on the next worker pass. 3 faults → `failed`. |
| Halt during a run | The killed run fails; the mission logs "Paused: organization halted" and continues after resume. |
| Cancel during a run | The mission's runs are killed and not retried. Agents are released. |
| Budget reached | The mission waits (`budget`) and COL-LOG escalates to the Supreme Commander. It continues when the spend is under the budget again. |
| Agent returns no JSON | Retried once, then counts as a fault |
| No file changes, failing tests, review asks for changes | Sent back to execution with feedback. 3 attempts in total per mission, then `failed`. |
| Tests already failing at baseline | Testing passes the work on to review unless the mission is about the tests; it completes as not verified. |
| A dependency fails | Research dependencies are dropped (noted in `skippedDeps`); a failed code dependency fails the mission |
| Council unreachable or slow | The request becomes `failed` and the mission continues without the council; a mission waiting longer than `councilWaitMin` continues too |
| HQ restarts | Active missions resume at their current stage with `faults` reset (a mission whose stage was already `complete` is closed). Runs left `running` become `failed` ("Interrupted by a restart"). Deployed members go back to `active` and stale assignments are cleared. Orders still `interpreting` become `interrupted`. The halt flag is kept. |
| A second HQ on the same home | Refused by `sentinel.lock` (a stale lock from a dead pid is replaced) |
| Crash mid-write of the audit log | At start the partial last line is moved to `audit.jsonl.torn-<ms>` and an `audit.recovered` entry is added; the chain continues |
| Unreadable private data file | Copied to `.corrupt-<ms>` and started empty. An empty `personnel.json` re-founds the roster with fresh performance records, and adds the 13 departments to `departments` again. |
| Unreadable shared file | Copied to `.corrupt-<ms>`; Sentinel keeps its last good copy in memory and won't write the file until it parses again |
| Uncaught exception | Written to the audit log and stderr. The process keeps running. |
| Merge or rollback refused (dirty checkout, wrong branch, conflict) | The error is shown, nothing is changed, and the approval stays `pending` |

## Tests

| Suite | Count (at this commit) | Covers |
|---|---|---|
| `test/run.js` | 83 | End to end through the HQ API: orders, missions, merges and rollbacks, sign-in and sessions, HQ security, agent session rules, reconnaissance, council claims, halt, audit chain |
| `test/unit.js` | 124 | Store, locks and shared-file merging, audit chain, memory, engine (semaphore, `withSlot`, retries, timeouts, env, permissions), workspace, profiles, sandbox profiles and wrapping, `scripts/install-mac.sh` (with stand-ins for `uname`, `id`, `launchctl` and `plutil`), the single-instance lock |
| `test/pipeline.js` | 47 | Research missions, dependencies, baseline-red missions, risk triggers, protected paths, briefing, strategic review, commit watching, cancel and retry, merge failures, restart recovery |
| `test/liaison.test.js` | 64 | Council sessions in read-only worktrees and agent slots, the signed inbox, joint missions and approvals, reviews, disagreements, claims, halt and budget |

`npm test` runs the first three; `node test/liaison.test.js` runs the last. Helpers:
`test/mock-claude.js` and `test/mock-council.js` (stand-ins for `claude`),
`test/fake-sandbox-exec.js` (records the profile and runs the command unconfined),
`test/session.js` (opens the sign-in link like a browser).

## Known gaps

Each is behaviour in the code today:

- **Not yet run for real.** Nothing has run against the real Claude Code CLI, the real
  `agentic-council` plugin or a real `sandbox-exec`. The Claude Code flags, council commands and
  sandbox profiles are tested only against stand-ins.
- A council request left `running` by a restart stays `running` in `requests.json`. Its mission
  continues after `councilWaitMin`, but a new request on a similar topic for that project is
  treated as a duplicate of the stale one and never runs.
- After you approve or deny a council-originated mission, the request's `joint.approval` in
  `requests.json` still says `pending`.
- A complete mission whose merge is refused because of a conflict can't be sent back for rework:
  retry only works on failed or cancelled missions. Merge by hand, or deny and order the work again.
- Settings, cancel, retry, rollback and the audit log are HQ-only; the CLI has no commands for
  them. `sandbox` and a project's `testLoopback` have no HQ control either (API or `config.json`).
- `scripts/install-mac.sh` is tested with stand-ins for `launchctl` and `plutil`, not on a real Mac yet.
- If the port is taken, `sentinel start` still prints the link; the listen error is caught by the
  uncaught-exception handler, the process stays up without an HQ, and the scheduler still runs.
- `register` resolves relative paths against HQ's working directory.
- The test command gets HQ's full environment, not the agents' allowlist.
- Reconnaissance and commit watching run the test command in your own checkout.
- Under launchd the start link, sign-in key included, goes to the stdout log. That file is outside
  `~/.sentinel` and the sandbox doesn't hide it (sandboxed code still can't reach localhost to use
  it).
- The Lieutenant and the liaison Major never run a model.
- `missions.tools`, `projects.architecture/weaknesses/completed` are never filled in.
  Status `blocked` is checked but never set.
