# Sentinel Command: architecture

This describes the code at commit `d15ccb8`. Sentinel is a single Node process (ESM, Node 20+)
with no npm dependencies. It has not been run against the real Claude Code service yet; the test
suite replaces `claude` with `test/mock-claude.js`.

```
 you ──► bin/sentinel.js (CLI) ──┐
 you ──► browser: ui/ (HQ app) ──┼──► src/server.js  HTTP API on 127.0.0.1:7171, token, SSE
                                 │         │
                                 │         ▼
              src/scheduler.js ──┼──► src/command.js + src/intel.js   chain of command, missions,
              (30 s tick)        │         │                          reconnaissance, backlog
                                 │         ├──► src/engine.js ──► `claude -p ...` (one process per agent run)
                                 │         ├──► src/workspace.js ──► git worktrees, test command, merge
                                 │         └──► src/memory.js
                                 │
              src/liaison.js ◄───┴──► ~/.agent-ecosystem/  (shared with the Agent Council)
                                 │
              src/store.js ──► ~/.sentinel/data/*.json, logs/audit.jsonl, token, workspaces/
```

`src/app.js` wires these together (`boot()`), fills in default config, founds the organization on
first run, and recovers state after a restart.

## The 12 modules from the specification

| # | Spec module | Where it lives |
|---|---|---|
| 1 | Organizational hierarchy manager | `src/org.js` (ranks, departments, roster, permission profiles); personnel routes in `src/server.js` |
| 2 | Agent orchestration engine | `src/engine.js` (`Engine.run`) |
| 3 | Mission management system | `src/command.js` (pipeline, approvals); `src/intel.js` (reconnaissance, backlog, research, reviews) |
| 4 | Task queue | No separate module. `Engine` keeps a wait queue for agent slots (`maxAgents`); `Command.work()` picks ready missions by priority, age and dependencies (`maxMissions`). In memory only. |
| 5 | Persistent memory system | `src/memory.js` (remember, recall, shared intel); stored by `src/store.js` |
| 6 | Communication system | `Command.send()` → `messages` collection; live updates to HQ over server-sent events (`/api/events`) |
| 7 | Tool execution environment | `PROFILES` and `FORBIDDEN` in `src/org.js`, passed to Claude Code by `src/engine.js`; `runCommand` in `src/workspace.js` for test commands |
| 8 | Development workspace manager | `src/workspace.js` (worktrees, diffs, commits, merge, revert, project facts) |
| 9 | Scheduling engine | `src/scheduler.js` |
| 10 | Resource management system | `src/engine.js` (daily budget, concurrency, timeouts, cost and token tracking); limits in `config` |
| 11 | Approval and permissions system | `requestApproval` / `decide` in `src/command.js`; profiles in `src/org.js`; token and origin checks in `src/server.js` |
| 12 | Monitoring and analytics | Audit log in `src/store.js`; `performanceReport` and `score` in `src/command.js`; `/api/state`, `/api/report`, `/api/audit`; the HQ app in `ui/` |

Outside the twelve: `src/liaison.js` (the Agent Council link), `bin/sentinel.js` (CLI),
`skills/council-envoy/SKILL.md` (the skill the council uses to write to Sentinel), `test/`.

**Model providers.** Each member has a model alias (`opus`, `sonnet` or `haiku`) passed to
Claude Code with `--model`. The binary is `SENTINEL_CLAUDE_BIN`, else `config.claudeBin`, else
`claude`. There is no provider other than Claude Code.

## Persistent state

`src/store.js` keeps every collection in memory and writes it as a JSON file. Writes are
debounced (about 120 ms) and atomic: write `<file>.tmp`, then rename. On SIGINT/SIGTERM it
flushes before exiting. If a file can't be parsed at start, it is copied to
`<file>.corrupt-<ms>` and replaced with an empty collection.

```
~/.sentinel/                      (SENTINEL_HOME)
  data/<collection>.json          personnel, departments, missions, messages, memory, proposals,
                                  reports, approvals, runs, config, meta
  logs/audit.jsonl                append-only, hash-chained
  workspaces/<project>/<M-id>/    git worktrees, one per code mission
  token                           HQ access token (mode 600)

~/.agent-ecosystem/               (ECOSYSTEM_HOME, shared with the Agent Council)
  projects.json requests.json claims.json intel.json
  intel/*.md
  inbox/*.json  inbox/processed/
```

