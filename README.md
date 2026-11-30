# Sentinel Command

> **Docs update pending.** Parts of this README and `docs/` describe the first version (commit d15ccb8). The current code is stricter: agents can no longer run `node`, `npx`, `python3` or other interpreters, "verified" means the tests actually passed, merges are pre-checked, council inbox messages must be signed, and every HQ POST needs the `x-sentinel-token` header. Where the docs and the code disagree, the code is right. The refresh is the first item in [BACKLOG.md](BACKLOG.md).

Sentinel is a small program that runs on your Mac and works on your git projects for you.
It is organized like a military unit: a Supreme Commander, a Chief of Staff, seven Colonels,
Captains and about twenty specialist agents. Every member is a headless Claude Code session
that uses your own Claude plan.

You give it an order, or it finds work by inspecting your projects. It plans the work,
changes code in a separate git worktree (never your own checkout), runs your project's test
command, and has a senior officer review the result. Nothing is merged into your code until
you approve it.

Sentinel works alongside your **Agent Council** (the `agentic-council` Claude Code plugin).
The two stay separate. They exchange requests, findings and reviews through files in
`~/.agent-ecosystem/`.

> **Status: early and untested against the real Claude Code CLI.** The test suite runs the whole
> pipeline against a stand-in for `claude` (`test/mock-claude.js`), not the real service.
> The first real runs may show problems the mock hides. Start with `manual` autonomy and a small
> daily budget, and watch what it does.

No secrets or tokens are ever stored in this repository. Your HQ access token and all of
Sentinel's state live in `~/.sentinel/` on your Mac.

---

## Contents

