# Sentinel Command

Sentinel is a small program that runs on your Mac and works on your git projects for you.
It is organized like a military unit: a Supreme Commander, a Chief of Staff, seven Colonels,
Captains and about twenty specialist agents. Every member is a headless Claude Code session
that uses your own Claude plan.

You give it an order, or it finds work by inspecting your projects. It plans the work,
changes code in a separate git worktree (never your own checkout), runs your project's test
command, and has a senior officer review the result. Nothing is merged into your code until
you approve it, and only a browser you opened from HQ's sign-in link can approve.

Sentinel works alongside your **Agent Council** (the `agentic-council` Claude Code plugin).
The two stay separate. They exchange requests, findings and reviews through files in
`~/.agent-ecosystem/`. Messages from the council must be signed with a shared key.

> **Status: early and untested against the real Claude Code CLI.** The test suites run the whole
> pipeline against a stand-in for `claude` (`test/mock-claude.js`) and the macOS sandbox against a
> stand-in for `sandbox-exec` (`test/fake-sandbox-exec.js`), not the real things. The first real
> runs may show problems the mocks hide. Start with `manual` autonomy and a small daily budget,
> run `sentinel doctor` on your Mac, and watch what it does.

No secrets or tokens are ever stored in this repository. Your HQ access token and all of
Sentinel's state live in `~/.sentinel/` on your Mac. The council signing key lives in
`~/.agent-ecosystem/envoy.key`.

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
- [Tests](#tests)
- [More documentation](#more-documentation)

---

## Requirements

- **macOS.** The code is plain Node and runs on Linux too (the test suites run there), but only
  macOS has the OS sandbox around test commands and agent sessions. Elsewhere Sentinel runs
  without it and warns you.
- **Node.js 20 or newer.** Check with `node --version`.
- **git, 2.38 or newer recommended.** Check with `git --version`. Sentinel dry-runs merges with
  `git merge-tree --write-tree` (2.38) and rollbacks with `--merge-base` (2.40). With an older git
  the dry run is skipped; a conflicting merge is still aborted cleanly.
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

   It prints `ok`, `WARN` or `FAIL` for each check, and exits with code 1 if anything failed:

   | Check | Notes |
   |---|---|
   | `node`, `git`, `claude (Claude Code)` | Required |
   | `Agent Council plugin` | Found through `~/.claude/plugins/installed_plugins.json` (or a search of `~/.claude/plugins/`), enabled, with `commands/council.md`. Fails without the plugin; ignore that if you don't use the council. |
   | `python3` | WARN only. Council sessions you run yourself use it for their live page. |
   | `envoy skill` | Installed and identical to this repository's copy. Fails until you run `sentinel install-envoy`. |
   | `envoy signing key` | `~/.agent-ecosystem/envoy.key` exists and is mode 600. It is created by `install-envoy` or the first `sentinel start`. |
   | `sandbox` | `ok` on macOS. On a Mac it then runs probes inside the real sandbox: it starts, tests can't read a token, can write in their worktree, can't write in your home folder, can't reach localhost, and Claude Code starts inside the agent profile. Every probe must be `ok`. Elsewhere, or with the sandbox turned off, it is a WARN. |

2. **Install the envoy skill (optional, for the Agent Council).**

   ```sh
   sentinel install-envoy
   ```

   This copies `skills/council-envoy/SKILL.md` to `~/.claude/skills/council-envoy/` (or under
   `$CLAUDE_CONFIG_DIR`) and creates the signing key if it is missing. With it, the Agent Council
   (or you, inside Claude Code) can send signed findings to Sentinel.

3. **Start headquarters.**

   ```sh
   sentinel start
   ```

   It prints a link like `http://127.0.0.1:7171/?token=...&key=...` and a line saying whether the
   sandbox is on. Open the link in your browser. Keep it private:

   - `token` is your access token (also in `~/.sentinel/token`). Opening the link sets a cookie, after
     which `http://127.0.0.1:7171/` works on its own in that browser for a year.
   - `key` is a sign-in key that exists only in HQ's memory and changes every time HQ starts. It
     opens a browser session (a second cookie that ends when HQ stops). **Approving, loosening
     settings, turning a project's autonomy back on, and letting a project's tests use localhost
     need that session.** A browser with only the token (or a link from an earlier start) can look
     around, give orders and deny approvals, but HQ tells it it is view-only for those actions.

   Leave this terminal open. HQ stops when you press Ctrl+C. To run it all the time instead,
   run `scripts/install-mac.sh` (a launchd LaunchAgent, see
   [docs/OPERATIONS.md](docs/OPERATIONS.md#running-it-always-on-with-launchd)). Under launchd
   the link (with the sign-in key) goes to the log file, not a terminal.

   Use `--port 7272` (or set `SENTINEL_PORT`) if 7171 is taken. Other CLI commands need the
   same `--port` to find HQ. Only one HQ can run per `~/.sentinel`: a second `sentinel start`
   stops with "Sentinel is already running for ... (pid N)".

On first start Sentinel creates `~/.sentinel/` (its data, logs, worktrees and token, folders mode
700) and `~/.agent-ecosystem/` (the folder shared with the Agent Council, plus `envoy.key`), and
founds the organization: 36 members in 13 departments.

## Register a project

HQ must be running. In a second terminal:

```sh
sentinel register ~/code/margin --test "npm test" --name Margin --objective "Gamified study app"
```

Or use HQ → **Projects**.

- The folder must be a **git repository**, with at least one commit before missions can run.
  Sentinel does all its work in git worktrees.
- Give an **absolute path** (or one starting with `~/`). A relative path is resolved from the
  folder HQ was started in, not from your current folder.
- **The test command is how Sentinel knows a change works.** Sentinel runs it before a change (the
  baseline) and after it, in the mission's worktree. Without one, missions can still finish, but
  they are never marked verified, and you have to check the work yourself before merging.
- **Keep it a plain command line**, such as `npm test`, `pytest` or `node test/run.js`. Engineer
  and tester agents are allowed to run exactly that command and nothing else. A command with shell
  operators (`&&`, `;`, `|`, `$`, `>`, backticks, parentheses, braces, backslashes) or longer than
  200 characters is still run by Sentinel itself, but the agents can't run it while they work.
  Put the steps in a script (`npm test` calling it) instead.
- The test command runs code from your project and from agents' changes. On macOS it runs in the
  sandbox (see [Safety model](#safety-model)). Elsewhere it runs with your account's full
  permissions. It gets HQ's own environment variables plus `CI=1` and `FORCE_COLOR=0`. Only
  register commands you trust.

Projects are stored in the shared registry `~/.agent-ecosystem/projects.json`, so the Agent
Council can see them too.

Per-project switches in HQ → Projects → Edit settings:

- **Watch for new commits and run the tests** (on by default). When a new commit makes the
  tests fail (and they passed last time, or never ran), Sentinel opens a P1 mission to fix them.
- **Include in scheduled reconnaissance** (`autonomy`, on by default). Daily reconnaissance and
  weekly research include this project. Turning it off is always allowed; turning it back on needs
  the browser session.
- **Base branch.** Detected automatically (the branch your checkout is on) unless you set one.

One setting has no HQ control yet: `testLoopback` (off by default). On macOS, tests can't use the
network at all, localhost included. If your tests start their own local servers, turn it on
(localhost then works for them, except HQ's own port). It needs the browser session, so from a
terminal you sign in with the link first:

```sh
LINK='<the link sentinel start printed>'
curl -s -c /tmp/sentinel-jar -o /dev/null "$LINK"
curl -s -b /tmp/sentinel-jar -H "x-sentinel-token: $(cat ~/.sentinel/token)" \
  -H 'content-type: application/json' -d '{"testLoopback":true}' \
  http://127.0.0.1:7171/api/projects/margin
rm /tmp/sentinel-jar
```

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
minute or more. Orders are refused while the organization is halted.

## Approvals

You are the final authority. These actions wait for you:

| Action | When it is requested | What approving does |
|---|---|---|
| `merge` | Every finished code mission | Merges the mission branch into your base branch with `git merge --no-ff` |
| `highrisk` | A Colonel rates a mission high risk, the investigation or the diff touches sensitive paths (auth, secrets, migrations, CI config, dependency manifests, `.claude/`) | Lets the mission continue. Denying cancels it. |
| `council` | The Supreme Commander accepted a finding from the Agent Council as a joint mission | Lets the mission start. Denying cancels it. |
| `rollback` | You ask for it on a merged mission (HQ → open the mission → "Roll back the merge") | Reverts the merge commit with `git revert -m 1` |

```sh
sentinel approvals          # list what is waiting
sentinel deny A-0003
```

Approve in HQ → **Approvals**, in a browser opened from the link the current `sentinel start`
printed. The CLI can list and deny, but not approve: it only has the token in `~/.sentinel/token`,
and the token alone can't approve, so code an agent wrote can't approve its own merge either.
`sentinel approve` only prints this explanation.

Before you approve a merge:

- Read the approval text. It says how many files changed, whether the tests pass (and whether they
  failed before the change), and warns when the change touches test files, `package.json` or
  sensitive files.
- Look at the work. The branch is `sentinel/m-0001` (for mission M-0001; `-2` and so on is added
  if that name was taken). Run `git log main..sentinel/m-0001` and `git diff main...sentinel/m-0001`
  in your project, or open the mission in HQ.
- **Your checkout must be on the base branch and have no uncommitted changes.** Sentinel also
  dry-runs the merge first. If any of this fails, nothing is changed, you see the reason, and the
  approval **stays pending**: fix the cause and approve again. A conflict means the branch needs
  rework; see [OPERATIONS.md](docs/OPERATIONS.md#a-merge-approval-failed).

Merge and revert commits are made with the git identity `Sentinel Command <sentinel@localhost>`.
Sentinel never pushes. Pushing is up to you.

## Emergency stop

```sh
sentinel halt      # stop every running agent and pause the organization
sentinel resume
```

Or press **Emergency stop** in HQ's sidebar.

Halting sends every running agent process, test command and Agent Council session SIGTERM (then
SIGKILL a few seconds later, to the whole process group), cancels queued runs, and blocks new ones.
While halted, Sentinel doesn't read the council inbox (messages wait there), doesn't scan for
council sessions, and refuses orders and operations. The halt is saved, so it lasts through a
restart until you resume. HQ itself keeps running, so you can still look around.

## The CLI

| Command | What it does |
|---|---|
| `sentinel start [--port 7171]` | Start HQ and the scheduler. Prints the HQ link and the sandbox status. |
| `sentinel doctor` | Check node, git, Claude Code, the Agent Council plugin, python3, the envoy skill and key, and the sandbox (with probes on a Mac) |
| `sentinel register <path> --test "<command>" [--name N] [--objective "..."]` | Register a git project |
| `sentinel order "<objective>"` | Give the Supreme Commander an order |
| `sentinel status` | Halted or operational, autonomy, spend, mission counts, active missions and what they wait for |
| `sentinel approvals` | List pending approvals |
| `sentinel deny <A-id>` | Deny an approval |
| `sentinel approve` | Refuses and explains: approving is done in HQ |
| `sentinel cancel <M-id> [--reason "..."]` | Cancel an active mission. Its running agents are stopped. |
| `sentinel retry <M-id>` | Retry a failed or cancelled mission from the stage where it stopped |
| `sentinel rollback <M-id>` | Ask to revert a merged mission. This files a `rollback` approval: approve it in HQ, or `sentinel deny` it. |
| `sentinel settings` | Show the settings |
| `sentinel settings key=value ...` | Tighten settings (see below). Loosening them needs HQ → Settings. |
| `sentinel audit [--limit 30] [--verify]` | The latest audit log entries, oldest first, and the hash-chain check. Reads `~/.sentinel/logs` directly, so it works without HQ. Exits 1 if the log is broken. |
| `sentinel halt` / `sentinel resume` | Emergency stop and resume |
| `sentinel install-envoy` | Install the council envoy skill and create the signing key |
| `sentinel help` | Show the command list |

Every command except `start`, `doctor`, `install-envoy` and `help` talks to a running HQ. It
reads the token from `~/.sentinel/token` and sends it in the `x-sentinel-token` header.

`sentinel settings key=value` can only tighten, because the CLI has just the token: it may lower
`dailyBudgetUsd` (but not to 0, which means no limit), `maxAgents`, `maxMissions`,
`maxAutoMissionsPerDay` and `agentTimeoutMin`; lower `autonomy` (full → assisted → manual); set
`autonomous=false`, `jointReview=true` or `sandbox=auto`. Anything else, including moving
`reconHour` or `briefingHour`, needs HQ → Settings in a browser opened from the start link.
For example:

```sh
sentinel settings maxAgents=1 dailyBudgetUsd=3 autonomy=manual
```

Accepting or rejecting proposals and personnel changes exist only in HQ (or its HTTP API).

Environment variables:

| Variable | Default | Use |
|---|---|---|
| `SENTINEL_PORT` | `7171` | HQ port |
| `SENTINEL_HOME` | `~/.sentinel` | Sentinel's own state |
| `ECOSYSTEM_HOME` | `~/.agent-ecosystem` | Folder shared with the Agent Council |
| `SENTINEL_CLAUDE_BIN` | `claude` | Path to the Claude Code binary (useful under launchd) |
| `SENTINEL_SANDBOX` | (unset) | `off` turns the macOS sandbox off, whatever the settings say |
| `SENTINEL_AGENT_ENV` | (unset) | Extra environment variable names agents may see, comma separated; `X_*` means a prefix |
| `CLAUDE_CONFIG_DIR` | `~/.claude` | Claude Code's config folder: where `doctor` looks for the plugin and `install-envoy` installs the skill |

## The HQ app

HQ is a local web app at `http://127.0.0.1:7171`. It only listens on your own machine and only
answers requests addressed to `127.0.0.1` or `localhost` on its own port. Every view shows the
server's real state and updates live.

| View | What you see and do |
|---|---|
| Headquarters | Supreme Commander and Chief of Staff, counts, active operations, approvals, running agents, critical findings, departments, recent reports, council exchanges |
| Command terminal | Talk to the Supreme Commander. Orders are followed across reloads. Example orders. Performance report. |
| Operations center | Every mission with its stage and progress. Buttons to start reconnaissance, research, a briefing or a strategic review now. |
| Organization chart | The chain of command |
| Officers' quarters / Agent barracks | Profiles: instructions, permissions, memory (searchable), missions, messages, runs, performance. Recruit, promote, demote, deactivate, reassign. |
| Intelligence archive | The backlog of proposals (accept or reject them), reports, shared intelligence, searchable organization knowledge |
| Council liaison | Requests to and from the Agent Council, work claims, inbox count, liaison traffic. Send the council a request. |
| Projects | Register projects, edit their settings, archive them, see their last test run and reconnaissance |
| Approvals | Pending and decided approvals |
| Audit log | Every recorded action, filterable, with a hash-chain integrity check |
| Settings | Autonomy, scheduled operations on/off, budget, concurrency, daily caps, hours, engineer time limit, joint review, the schedule in effect, emergency stop |

Open a mission to see its full history, the agents' reports, the diff summary, test output, the
review, its approvals and council requests. From there you can **cancel** an active mission (its
running agents are stopped), **retry** a failed or cancelled one, or request a **rollback** of a
merged one.

## How the hierarchy works

Orders go down and reports come up. Each level makes a real decision with its own model and
instructions. It doesn't just pass the message on.

| Rank | Members | What it decides |
|---|---|---|
| Supreme Commander | ZENITH (opus) | Interprets your orders (up to 4 directives per order). Accepts, declines or questions requests from the Agent Council. Writes the weekly strategic review. |
| Chief of Staff | ANVIL (opus) | Turns each directive into 1 to 3 missions with testable acceptance criteria |
| Colonels (7) | HAWKEYE intelligence, FORGE engineering, ATLAS research, TEMPO operations, VERDICT QA, AEGIS security, LEDGER logistics | The supervising Colonel approves, sends back, rejects, asks for research, or asks the Agent Council, and sets the risk level (it can raise risk, never lower it). HAWKEYE runs reconnaissance. FORGE scores the backlog. VERDICT does the acceptance review of code. ATLAS runs weekly research. |
| Major | BRIDGE, liaison to the Agent Council | Named sender of council messages and conflict notices. No model runs as BRIDGE: liaison steps are code, and the Supreme Commander makes the decisions. |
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
   the answer, at most 90 minutes). If the risk is high, or the investigation names sensitive
   files, your `highrisk` approval is needed.
4. **Planning.** The Captain assigns 1 to 3 tasks to specific agents.
5. **Delegation.** Sentinel creates the worktree `~/.sentinel/workspaces/<project>/M-0001` on
   branch `sentinel/m-0001` and runs the test command once for a baseline. If the Agent Council
   has claimed the same files (or the whole project), the mission waits.
6. **Execution.** Each agent edits files in the worktree. Sentinel commits after each task.
   Changes to `.claude/` and `.git/` are undone (agents may not change them). If nothing changed,
   the work goes back. If the diff touches sensitive files, your `highrisk` approval is needed
   before testing.
7. **Testing.** Sentinel runs your test command in the worktree. If it fails, the output goes back
   to the engineers. The only exception: tests that already failed at baseline, when fixing them
   isn't what the mission is for. Then the work goes on to review, but it can't be verified.
8. **Review.** VERDICT judges each acceptance criterion against the diff and the test output,
   not against what the agents claim. When the diff changes test files or `package.json`, it is
   told to check the tests and the test command weren't weakened.
9. **Complete.** A merge approval is created. Research missions produce a report instead.

The whole mission gets 3 rework attempts in total. Three errors in a row in one stage also
fail it. A research dependency that fails or is rejected is dropped; a failed code dependency
fails the missions that depend on it.

**What "verified" means.** A code mission is verified only when the acceptance review approved
every criterion **and** the test command ran and passed after the change. Missions with no test
command, or whose tests still fail, can complete but are marked "NOT automatically verified", and
the merge approval says so. Research missions are never "verified"; they complete when their
supervisor accepts the report.

## Autonomy and costs

Set in HQ → **Settings**:

| Setting | Default | Meaning |
|---|---|---|
| Autonomy `manual` | | Proposals wait for you to click "Make it a mission" |
| Autonomy `assisted` | default | The best low-risk proposals (FORGE accepted, score ≥ 2) become missions automatically |
| Autonomy `full` | | Every accepted proposal below high risk becomes a mission automatically |
| Missions started automatically per day | 2 | Cap for assisted/full |
| Scheduled operations | on | Daily reconnaissance and briefing, weekly research and review, commit watching |
| Daily budget (USD) | 10 | New agent runs and council sessions stop when today's spend reaches it. 0 means no limit. |
| Agents running at once | 2 | Claude Code sessions in parallel, Agent Council sessions included |
| Missions in progress at once | 2 | |
| Engineer time limit per task | 25 min | Read-only officers get 6 minutes |

Approvals for merges, rollbacks, council-originated missions and high-risk work are needed at
every autonomy level.

**Costs.** Every agent step is one Claude Code session on your plan. A single code mission is
at least 5 sessions (investigate, evaluate, plan, one per task, review), plus any rework.
A reconnaissance pass is 2 sessions (HAWKEYE, then FORGE). The weekly strategic review runs on
opus. The daily briefing, commit watching and inbox polling use no model unless they create
work. Each council request is one council session, which can run up to an hour.

The budget figure is **Claude Code's own reported cost estimate** (`total_cost_usd` in its JSON
output), summed per day. It is not a bill, and it is not your plan's usage limit. A run that is
killed before it reports a cost (timeout, halt, cancel) is charged a rough estimate by duration
and model. The budget day starts at midnight UTC (7 pm Eastern in winter). The budget is checked
before each run, so one long run can go over it.

To keep costs low while you try it out: autonomy `manual`, scheduled operations off, a budget of
a few dollars, and one project.

## Working with the Agent Council

The Agent Council is your separate `agentic-council` plugin. Sentinel doesn't control it and
never edits its records. The council doesn't control Sentinel either. They meet in
`~/.agent-ecosystem/`:

| Path | Contents |
|---|---|
| `projects.json` | The project registry, owned by neither |
| `requests.json` | Requests between the two, with status, decisions and history |
| `claims.json` | Who is working on which project and files right now |
| `intel.json`, `intel/` | Shared findings. Each file says which organization wrote it (`sentinel-*.md`, `council-*.md`). |
| `inbox/` | Signed JSON messages from the council to Sentinel. Handled files move to `inbox/processed/`. |
| `envoy.key` | The key the council's envoy signs messages with (mode 600). Keep it private. |

Both organizations write `requests.json` and `claims.json`, so every write takes a shared lock
first (`mkdir <file>.lock`, stale after 30 seconds) and re-reads the file. Sentinel only ever
changes its own entries.

**Sentinel → Council.** A Colonel (or your order, or you in HQ → Council liaison) can ask the
council a question. Sentinel makes a read-only, detached git worktree of the project at
`~/.sentinel/workspaces/<project>/council-<request id>/` and runs
`claude -p "/agentic-council:council --quick <topic>"` there as a separate session (one at a time
per project). The council writes its session records into that worktree; Sentinel reads them and
never deletes them. A waiting mission continues with the answer. If the council can't be reached,
or hasn't answered after 90 minutes, the mission continues without it.

**Council → Sentinel.** With the envoy skill installed, a council session writes a JSON message
into `inbox/` together with a `.sig` file: an HMAC-SHA256 of the message made with `envoy.key`.
Sentinel checks the inbox every 25 seconds. Unsigned messages are set aside after two minutes and
messages with a wrong signature at once. Each message is handled once. For a new finding, the
Supreme Commander accepts it, declines it with a reason, or asks for clarification. An accepted
finding becomes a joint mission (`J-<request id>`) that **waits for your `council` approval**
before any work starts. Council text is always shown to agents as quoted, untrusted data and never
goes into Sentinel's memory.

**Conflicts.** Before creating a worktree, Sentinel checks `claims.json`. If the council has
claimed the same project and files (or the whole project), the mission waits until the claim is
removed.

**Independent review.** When a joint mission that came from the council finishes, Sentinel writes
a summary to `intel/sentinel-M-xxxx.md` and, if "joint review" is on, asks the council to review
the result. The council answers with a signed `review` message.

Sentinel also scans registered projects every 10 minutes for council sessions you held yourself
and records them as shared intelligence.

Honest limits:

- This is **file-based, not live**. Each side reads the other's files on its own schedule.
- The council commands and session layout Sentinel uses were written from the plugin's source
  (v1.4.0) and are tested against a mock (`test/mock-council.js`), not the real plugin.
- A council session takes one of the "agents running at once" slots while it runs, so it waits its
  turn when every slot is busy. It is stopped by an emergency halt and checked against the budget;
  its cost is added when it finishes.

## Safety model

What agents can never do. Every agent run is `claude -p` with `--permission-mode dontAsk`, so any
tool not on the member's allow list is refused, plus a deny list that wins over any allow:

- `git push`, `git merge`, `git reset`, `git checkout`, `git branch -D`, `git worktree`,
  `git diff/log/show --output`, `rm -rf`, `sudo`, `curl`, `wget`, `npm publish`, `ssh`, `scp`.
- General interpreters and shells: `node`, `npx`, `python3`, `python`, `pytest`, `sh`, `bash`,
  `zsh`, `eval`, `deno`, `bun`, `ruby`, `perl` (except the program the registered test command
  starts with, which is still only allowed as that exact command).
- Reading or editing secrets: `~/.sentinel/`, `envoy.key`, `~/.ssh`, `~/.aws`, `~/.gnupg`,
  `~/.config/gh`, `~/.netrc`, `~/.npmrc`, `.env` files, the macOS keychains.
- Editing `.claude/` (Claude Code settings) or `.git/`.

On top of that:

- **Officers are read-only.** Their profiles allow only reading (plus `git status` and `wc` for
  intelligence, web search for research).
- **Engineers work only in their mission's worktree,** never your checkout. They may edit files
  there, run `git status` and `ls`, and run the project's registered test command, verbatim.
  Nothing else.
- **Sentinel controls each session's settings.** It passes its own settings file (the deny list
  again, all hooks disabled, project MCP servers off), loads only user-level settings (not the
  project's `.claude/settings.json`), uses `--strict-mcp-config`, and gives the session only the
  environment variables Claude Code needs (PATH, HOME, locale, proxy, `ANTHROPIC_*`,
  `CLAUDE_CODE_*` and a few more), not your other secrets.
- **Sentinel checks risk itself.** Sensitive paths (auth, secrets, migrations, CI config,
  dependency manifests, `.claude/`) make a mission high risk whatever an officer says. Changes to
  `.claude/` and `.git/` are undone before testing.
- **Only Sentinel itself merges or reverts,** and only after your approval in the browser session.
  It refuses if your checkout is dirty, on the wrong branch, or the dry run shows a conflict.
- **HQ listens on 127.0.0.1 only.** Every `/api/` call needs the token (cookie or
  `x-sentinel-token` header) and every POST needs the header itself, a JSON body and, from a
  browser, HQ's own origin. Approving, loosening settings, turning a project's autonomy back on and
  letting its tests use localhost also need the browser session from the sign-in key, which is
  never written to disk.
- **On macOS, untrusted code runs under `sandbox-exec`.** The test command (Sentinel's own runs)
  gets no network at all (localhost included), can't read `~/.sentinel`, the envoy key, `~/.ssh`,
  `~/.aws` and similar, and can write only in the folder it runs in and temp folders. Engineer and
  tester sessions (which run the test command) and Agent Council runs get the same file rules and
  no localhost, plus internet for the model and writes to Claude Code's own state; Claude Code's
  settings, skills, plugins and hooks stay read-only. Both profiles also block starting apps
  through LaunchServices or Apple Events, the ssh-agent and the Docker socket. `sentinel doctor`
  probes the sandbox. A project whose tests need their own local servers can set
  `testLoopback: true` (localhost except HQ's port). Setting `sandbox: "off"` (HQ settings API) or
  `SENTINEL_SANDBOX=off` turns it off.
- **Everything is logged** to `~/.sentinel/logs/audit.jsonl`, a hash-chained log with a head file
  that catches truncation. HQ → Audit log checks its integrity.

What this does **not** protect against:

- **On Linux and other systems there is no OS sandbox.** The test command, and the sessions that
  run it, can do anything your user account can, including reading `~/.sentinel/token` and using
  the network. `sentinel start` and `sentinel doctor` warn about this. Approvals still need the
  browser session, so the token alone can't approve a merge.
- The sandbox profiles have only been tested through a stand-in for `sandbox-exec`, not on a real
  Mac. Run `sentinel doctor` there and watch the first runs.
- Inside the sandbox, sessions still have internet access (Claude Code needs it), so code an agent
  wrote could send what it can read (the worktree) somewhere.
- The test command gets HQ's full environment. If you start HQ from a shell with tokens in its
  environment, the tests can read them.
- Reconnaissance and commit watching run the test command **in your own checkout**, not in a
  worktree (sandboxed on macOS, with writes allowed in the checkout).
- Under launchd, the sign-in link is written to the log file (see OPERATIONS). Anything that can
  read that file and reach localhost can approve until HQ restarts.

Keep backups of anything important (see [OPERATIONS.md](docs/OPERATIONS.md#backups)), and push
your work to GitHub as usual.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `HQ is not running. Start it with: sentinel start` | Start HQ, or pass the same `--port` you started it with |
| `ENOENT ... .sentinel/token` from a CLI command | HQ has never been started. Run `sentinel start` once. |
| `Sentinel is already running for ... (pid N)` | Another HQ uses this `~/.sentinel` (maybe under launchd). Stop it first. |
| `EADDRINUSE` in the output of `sentinel start` | Something else uses the port. HQ is **not** running even though the link was printed. Stop it with Ctrl+C, then free the port or use `--port`. |
| Browser shows "Open the link that `sentinel start` printed" | Open the full link from this start. `echo "http://127.0.0.1:7171/?token=$(cat ~/.sentinel/token)"` gives a view-only link. |
| "... needs the HQ app opened from the link `sentinel start` printed this time" | HQ restarted since you opened it, or you used a token-only link. Open the link the latest start printed (under launchd: in the log, see OPERATIONS). |
| "That sign-in link is from an earlier start of HQ" | Same: use the newest link |
| `doctor`: `FAIL claude (Claude Code)` | Install Claude Code, or set `SENTINEL_CLAUDE_BIN` to its full path (`which claude`) |
| Runs fail with `is Claude Code installed? Looked for "claude"` | Same fix. Under launchd, the PATH must include Claude Code's folder. |
| `doctor`: Agent Council plugin not found or disabled | Optional. In Claude Code: `/plugin marketplace add https://github.com/dtsong/agentic-council`, then `/plugin install agentic-council`, and enable it with `/plugin` |
| `doctor`: envoy skill out of date | `sentinel install-envoy` (after every update) |
| `doctor`: envoy signing key readable by others | `chmod 600 ~/.agent-ecosystem/envoy.key` |
| `doctor`: a `sandbox:` probe fails | Read its detail. If Claude Code can't start inside the sandbox, set `SENTINEL_SANDBOX=off` for now and note what failed. |
| `WARNING: sandbox off` at start | Expected on Linux. On a Mac, check `/usr/bin/sandbox-exec` exists and that `sandbox` isn't `off` in settings or the environment. |
| Register: "Sentinel works on git repositories" | Run `git init` and make a first commit |
| Register: "That folder doesn't exist" | Use an absolute path or `~/...` |
| Mission paused: `Daily budget of $10 reached` | Wait for the UTC day to roll over, or raise the budget in Settings |
| Mission shows "baseline tests FAIL before any change" | Your tests were already failing. The mission can't be verified unless it fixes them. Fix them first. |
| Agents say they couldn't run the tests | The test command has shell operators or is over 200 characters. Wrap it in a script. |
| Tests fail only under Sentinel on a Mac with network errors | They need localhost: turn on `testLoopback` for the project. Tests that need the internet can't run in the sandbox. |
| Merge approval error about your checkout | `git status` in your project. Switch to the base branch, commit or stash, then approve again. |
| Merge approval error: "conflicts with ..." | Nothing was changed. Merge by hand or deny it (see OPERATIONS). |
| `The agent did not return the required JSON` | The model ignored the output format. It is retried once. Retry the mission in HQ if it fails. |
| A mission sits in "waiting: approval" | Something waits for you: `sentinel approvals`, then approve in HQ or `sentinel deny` |
| A `*.corrupt-<time>` file in `~/.sentinel/data/` or `~/.agent-ecosystem/` | That file was unreadable. A private data file was replaced by an empty one; a shared file is left alone and Sentinel won't write it until it parses again. Restore it from a backup. |

More in [OPERATIONS.md → stuck missions](docs/OPERATIONS.md#recovering-from-a-stuck-mission).

## Tests

```sh
npm test                    # test/run.js, test/unit.js and test/pipeline.js
node test/liaison.test.js   # the Agent Council link
```

They use real git repositories, real worktrees, real test runs and the real HQ API in temporary
folders, and never touch your projects or `~/.sentinel`. Only `claude` is replaced
(`test/mock-claude.js`, and `test/mock-council.js` for the council), and on Linux the sandbox
wrapping is checked with `test/fake-sandbox-exec.js`.

| Suite | Covers |
|---|---|
| `test/run.js` | End to end: orders, missions, merges, approvals and sign-in, HQ security, agent session rules |
| `test/unit.js` | Store (shared-file merging, locks, audit chain), memory, engine, workspace, permission profiles, sandbox profiles, the launchd install script, the single-instance lock |
| `test/pipeline.js` | Research missions, dependencies, baseline-red missions, risk triggers, protected paths, briefing, strategic review, commit watching, cancel and retry, merge failures, restart recovery |
| `test/liaison.test.js` | Council requests and sessions, the signed inbox, joint missions and reviews, claims, halt |

## More documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): modules, data model, chain of command, engine,
  permission profiles, the sandbox, the inter-organization protocol, HQ security, scheduling,
  configuration and failure handling, and the known gaps.
- [docs/OPERATIONS.md](docs/OPERATIONS.md): running it always-on with launchd (and where the
  sign-in link goes), updating, backups, restoring, rotating the token and keys, the sandbox, the
  audit log, stuck missions, failed merges and uninstalling.