Shared files are re-read (`reloadShared`) before use, because the council may have changed them.
There is no file locking between the two organizations.

IDs are `PREFIX-0001`, counted in `meta.seq`: `M` missions, `PR` proposals, `A` approvals,
`R` runs, `RPT` reports, `MSG` messages, `MEM` memory, `ORD` orders. Council requests are
`X-0001` (numbered by list length) and joint missions `J-0001`.

## Data model

Fields as the code writes them.

### personnel

| Field | Notes |
|---|---|
| `id`, `callsign` | e.g. `COL-INT` / `HAWKEYE`. Recruits get `AG-<CALLSIGN>`. |
| `rank` | `SUPREME`, `CHIEF`, `COLONEL`, `MAJOR`, `CAPTAIN`, `LIEUTENANT`, `SPECIALIST`, `PRIVATE` |
| `dept`, `superior` | Department id; superior's personnel id (`null` for the Supreme Commander) |
| `specialization`, `skills[]`, `instructions` | Part of the agent's system prompt |
| `profile` | `command`, `intel`, `research`, `engineer` or `tester` (see the engine section) |
| `model` | `opus`, `sonnet` or `haiku` |
| `status` | `active`, `deployed` (a run is in progress), `inactive` |
| `assignment` | Mission id while assigned |
| `recruitedAt`, `updatedAt` | ms timestamps |
| `perf` | `missions, verified, failed, rejectedWork, bugsFound, bugsFixed, proposals, proposalsAccepted, costUsd, runs, ms` |

The founding roster is 36 members: 1 Supreme Commander, 1 Chief of Staff, 7 Colonels, 1 Major,
6 Captains, 1 Lieutenant, 18 Specialists, 1 Junior Agent. Opus: SUPREME, CHIEF, COL-ENG,
AG-ARCHT. Haiku: COL-LOG, LT-SWE, AG-FEAT, AG-PERF, AG-UX, AG-PROD, AG-DOC. The rest use sonnet.
Recruits can be SPECIALIST, PRIVATE or LIEUTENANT. Promotion stops at Captain, the top two can't
be demoted, and command officers (SUPREME, CHIEF, Colonels) can't be deactivated.

### departments

`id, name, colonel, commander, objective, history[{mission, outcome: 'verified'|'unverified', at}]`.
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
| `risk` | `low`, `medium`, `high` |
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
| `worktree, branch, base, baseSha` | Set at delegation for code missions |
| `results` | `investigation, evaluation, testPlan, baseline, work[], diff{stat, files}, tests, review, feedback, report, councilRequest, councilAnswer` |
| `history[]` | `{at, stage, actor, note}` |
| `verified, completedAt, merge{before, after, at, reverted}` | Set on completion and merge |
| `createdAt, updatedAt` | ms timestamps |

### Other collections