- [Requirements](#requirements)
- [Install](#install)
- [First run](#first-run)
- [Register a project](#register-a-project)
- [Give an order](#give-an-order)
- [Approvals](#approvals)
- [Emergency stop](#emergency-stop)
- [The CLI](#the-cli)
- [The HQ app](#the-hq-app)
- [How the hierarchy works](#how-the-hierarchy-works)
- [The mission lifecycle](#the-mission-lifecycle)
- [Autonomy and costs](#autonomy-and-costs)
- [Working with the Agent Council](#working-with-the-agent-council)
- [Safety model](#safety-model)
- [Troubleshooting](#troubleshooting)
- [More documentation](#more-documentation)

---

## Requirements

- **macOS.** The code is plain Node and would likely run on Linux, but only Mac use is documented.
- **Node.js 20 or newer.** Check with `node --version`.
- **git.** Check with `git --version`.
- **Claude Code, installed and logged in.** Check with `claude --version`. If you have never
  used it, run `claude` once in a terminal and log in.
- **Optional: the Agent Council plugin** (`agentic-council`). Without it, Sentinel still works,
  but requests to the council will fail and missions continue without its input.

There are no npm packages to install. Sentinel uses only Node's built-in modules.

## Install

```sh
cd ~
git clone https://github.com/hiaryankn-bit/Margin-Agent-Army.git
cd Margin-Agent-Army
node bin/sentinel.js help
```

To type `sentinel` instead of `node ~/Margin-Agent-Army/bin/sentinel.js`, add an alias to
your shell. macOS uses zsh by default:

```sh
echo 'alias sentinel="node $HOME/Margin-Agent-Army/bin/sentinel.js"' >> ~/.zshrc
source ~/.zshrc
```

The rest of this README writes `sentinel`.

## First run

1. **Check your setup.**

   ```sh
   sentinel doctor
   ```

   It prints `ok` or `FAIL` for: `node`, `git`, `claude (Claude Code)`, `Agent Council plugin`
   and `envoy skill`. The last two are optional.

2. **Install the envoy skill (optional, for the Agent Council).**

   ```sh
   sentinel install-envoy
   ```

   This copies `skills/council-envoy/SKILL.md` to `~/.claude/skills/council-envoy/`. With it,
   the Agent Council (or you, inside Claude Code) can send findings to Sentinel.

3. **Start headquarters.**

   ```sh
   sentinel start
   ```

   It prints a link like `http://127.0.0.1:7171/?token=...&key=...`. Open it in your browser. The
   link contains your access token and a sign-in key, so keep it private. Opening it sets cookies,
   after which `http://127.0.0.1:7171/` works on its own in that browser. The sign-in key is new
   every time HQ starts and is never written to disk: approving and changing settings work only in
   a browser opened from the current link. A browser that only has the token (or an old link) can
   look around and give orders, but not approve.

   Leave this terminal open. HQ stops when you press Ctrl+C. To run it all the time instead,
   see [docs/OPERATIONS.md](docs/OPERATIONS.md#running-it-always-on-with-launchd).

   Use `--port 7272` (or set `SENTINEL_PORT`) if 7171 is taken. Other CLI commands need the
   same `--port` to find HQ.

On first start Sentinel creates `~/.sentinel/` (its data, logs, worktrees and token) and
`~/.agent-ecosystem/` (the folder shared with the Agent Council), and founds the
organization: 36 members in 13 departments.

## Register a project

HQ must be running. In a second terminal:

```sh
sentinel register ~/code/margin --test "npm test" --name Margin --objective "Gamified study app"
```

Or use HQ → **Projects**.

- The folder must be a **git repository**. Sentinel does all its work in git worktrees.
- Give an **absolute path** (or one starting with `~/`). A relative path is resolved from the
  folder HQ was started in, not from your current folder.
- **The test command is how Sentinel knows a change works.** It runs this command before a
  change (the baseline) and after it, in the mission's worktree. Without one, missions can
  still finish, but they are marked "NOT automatically verified" and you have to check the
  work yourself before merging. Use whatever you run by hand: `npm test`, `pytest`,
  `node test/run.js`, and so on.
- The test command runs with your user account's permissions, like any script you run.
  Only register commands you trust.

Projects are stored in the shared registry `~/.agent-ecosystem/projects.json`, so the Agent
Council can see them too.

In HQ you can also set two switches per project:

- **Watch for new commits and run the tests** (on by default). When a new commit makes the
  tests fail (and they passed last time), Sentinel opens a P1 mission to fix them.
- **Include in scheduled reconnaissance** (on by default). Daily and weekly scans include this project.

## Give an order

```sh
sentinel order "Find the biggest weaknesses in Margin's backend and fix the worst one"
```

Or type in HQ → **Command terminal** (Cmd+Enter sends).

The Supreme Commander reads the order and decides what kind of work it is: engineering
missions, a reconnaissance sweep, a question to the Agent Council, a performance report, a
plain answer, or a clarifying question back to you. Its reply appears in the Command terminal.
Missions then appear in HQ → **Operations**. `sentinel status` lists them too.

The command returns at once. The thinking happens in the background, so the reply can take a
minute or more.

## Approvals

You are the final authority. These actions wait for you:

| Action | When it is requested | What approving does |
|---|---|---|
| `merge` | Every finished code mission | Merges the mission branch into your base branch with `git merge --no-ff` |
| `highrisk` | A Colonel rates a mission high risk (auth, secrets, data deletion, payments, architecture-wide refactors) | Lets the mission continue. Denying cancels it. |
| `rollback` | You ask for it on a merged mission (HQ → open the mission → "Roll back the merge") | Reverts the merge commit with `git revert -m 1` |

```sh
sentinel approvals          # list what is waiting
sentinel deny A-0003
```

Approve in HQ → **Approvals**, in a browser opened from the link `sentinel start` printed. The
CLI can list and deny, but not approve: it only has the token in `~/.sentinel/token`, and the
token alone can't approve, so code an agent wrote can't approve its own merge either.

Before you approve a merge:

- Look at the work. The branch is `sentinel/m-0001` (for mission M-0001). Run
  `git log main..sentinel/m-0001` and `git diff main...sentinel/m-0001` in your project, or
  open the mission in HQ.
- **Your checkout must be on the base branch and have no uncommitted changes.** If it isn't,
  the merge is refused with an error. In the current code the approval is still used up
  when this happens. See [OPERATIONS.md](docs/OPERATIONS.md#a-merge-approval-failed) for how to
  merge by hand.

Merge and revert commits are made with the git identity `Sentinel Command <sentinel@localhost>`.
Sentinel never pushes. Pushing is up to you.

## Emergency stop

```sh
sentinel halt      # stop every running agent and pause the organization
sentinel resume
```

Or press **Emergency stop** in HQ's sidebar.

Halting sends every running agent process SIGTERM (then SIGKILL after 4 seconds), cancels
queued runs, and blocks new ones. The halt is saved, so it lasts through a restart until you
resume. Limitation: an Agent Council session that Sentinel already started is **not** stopped
by a halt (see [Flags](docs/ARCHITECTURE.md#known-gaps)). HQ itself keeps running, so you can
still look around.

## The CLI

| Command | What it does |
|---|---|
| `sentinel start [--port 7171]` | Start HQ and the scheduler. Prints the HQ link. |
| `sentinel doctor` | Check node, git, Claude Code, the Agent Council plugin and the envoy skill |
| `sentinel register <path> --test "<command>" [--name N] [--objective "..."]` | Register a git project |
| `sentinel order "<objective>"` | Give the Supreme Commander an order |
| `sentinel status` | Halted or operational, autonomy, spend, mission counts, active missions |
| `sentinel approvals` | List pending approvals |
| `sentinel deny <A-id>` | Deny an approval (approving is done in HQ) |
| `sentinel halt` / `sentinel resume` | Emergency stop and resume |
| `sentinel install-envoy` | Install the council envoy skill into `~/.claude/skills/council-envoy/` |
| `sentinel help` | Show the command list |

Every command except `start`, `doctor`, `install-envoy` and `help` talks to a running HQ. It
reads the token from `~/.sentinel/token`.

Some things exist only in HQ: settings (autonomy, budget, limits), cancel, retry and rollback
on a mission, accepting or rejecting proposals, personnel changes, and the audit log.

Environment variables:

| Variable | Default | Use |
|---|---|---|
| `SENTINEL_PORT` | `7171` | HQ port |
| `SENTINEL_HOME` | `~/.sentinel` | Sentinel's own state |
| `ECOSYSTEM_HOME` | `~/.agent-ecosystem` | Folder shared with the Agent Council |
| `SENTINEL_CLAUDE_BIN` | `claude` | Path to the Claude Code binary (useful under launchd) |

## The HQ app

HQ is a local web app at `http://127.0.0.1:7171`. It only listens on your own machine. Every
view shows the server's real state and updates live.

| View | What you see and do |
|---|---|
| Headquarters | Supreme Commander and Chief of Staff, counts, active operations, approvals, running agents, critical findings, departments, recent reports, council exchanges |
| Command terminal | Talk to the Supreme Commander. Example orders. Performance report. |
| Operations | Every mission with its stage and progress. Buttons to start reconnaissance, research, a briefing or a strategic review now. |
| Organization | The chain of command |
| Officers' quarters / Agent barracks | Profiles: instructions, permissions, memory, missions, messages, runs, performance. Recruit, promote, demote, deactivate, reassign. |
| Intelligence | The backlog of proposals (accept or reject them), reports, shared intelligence, organization knowledge |
| Council liaison | Requests to and from the Agent Council, work claims, inbox count. Send the council a request. |
| Projects | Register projects and see their last test run and reconnaissance |
| Approvals | Pending and decided approvals |
| Audit log | Every recorded action, with a hash-chain integrity check |
| Settings | Autonomy, scheduled operations on/off, budget, concurrency, daily caps, hours, engineer time limit, joint review |

Open a mission to see its full history, the agents' reports, the diff summary, test output and
the review. From there you can **cancel** an active mission, **retry** a failed or cancelled
one, or request a **rollback** of a merged one.

## How the hierarchy works

Orders go down and reports come up. Each level makes a real decision with its own model and
instructions. It doesn't just pass the message on.

| Rank | Members | What it decides |
|---|---|---|
| Supreme Commander | ZENITH (opus) | Interprets your orders (up to 4 directives per order). Accepts, declines or questions requests from the Agent Council. Writes the weekly strategic review. |
| Chief of Staff | ANVIL (opus) | Turns each directive into 1 to 3 missions with testable acceptance criteria |
| Colonels (7) | HAWKEYE intelligence, FORGE engineering, ATLAS research, TEMPO operations, VERDICT QA, AEGIS security, LEDGER logistics | The supervising Colonel approves, sends back, rejects, asks for research, or asks the Agent Council, and sets the risk level. HAWKEYE runs reconnaissance. FORGE scores the backlog. VERDICT does the acceptance review of code. ATLAS runs weekly research. |
| Major | BRIDGE, liaison to the Agent Council | Named sender of council messages and conflict notices. In the current code no model runs as BRIDGE: liaison steps are code, and the Supreme Commander makes the decisions. |
| Captains (6) | TALON, RIVET, PRISM, BULWARK, GAUGE, CATALYST | The department commander breaks a mission into 1 to 3 tasks and picks the agent for each. Where a department has no Captain, its Colonel does this. |
| Lieutenant | SPARK | In the chain of command, but no pipeline step runs it yet |
| Specialists (18) | e.g. VIPER bugs, KEEL full-stack, PIXEL frontend, BASTION backend, PROBE unit tests, WARDEN security | Investigate before planning, and do the actual edits or research |
| Junior agent | QUILL, documentation | Can be picked for engineering tasks like any engineer |

Models are per member (opus, sonnet or haiku) and can be changed in HQ. Each member has its own
instructions, skills, permission profile and memory. Members earn credit only for verified
work: score = verified × 10 + bugs fixed × 4 + proposals accepted × 3 − failed × 6 − rejected
work × 2.

## The mission lifecycle

A mission has nine stages. Reconnaissance happens before a mission exists. It is how findings
become proposals.

1. **Reconnaissance.** HAWKEYE gathers facts with plain tools (git log, TODO markers, file sizes,
   a test run), then reads the code and proposes up to 5 problems with evidence. FORGE scores
   each one. Proposals become missions when you accept them, or automatically under
   `assisted`/`full` autonomy.
2. **Investigation.** A specialist reads the code and reports the relevant files, verification
   approach and risks. It changes nothing.
3. **Evaluation.** The supervising Colonel approves, sends it back once, rejects, asks for
   research (a research mission runs first), or asks the Agent Council (the mission waits for
   the answer). High risk means your approval is needed.
4. **Planning.** The Captain assigns 1 to 3 tasks to specific agents.
5. **Delegation.** Sentinel creates the worktree `~/.sentinel/workspaces/<project>/M-0001` on
   branch `sentinel/m-0001` and runs the test command once for a baseline. If the Agent Council
   has claimed the same files, the mission waits.
6. **Execution.** Each agent edits files in the worktree. Sentinel commits after each task.
   If nothing changed, the work goes back.
7. **Testing.** Sentinel runs your test command in the worktree. If it fails (and passed at
   baseline), the output goes back to the engineers.
8. **Review.** VERDICT judges each acceptance criterion against the diff and the test output,
   not against what the agents claim.
9. **Complete.** A merge approval is created. Research missions produce a report instead.

The whole mission gets 3 rework attempts in total. Three errors in a row in one stage also
fail it.

**What "verified" means.** A code mission is marked verified when the acceptance review approved
every criterion and the test command ran and either passed, or was already failing before the
change. That second case is worth knowing: if your tests were already broken, a mission can be
"verified" while they still fail. Check the test output in the mission before merging. With no
test command, missions are never marked verified. Research missions count as verified once
their supervisor approves the report.

## Autonomy and costs

Set in HQ → **Settings**:

| Setting | Default | Meaning |
|---|---|---|
| Autonomy `manual` | | Proposals wait for you to click "Make it a mission" |
| Autonomy `assisted` | default | The best low-risk proposals (FORGE accepted, score ≥ 2) become missions automatically |
| Autonomy `full` | | Every accepted proposal below high risk becomes a mission automatically |
| Missions started automatically per day | 2 | Cap for assisted/full |
| Scheduled operations | on | Daily reconnaissance and briefing, weekly research and review, commit watching |
| Daily budget (USD) | 10 | New agent runs stop when today's spend reaches it. 0 means no limit. |
| Agents running at once | 2 | Claude Code sessions in parallel |
| Missions in progress at once | 2 | |
| Engineer time limit per task | 25 min | Read-only officers get 6 minutes |

Approvals for merges, rollbacks and high-risk work are needed at every autonomy level.

**Costs.** Every agent step is one Claude Code session on your plan. A single code mission is
at least 5 sessions (investigate, evaluate, plan, one per task, review), plus any rework.
A reconnaissance pass is 2 sessions (HAWKEYE, then FORGE). The weekly strategic review runs on
opus. The daily briefing, commit watching and inbox polling use no model unless they create
work.

The budget figure is **Claude Code's own reported cost estimate** (`total_cost_usd` in its JSON
output), summed per day. It is not a bill, and it is not your plan's usage limit. The budget
day starts at midnight UTC (7 pm Eastern in winter). The budget is checked before each run,
so one long run can go over it.

To keep costs low while you try it out: autonomy `manual`, scheduled operations off, a budget of
a few dollars, and one project.

## Working with the Agent Council

The Agent Council is your separate `agentic-council` plugin. Sentinel doesn't control it and
never edits its records. The council doesn't control Sentinel either. They meet in
`~/.agent-ecosystem/`:

| Path | Contents |
|---|---|
| `projects.json` | The project registry, owned by neither |
| `requests.json` | Requests between the two, with status and history |
| `claims.json` | Who is working on which project and files right now |
| `intel/` | Shared findings. Each file says which organization wrote it (`sentinel-*.md`, `council-*.md`). |
| `inbox/` | JSON messages from the council to Sentinel. Processed files move to `inbox/processed/`. |

**Sentinel → Council.** A Colonel (or your order, or you in HQ → Council liaison) can ask the
council a question. Sentinel runs
`claude -p "/agentic-council:council --quick <topic>"` in the project folder as a separate
session, then finds the new session folder in `<project>/.claude/council/sessions/` and reads
it without changing it. A waiting mission continues with the answer. If the council can't be
reached, it continues without it.

**Council → Sentinel.** With the envoy skill installed, a council session writes a JSON file
into `inbox/`. Sentinel checks the inbox every 25 seconds. The Supreme Commander accepts the
finding (creating a joint mission `J-xxxx` with a split of responsibilities and acceptance
criteria), declines it with a reason, or asks for clarification. The decision is written to
`requests.json`.

**Conflicts.** Before creating a worktree, Sentinel checks `claims.json`. If the council has
claimed the same project and files (or the whole project), the mission waits until the claim is
removed.

**Independent review.** When a joint mission finishes, Sentinel writes a summary to
`intel/sentinel-M-xxxx.md` and, if "joint review" is on, asks the council for an audit of the
result.

Sentinel also scans registered projects every 10 minutes for new council sessions and records
them as shared intelligence.

Honest limits:

- This is **file-based, not live**. Each side reads the other's files on its own schedule.
- The council commands Sentinel uses (`--quick`, `--brainstorm`, `--audit`) haven't been
  checked against the real plugin.
- A council session runs for up to 60 minutes, is not limited by "agents running at once",
  and is not stopped by an emergency halt. Its cost is added to the daily spend.

## Safety model

What agents can never do. These Claude Code rules are passed as `--disallowedTools` on every
agent run:

`git push`, `git merge`, `git reset`, `git checkout`, `git branch -D`, `git worktree`,
`rm -rf`, `sudo`, `curl`, `wget`, `npm publish`, `ssh`, `scp`.

On top of that:

- Runs use `--permission-mode dontAsk`, so any tool not on the member's allow list is refused.
- **Officers are read-only.** Their profiles allow only reading (and some `git log`/`diff`/`show`
  for intelligence, web search for research).
- **Engineers work only in their mission's worktree,** never your checkout. Their profile allows
  editing files and running `npm test`, `npm run`, `npx`, `node`, `python3`, `pytest`,
  `git status`, `git diff` and `ls`.
- **Only Sentinel itself merges or reverts,** and only after your approval. It refuses if your
  checkout is dirty or on the wrong branch.
- **HQ listens on 127.0.0.1 only** and needs the token (cookie or `x-sentinel-token` header).
  POST requests from other web origins are refused. Approving, changing settings, and turning a
  project's autonomy or test loopback on also need a browser session opened from the link
  `sentinel start` printed (held only in HQ's memory).
- **On macOS, untrusted code runs under `sandbox-exec`.** The test command (Sentinel's own runs)
  gets no network at all (localhost included), can't read `~/.sentinel`, the envoy key, `~/.ssh`,
  `~/.aws` and similar, and can write only in the folder it runs in and temp folders. Engineer and
  tester sessions (which run the test command) and Agent Council runs get the same file rules and
  no localhost, plus internet for the model and writes to Claude Code's own state; Claude Code's
  settings, skills, plugins and hooks stay read-only. `sentinel doctor` probes the sandbox. A
  project whose tests need their own local servers can set `testLoopback: true` (localhost except
  HQ's port). Setting `sandbox: "off"` (HQ settings API) or `SENTINEL_SANDBOX=off` turns it off.
- **Everything is logged** to `~/.sentinel/logs/audit.jsonl`, a hash-chained log. HQ → Audit log
  checks its integrity.

What this does **not** protect against:

- **On Linux and other systems there is no OS sandbox.** The test command, and the sessions that
  run it, can do anything your user account can, including reading `~/.sentinel/token` and using
  the network. `sentinel start` and `sentinel doctor` warn about this. Approvals still need the
  browser session, so the token alone can't approve a merge.
- Inside the sandbox, sessions still have internet access (Claude Code needs it), so code an agent
  wrote could send what it can read (the worktree) somewhere.
- Reconnaissance and commit watching run the test command **in your own checkout**, not in a
  worktree (sandboxed on macOS, with writes allowed in the checkout).
- Council sessions may write under `<project>/.claude/council/` in your checkout.

Keep backups of anything important (see [OPERATIONS.md](docs/OPERATIONS.md#backups)), and push
your work to GitHub as usual.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `HQ is not running. Start it with: sentinel start` | Start HQ, or pass the same `--port` you started it with |
| `ENOENT ... .sentinel/token` from a CLI command | HQ has never been started. Run `sentinel start` once. |
| Browser shows "Open the link that `sentinel start` printed" | Open the full link. `echo "http://127.0.0.1:7171/?token=$(cat ~/.sentinel/token)"` gets you a view-only link; to approve, use the link with `&key=` from this start's output (restart HQ for a new one) |
| "Approving needs the HQ app opened from the link..." | HQ restarted since you opened it, or you used a token-only link. Open the link the latest `sentinel start` printed. |
| `EADDRINUSE` in the output of `sentinel start` | Another HQ is already running (maybe under launchd). Stop it, or use `--port`. |
| `doctor`: `FAIL claude (Claude Code)` | Install Claude Code, or set `SENTINEL_CLAUDE_BIN` to its full path (`which claude`) |
| Runs fail with `is Claude Code installed? Looked for "claude"` | Same fix. Under launchd, the PATH must include Claude Code's folder. |
| `doctor`: Agent Council plugin not found | Optional. In Claude Code: `/plugin install agentic-council` |
| Register: "Sentinel works on git repositories" | Run `git init` and make a first commit |
| Register: "That folder doesn't exist" | Use an absolute path or `~/...` |
| Mission paused: `Daily budget of $10 reached` | Wait for the UTC day to roll over, or raise the budget in Settings |
| Mission shows "baseline tests FAIL before any change" | Your tests were already failing. Fix them first, or read the test output carefully before merging. |
| Merge approval error about your checkout | `git status` in your project. Switch to the base branch, commit or stash, then merge by hand (see OPERATIONS.md). |
| `The agent did not return the required JSON` | The model ignored the output format. It is retried once. Retry the mission in HQ if it fails. |
| A mission sits in "waiting: council" forever | See [OPERATIONS.md → stuck missions](docs/OPERATIONS.md#recovering-from-a-stuck-mission) |
| A `*.corrupt-<time>` file in `~/.sentinel/data/` | That file was unreadable at start and was replaced by an empty one. Restore it from a backup. |

Run the test suite (it uses the mock `claude`, takes 2–3 minutes and never touches your
projects):

```sh
npm test        # or: node test/run.js
```

## More documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): modules, data model, chain of command, engine,
  the inter-organization file protocol, scheduling and failure handling.
- [docs/OPERATIONS.md](docs/OPERATIONS.md): running it always-on with launchd, updating, backups,
  restoring, token rotation, the audit log, stuck missions and uninstalling.