| Collection | Fields |
|---|---|
| `messages` | `id, org: 'sentinel', from, to, kind, subject, body, mission, at, read`. Kinds: `order, report, briefing, intel, escalation, review, liaison, recommendation`. `to: 'USER'` is you. |
| `memory` | `id, owner, dept, kind, text, tags[], project, mission, scope, at`. Kinds used: `decision, finding, lesson, assignment`. Scope: `private` (default), `dept`, `org`, `shared` (also published to `intel/`). Capped at 6000 entries. |
| `proposals` | `id, project, from, trigger, category, problem, evidence, solution, benefit, difficulty (1–5), risk, dependencies, resources, fingerprint, status, score, at, evaluation{by, verdict, value, note}, mission, acceptedBy`. Status: `proposed, mission, rejected, done`. |
| `reports` | `id, kind (recon, research, briefing, strategy), project, mission, title, body, by[], at`, and `restructure[]` on strategy reports |
| `approvals` | `id, action (merge, highrisk, rollback), mission, detail, status (pending, approved, denied), requestedBy, at, decidedAt, note` |
| `runs` | `id, agent, mission, purpose, cwd, startedAt, status (running, done, failed), attempt, ms, costUsd, tokens, turns, denials, error, exit, timedOut` |
| `config` | See [configuration](#configuration) |
| `meta` | `seq{prefix: n}, halted, spend{'YYYY-MM-DD' (UTC): usd}, jobs{name: ms}, auto{date: n}, seenSessions{'project:slug': ms}` |

Shared collections:

| File | Fields |
|---|---|
| `projects.json` | `id, name, path, objective, testCommand, baseBranch, watch, autonomy, organizations[], registeredBy, registeredAt, status, architecture, weaknesses[], completed[]`, plus `lastTests{ok, code, tail, at, head}` and `lastRecon` once used. `architecture`, `weaknesses` and `completed` are created empty and not filled in yet. Optional `testTimeoutMin` (default 15) is read but has no API or UI. |
| `requests.json` | See [the protocol](#inter-organizational-protocol) |
| `claims.json` | `{org, mission, project, objective, files[], at}` |
| `intel.json` | Index of shared intelligence: `{id, org, title, file, project, at}` |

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
| Evaluation | Supervising Colonel | `decision, reasoning, acceptance[], risk, researchQuestion, councilTopic` | `approve`, `revise` (once), `reject`, `research` (adds a research mission as a dependency), `council` (waits). `risk: high` creates a `highrisk` approval. |
| Planning | Department commander | `tasks[{agent, instructions, files[]}], testPlan` | Picks 1–3 agents from active Specialists and Privates with a write profile (code) or the research profile (research). Unknown ids are replaced by a free agent. |
| Execution | Assigned agents (cwd = worktree) | `summary, filesChanged[], testsRun, blockers` (code) or `report, recommendation, sources[]` (research) | Sentinel commits after each code task |
| Testing | Sentinel (no model) | Exit code of the test command | Fail with a passing baseline → back to execution |
| Review | COL-QA for code, the supervisor for research | `verdict, criteria[{criterion, met, evidence}], issues[]` | Approve only if every criterion is `met: true`. Otherwise back to execution with the issues. |
| Complete | Sentinel | | Merge approval (code) or a report published to `intel/` (research) |

Other model calls:

| Job | Who | Returns |
|---|---|---|
| Reconnaissance | COL-INT (cwd = project) | `proposals[{category, problem, evidence, solution, benefit, difficulty, risk, dependencies, resources}], summary`. Up to 5; ones without evidence are skipped. |
| Proposal evaluation | COL-ENG | `evaluations[{id, verdict: accept, reject or needs-research, value 1–5, note}]` |
| Periodic research | COL-RES | `finding, recommendation, proposal` |
| Strategic review | SUPREME | `assessment, priorities[], restructure[{action, target, reason}]`. Restructuring is only recommended; you apply it in HQ. |
| Council request evaluation | SUPREME | `decision: accept, decline or clarify, reason, responsibilities, acceptance[], objective, priority, risk` |

The daily briefing (`intel.js`, credited to CHIEF) uses no model. It summarizes counts from the
store.

**Scoring proposals.** `score = value × 2 / difficulty × (1 for low risk, 0.8 medium, 0.5 high)`.
Accepted proposals become missions with priority P1 (score ≥ 4), P2 (≥ 2) or P3.

**Duplicate detection.** A fingerprint is the first 14 sorted unique keywords of the text.
Similarity is the overlap divided by the smaller set.

- New mission vs. the same project's active, blocked or recently completed (14 days)
  missions: ≥ 0.8 is a duplicate.
- New proposal vs. every proposal for that project: ≥ 0.75.
- New council request vs. open Sentinel requests on the same project: ≥ 0.8.

**Memory.** `recall()` returns up to 6 entries for an agent's system prompt. It searches the
agent's own memory, `org` and `shared` entries, and `dept` entries from its department.
Entries are scored by keyword overlap, with boosts for own entries (×1.4), lessons (×1.3) and
the last 30 days. Lessons are written when a mission completes or fails.

## The engine

Each agent run is one child process:

```
claude -p <prompt> --output-format json --model <opus|sonnet|haiku>
       --append-system-prompt <identity, role, instructions, permissions, honesty rules, recalled memory>
       --permission-mode dontAsk --max-turns <60 for write profiles, 25 otherwise>
       --no-session-persistence
       --allowedTools <profile tools...> --disallowedTools <FORBIDDEN...>
```

The working directory is the project (officers, investigators), the worktree (engineers and the
code reviewer) or `~/.sentinel`. The environment gets `SENTINEL_RUN=<run id>`. `Engine.run`
accepts an `--add-dir` option, but nothing uses it yet. These flags have only been exercised
against the mock.

When the caller expects JSON, the prompt ends with the required shape. The engine uses
`structured_output` if Claude Code returns it, otherwise the last parseable JSON code block or
object in `result`.

### Permission profiles

| Profile | Allowed tools | Used by |
|---|---|---|
| `command` | `Read, Glob, Grep` | SUPREME, CHIEF, COL-ENG, COL-OPS, COL-QA, COL-LOG, LIAISON, most Captains, LT-SWE |
| `intel` | `Read, Glob, Grep, Bash(git log:*), Bash(git diff:*), Bash(git status:*), Bash(git show:*), Bash(wc:*)` | COL-INT, COL-SEC, CPT-INT, AG-HUNT, AG-ARCH, AG-SEC |
| `research` | `Read, Glob, Grep, WebSearch, WebFetch` | COL-RES, CPT-RND, AG-FEAT, AG-TECH, AG-ACAD, AG-AIR, AG-UX, AG-PROD |
| `engineer` | `Read, Glob, Grep, Edit, Write, MultiEdit, TodoWrite, Bash(npm test:*), Bash(npm run:*), Bash(npx:*), Bash(node:*), Bash(python3:*), Bash(pytest:*), Bash(git status:*), Bash(git diff:*), Bash(ls:*)` | AG-FS, AG-FE, AG-BE, AG-DB, AG-AIE, AG-ARCHT, AG-DOC |
| `tester` | `Read, Glob, Grep, Edit, Write, Bash(npm test:*), Bash(npm run:*), Bash(npx:*), Bash(node:*), Bash(python3:*), Bash(pytest:*), Bash(git diff:*)` | AG-UNIT, AG-REG, AG-PERF |

`FORBIDDEN` (always `--disallowedTools`): `Bash(git push:*)`, `Bash(git merge:*)`,
`Bash(git reset:*)`, `Bash(git checkout:*)`, `Bash(git branch -D:*)`, `Bash(git worktree:*)`,
`Bash(rm -rf:*)`, `Bash(sudo:*)`, `Bash(curl:*)`, `Bash(wget:*)`, `Bash(npm publish:*)`,
`Bash(ssh:*)`, `Bash(scp:*)`.

`tester` has `write: true`, so testers can be assigned code tasks. `node`, `npx` and `python3`
can run arbitrary scripts. These rules are not an OS sandbox.

### Concurrency, retries, timeouts, budget

- **Concurrency.** At most `maxAgents` (default 2) runs at once; others wait in a FIFO queue.
  At most `maxMissions` (default 2) missions are stepped at once. Ready missions are sorted by
  priority, then age. Missions whose `deps` aren't complete are skipped.
- **Timeouts.** Write profiles: `agentTimeoutMin` (default 25 min). Others: `officerTimeoutMin`
  (default 6 min). On timeout: SIGTERM, then SIGKILL 5 s later. Test commands: the project's
  `testTimeoutMin` (default 15 min), then SIGKILL.
- **Retries.** Up to 3 attempts per run. Retried: errors matching overload, rate limit,
  temporary, network, `ECONN`, `api_error`, 5xx or timeout, with a wait of 15 s × attempt.
  A missing JSON reply is retried once. Other errors fail at once.
- **Budget.** Before each run, if `dailyBudgetUsd > 0` and today's spend is at or over it, the
  run is refused with code `budget`, and the mission waits with `waiting: 'budget'`. Spend is
  Claude Code's `total_cost_usd`, summed into `meta.spend` by UTC date. Council sessions add
  their cost too.
- **Tracking.** Each run records duration, cost, tokens (input + output + cache read + cache
  creation), turns, permission denials, exit code and timeout.
- **Halt.** `halt()` kills active runs, rejects queued ones and sets `meta.halted`. New runs
  throw `halted` until `resume()`.

## Development workspaces

- A code mission gets `git worktree add -b sentinel/<m-id> ~/.sentinel/workspaces/<project>/<M-id> <base>`.
  The base is the project's `baseBranch`, or the branch your checkout is on.
- The test command runs as `/bin/sh -c <command>` in the worktree with `CI=1` and
  `FORCE_COLOR=0`, once as the baseline and again after the change.
- After each task Sentinel runs `git add -A` and commits as `Sentinel Command <sentinel@localhost>`.
- On merge approval, Sentinel checks your checkout is on the base branch and clean, runs
  `git merge --no-ff`, then removes the worktree (the `sentinel/<m-id>` branch stays). Worktrees and branches of failed or cancelled
  missions are left in place.
- Rollback runs `git revert --no-edit -m 1 <merge sha>` in your checkout (it must be clean).
- Reconnaissance facts (`projectFacts`) come from git and the filesystem: branch, HEAD, dirty
  flag, last 15 commits, file count, the 8 largest source files, TODO/FIXME/HACK/XXX markers,
  `package.json` scripts and dependencies, and which of README.md / CLAUDE.md exist.
  Reconnaissance and commit watching run the test command **in your checkout**.

## Inter-organizational protocol

`src/liaison.js` and `skills/council-envoy/SKILL.md`. Each organization writes only its own
entries. Sentinel never edits council session files. The envoy skill tells the council never to
edit `~/.sentinel/`, `sentinel-*.md` or Sentinel's entries.

### Sentinel → Council

`requestCouncil({topic, project, mode, mission, reason, type})` appends to `requests.json`:

```json
{
  "id": "X-0001",
  "at": 1764400000000,
  "status": "sent",
  "history": [{ "at": 1764400000100, "who": "sentinel", "note": "Council session started" }],
  "from": "sentinel",
  "to": "council",
  "type": "deliberation",
  "mode": "quick",
  "topic": "How should the tutor's hint generation be structured?",
  "project": "margin",
  "mission": "M-0004",
  "reason": "Design is contested between two approaches",
  "requestedBy": "LIAISON",
  "responsibilities": { "council": "Deliberate and recommend", "sentinel": "Implement, test and verify" }
}
```

It then runs, in the project folder:

```
claude -p "/agentic-council:council --quick <topic>\n\n(Request X-0001 from Sentinel Command ...)"
       --output-format json --permission-mode dontAsk --max-turns 80
       --allowedTools Task Agent Read Glob Grep WebSearch WebFetch TodoWrite
                      "Write(.claude/council/**)" "Edit(.claude/council/**)" "Bash(python3:*)" "Bash(mkdir:*)"
       --disallowedTools "Bash(git push:*)" "Bash(rm -rf:*)"
```

`mode` maps to a flag: `brainstorm` → `--brainstorm`, `quick` → `--quick`, `audit` → `--audit`,
`deep` → none. These flags have not been checked against the real plugin. The session times out
after 60 minutes. No `--model` is passed.

Status goes `sent` → `running` → `answered` (or `failed`). On success Sentinel adds:

```json
"response": {
  "summary": "first 6000 characters of the council's result",
  "session": "/Users/you/code/margin/.claude/council/sessions/<slug>",
  "files": ["synthesis.md", "plan.md"],
  "costUsd": 0.42,
  "at": 1764400900000
}
```

The session is the newest folder in `<project>/.claude/council/sessions/` that wasn't there
before the run. The summary goes to memory (`org` scope) and to the Supreme Commander. A waiting
mission gets it as `results.councilAnswer` and continues. On failure the mission continues
without it.

### Council → Sentinel (inbox)

The envoy skill writes `~/.agent-ecosystem/inbox/<unix-ms>-council.json`:

```json
{
  "type": "finding",
  "title": "Hints repeat the full solution in Margin's tutor",
  "body": "Evidence: src/tutor/hints.js:88 returns step.solution. Done means hints never include the final answer.",
  "project": "margin",
  "priority": "P2",
  "author": "Steward",
  "session": ".claude/council/sessions/tutor-review"
}
```

`pollInbox()` (every 25 s) reads each `*.json`, moves it to `inbox/processed/` (unparseable files
get `.invalid` appended), and handles it:

- `type: "response"` with `ref: "X-0001"`: sets that request to `answered` with
  `response.via: "envoy"`, same as a direct answer.
- `type: "review"` with `ref` and `verdict` (`approve`, `changes` or `comment`): stores
  `review{verdict, body, at}`, sets status `reviewed`, and tells the Supreme Commander.
- Anything else (`finding`, `request`, `joint`, or no type): a new request
  `{from: "council", to: "sentinel", type, topic, body, project, priority, councilSession, councilRep, status: "received"}`.
  `joint` is currently handled exactly like `finding`.

The Supreme Commander then decides. The request gets `decision` (the model's JSON) and a status:
`accepted`, `declined` or `clarification-needed`. On `accept`, Sentinel creates a code mission
in `swe` with `origin: "council"` and `joint: {id: "J-0002", request: "X-0002", councilSupervisor, sentinelSupervisor: "COL-ENG"}`,
and stores `joint`, `responsibilities` and `mission` on the request. If the mission would
duplicate one in progress, the request becomes `declined`.

### Claims

Sentinel adds a claim when it creates a mission, fills in `files` after execution, and removes it
when the mission completes, fails, is rejected or cancelled:

```json
[
  { "org": "sentinel", "mission": "M-0004", "project": "margin", "objective": "Stop hints from revealing the answer", "files": ["src/tutor/hints.js"], "at": 1764400000000 },
  { "org": "council", "mission": "tutor-review", "project": "margin", "objective": "Rewrite hint prompts", "files": ["src/tutor/prompts.md"], "at": 1764400000000 }
]
```

At delegation, a mission waits (`waiting: "conflict"`) if any non-Sentinel claim on the same
project has no files, or shares a file with the investigation's `files`. The scheduler clears
the wait once the claim is gone.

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

Joint missions also write `intel/sentinel-<M-id>.md` with `from`, `joint`, `request` and
`project` front matter, status, branch, files and the acceptance-review results. When a joint
code mission completes and `config.jointReview` is on, Sentinel sends a `review`-type request in
`audit` mode.

`scanSessions()` (every 10 min) records each new folder in a registered project's
`.claude/council/sessions/` as an `intel.json` entry `{org: "council", ...}` and a memory entry,
except sessions that answered Sentinel's own requests.

## Scheduling

`src/scheduler.js` ticks every 30 s (first tick 3 s after start). Each job records its last run
time in `meta.jobs`. A job is skipped if it is already running or ran too recently. Hours and
weekdays use your Mac's local time.

| Job | Runs | Uses a model |
|---|---|---|
| `inbox` | Every 25 s, always | Only when a message needs a decision |
| `councilScan` | Every 10 min, always | No |
| unwait | Every tick | No |
| *the jobs below are skipped while halted or when `autonomous` is false* | | |
| mission worker kick | Every tick | Yes, for ready missions |
| `briefing` | Once per 20 h, after `briefingHour` (8) | No |
| `recon:<project>` | Once per 20 h per project with `autonomy` on, after `reconHour` (9) | Yes (COL-INT, COL-ENG) |
| `testWatch` | Every `testWatchMin` (30) min | Only if a fix mission is created |
| `research:<project>` | On `researchWeekday` (1 = Monday) after 10:00, every 6+ days | Yes (COL-RES, COL-ENG) |
| `strategy` | On `reviewWeekday` (0 = Sunday) after `reviewHour` (18), every 6+ days | Yes (SUPREME) |
| `autoExecute` | Hourly, and after every proposal evaluation | No (it creates missions) |

Commit watching runs the test command when HEAD has changed since the last test, for projects
with `watch` on. If the tests fail and they passed last time (or had never run), it creates a P1
`qa` mission to fix them.

Nothing runs while the Mac is asleep. Jobs catch up on the next tick after it wakes.

## Configuration

`~/.sentinel/data/config.json`. HQ → Settings and `POST /api/config` accept only the keys marked
"API" and only within range. Changes are audited.

| Key | Default | API range | Used by |
|---|---|---|---|
| `autonomy` | `assisted` | `manual`, `assisted`, `full` | autoExecute |
| `autonomous` | `true` | boolean | scheduler |
| `dailyBudgetUsd` | `10` | 0–500 | engine |
| `maxAgents` | `2` | 1–8 | engine |
| `maxMissions` | `2` | 1–6 | mission worker |
| `maxAutoMissionsPerDay` | `2` | 0–20 | autoExecute (UTC day) |
| `reconHour` | `9` | 0–23 | scheduler |
| `briefingHour` | `8` | 0–23 | scheduler |
| `jointReview` | `true` | boolean | liaison |
| `agentTimeoutMin` | `25` | 2–120 | engine |
| `officerTimeoutMin` | `6` | not in API | engine |
| `researchWeekday` | `1` | not in API | scheduler |
| `reviewWeekday` | `0` | not in API | scheduler |
| `reviewHour` | `18` | not in API | scheduler |
| `testWatchMin` | `30` | not in API | scheduler |
| `claudeBin` | `claude` | not in API | engine, liaison |

Keys "not in API" can be added to `config.json` by hand while HQ is stopped.

## HTTP API

All on `127.0.0.1`. Every `/api/` call needs the token, either as the `st` cookie (set by opening
`/?token=<token>`, HttpOnly, SameSite=Strict, one year) or the `x-sentinel-token` header.
POSTs with an `Origin` other than `127.0.0.1`/`localhost` get 403.

| Method and path | Purpose |
|---|---|
| `GET /api/events` | Server-sent events: `change`, `audit`, `order` |
| `GET /api/state` | Everything the HQ dashboard needs |
| `GET /api/personnel`, `GET /api/personnel/:id` | Roster; full profile with memory, missions, messages, runs |
| `POST /api/personnel` | Recruit (`callsign, specialization, instructions, dept, superior, profile`, optional `rank, model, skills`) |
| `POST /api/personnel/:id/:act` | `promote`, `demote`, `deactivate`, `activate`, `reassign` (`dept, superior, model`) |
| `GET /api/departments` | Departments |
| `GET /api/missions`, `GET /api/missions/:id` | Missions; one mission with its messages and runs |
| `POST /api/missions/:id/:act` | `cancel`, `retry`, `rollback` (creates a rollback approval) |
| `POST /api/order` | `{text}` → `{accepted: "ORD-…"}`; the result arrives as an `order` event |
| `GET /api/messages` | `?to=`, `?mission=`, `?limit=` |
| `GET /api/intel` | Proposals, reports, shared intel, organization knowledge |
| `POST /api/proposals/:id/:act` | `accept` or `reject` |
| `POST /api/ops/:op` | `recon`, `research` (`{project, question}`), `briefing`, `review`, `tests` |
| `GET /api/report` | Performance report |
| `GET /api/projects`, `POST /api/projects`, `POST /api/projects/:id` | Registry; register (`path, testCommand, name, objective, baseBranch, watch, autonomy, id`); update (`name, objective, testCommand, baseBranch, watch, autonomy, status`) |
| `GET /api/approvals`, `POST /api/approvals/:id` | List; decide with `{approve: true or false, note}` |
| `GET /api/liaison`, `POST /api/liaison/request` | Council requests, claims, inbox count; send `{topic, project, mode}` |
| `GET /api/audit` | Last 400 entries and an integrity check |
| `POST /api/halt`, `POST /api/resume` | Emergency stop |
| `GET /api/config`, `POST /api/config` | Settings |

## Failure handling

| Failure | What happens |
|---|---|
| An agent run errors | Retried if transient (see the engine). Otherwise the stage throws, `faults` goes up by 1 and the mission is retried on the next worker pass. 3 faults → `failed`. |
| Halt during a run | The killed run counts as one fault. The mission continues after resume. |
| Budget reached | The mission waits (`budget`) and COL-LOG escalates to the Supreme Commander. It continues when the spend is under the budget again. |
| Agent returns no JSON | Retried once, then counts as a fault |
| No file changes, failing tests, review asks for changes | Sent back to execution with feedback. 3 attempts in total per mission, then `failed`. |
| Tests already failing at baseline | Testing passes the work on to review. See the note on "verified" in the README. |
| Council unreachable | The request becomes `failed` and the mission continues without the council |
| HQ restarts | Active missions resume at their current stage with `faults` reset. Runs left `running` become `failed` ("Interrupted by a restart"). Deployed members go back to `active`. The halt flag is kept. |
| Unreadable data file | Copied to `.corrupt-<ms>` and started empty. An empty `personnel.json` re-founds the roster with fresh performance records, and adds the 13 departments to `departments` again. |
| Uncaught exception | Written to the audit log and stderr. The process keeps running. |
| Merge refused (dirty checkout, wrong branch) | The error is shown, but the approval is already marked `approved`. See OPERATIONS. |

## Known gaps

Found while documenting `d15ccb8`. Each is behaviour in the code today:

- An emergency halt doesn't stop Agent Council sessions, and they don't count toward `maxAgents`.
- A council request left `running` by a restart never finishes, so its mission waits forever
  (recovery in OPERATIONS).
- An inbox message that arrives while halted is moved to `processed/`, the request stays
  `received`, and it is never evaluated.
- A failed merge or rollback still marks the approval `approved`, and there is no way to
  request it again from HQ.
- A mission can be "verified" when its tests fail, if they also failed at baseline.
- The Lieutenant and the liaison Major never run a model.
- `missions.tools`, `projects.architecture/weaknesses/completed` are never filled in.
  Status `blocked` is checked but never set.
- `register` resolves relative paths against HQ's working directory.
- If the port is taken, the listen error is caught by the uncaught-exception handler: the process
  stays up without an HQ, and the scheduler still runs.
- The shared files have no locking between the two organizations.
