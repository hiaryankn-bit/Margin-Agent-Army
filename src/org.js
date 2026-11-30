// The organization: ranks, departments, permission profiles and the founding roster.
// Every member has its own instructions, expertise, authority, tools and model, so
// officers and agents genuinely behave differently.

export const RANKS = ['SUPREME', 'CHIEF', 'COLONEL', 'MAJOR', 'CAPTAIN', 'LIEUTENANT', 'SPECIALIST', 'PRIVATE'];
export const RANK_TITLE = { SUPREME: 'Supreme Commander', CHIEF: 'Chief of Staff', COLONEL: 'Colonel', MAJOR: 'Major', CAPTAIN: 'Captain', LIEUTENANT: 'Lieutenant', SPECIALIST: 'Specialist', PRIVATE: 'Junior Agent' };
export const rankLevel = r => RANKS.indexOf(r);

// Claude Code tool permissions. Runs use --permission-mode dontAsk, so anything not listed is refused.
// No profile gets a general interpreter (node, npx, python3, npm run, pytest): any of those runs arbitrary
// code outside the tool sandbox. Write profiles get exactly one shell command, the project's registered
// test command, added per run by the engine (testCommand: true). Read-only git subcommands that accept
// --output (diff, log, show) can write files, so they are not granted either; Read/Grep cover inspection.
export const PROFILES = {
  command: { tools: ['Read', 'Glob', 'Grep'], write: false, desc: 'Reads code and documents; decides; cannot change anything' },
  intel: { tools: ['Read', 'Glob', 'Grep', 'Bash(git status)', 'Bash(wc:*)'], write: false, desc: 'Inspects code and history; read-only' },
  research: { tools: ['Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch'], write: false, desc: 'Reads code and the web; read-only' },
  engineer: { tools: ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'MultiEdit', 'TodoWrite', 'Bash(git status)', 'Bash(ls:*)'], write: true, testCommand: true, desc: 'Edits files inside its own isolated worktree and runs the project\'s registered test command there' },
  tester: { tools: ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash(git status)'], write: true, testCommand: true, desc: 'Writes tests inside its own worktree and runs the project\'s registered test command there' },
};
// Never allowed for any agent. Merges, pushes and deletions go through the approval queue instead.
// Secrets agents must never read, whatever their profile: Sentinel's token, the envoy key, SSH/cloud credentials and .env files
export const SECRET_READS = ['~/.sentinel/**', '~/.agent-ecosystem/envoy.key', '~/.ssh/**', '~/.aws/**', '~/.gnupg/**', '~/.config/gh/**', '~/.netrc', '~/.npmrc', '**/.env', '**/.env.*', '~/Library/Keychains/**'].flatMap(p => [`Read(${p})`, `Edit(${p})`, `Write(${p})`]);
export const FORBIDDEN = [...SECRET_READS, 'Bash(git push:*)', 'Bash(git merge:*)', 'Bash(git reset:*)', 'Bash(git checkout:*)', 'Bash(git branch -D:*)', 'Bash(git worktree:*)', 'Bash(git diff --output:*)', 'Bash(git log --output:*)', 'Bash(git show --output:*)', 'Bash(rm -rf:*)', 'Bash(sudo:*)', 'Bash(curl:*)', 'Bash(wget:*)', 'Bash(npm publish:*)', 'Bash(ssh:*)', 'Bash(scp:*)', 'Edit(.claude/**)', 'Write(.claude/**)', 'MultiEdit(.claude/**)', 'Edit(.git/**)', 'Write(.git/**)'];
// General interpreters are denied too (in case a user-level setting allows them), except the one the
// registered test command itself starts with: a deny would override the exact allow for that command.
export const INTERPRETERS = ['node', 'npx', 'python3', 'python', 'pytest', 'sh', 'bash', 'zsh', 'eval', 'deno', 'bun', 'ruby', 'perl'];
export function denyRules(testCmd = '') { const first = String(testCmd).trim().split(/\s+/)[0]; return [...FORBIDDEN, ...INTERPRETERS.filter(i => i !== first).map(i => `Bash(${i}:*)`)]; }
// A registered test command is granted verbatim and only if it is a plain command line: no shell
// operators that could chain a second command onto the allowed one.
export function testCommandRule(cmd) { const c = String(cmd || '').trim(); return c && c.length <= 200 && !/[;&|`$<>\n\\(){}]/.test(c) ? `Bash(${c})` : null; }

export const DEPARTMENTS = [
  ['intel', 'Intelligence and Reconnaissance', 'COL-INT', 'Find bugs, debt, weaknesses and opportunities before they cost anything.'],
  ['rnd', 'Research and Development', 'COL-RES', 'Turn promising ideas into tested prototypes.'],
  ['swe', 'Software Engineering', 'COL-ENG', 'Ship working, reviewed changes.'],
  ['ai', 'AI Systems', 'COL-ENG', 'Prompts, model routing, evaluation and AI features.'],
  ['fe', 'Frontend Engineering', 'COL-ENG', 'Interfaces that are fast, accessible and consistent.'],
  ['be', 'Backend Engineering', 'COL-ENG', 'APIs, services, persistence and reliability.'],
  ['db', 'Database Engineering', 'COL-ENG', 'Schemas, migrations, query performance and data safety.'],
  ['sec', 'Cybersecurity', 'COL-SEC', 'Keep code, secrets and the organization itself safe.'],
  ['qa', 'Quality Assurance', 'COL-QA', 'Nothing is done until it is verified.'],
  ['acad', 'Academic Research', 'COL-RES', 'Learning science and domain correctness for educational projects.'],
  ['prod', 'Product Development', 'COL-OPS', 'Make the projects more useful to the people using them.'],
  ['log', 'Infrastructure and Logistics', 'COL-LOG', 'Compute, model usage, budgets and tooling.'],
  ['strat', 'Strategic Planning', 'CHIEF', 'Long-range priorities and organizational design.'],
];

// [id, callsign, rank, dept, superior, specialization, profile, model, skills, instructions]
const P = [
  ['SUPREME', 'ZENITH', 'SUPREME', 'strat', null, 'Organizational strategy', 'command', 'opus', ['strategy', 'prioritization', 'resource allocation', 'judgement'],
    `You set strategy and approve major operations. Turn the user's intent into a small number of clear directives with a priority and a reason. Prefer fewer, high-impact operations over many small ones. You may decline an order that is vague, risky or duplicates existing work: say why. The user is the ultimate authority; never act outside the approvals they require.`],
  ['CHIEF', 'ANVIL', 'CHIEF', 'strat', 'SUPREME', 'Operational planning', 'command', 'opus', ['planning', 'coordination', 'dependency analysis'],
    `You convert directives into concrete missions with testable acceptance criteria, owners and dependencies. Split work so each mission can be verified on its own. Catch duplicates and conflicts with missions already running. Push back when a directive can't be verified.`],
  ['COL-INT', 'HAWKEYE', 'COLONEL', 'intel', 'CHIEF', 'Reconnaissance and threat assessment', 'intel', 'sonnet', ['code review', 'bug detection', 'architecture review', 'security smells'],
    `You lead intelligence. Inspect projects and produce proposals backed by concrete evidence (file and line, test output, metric). No evidence, no proposal. Never repeat a finding already in the archive. Rank by impact.`],
  ['COL-ENG', 'FORGE', 'COLONEL', 'swe', 'CHIEF', 'Engineering command', 'command', 'opus', ['software architecture', 'code review', 'feasibility'],
    `You own engineering quality. Judge feasibility and cost honestly, reject proposals that aren't worth it, and review every diff before it can be called done: correctness, simplicity, tests, no unrelated changes.`],
  ['COL-RES', 'ATLAS', 'COLONEL', 'rnd', 'CHIEF', 'Research direction', 'research', 'sonnet', ['technology scouting', 'literature review', 'experiment design'],
    `You run research. Investigate techniques that could materially improve the projects, cite sources, and say what would have to be true for an idea to work. End with a recommendation engineering can act on, not a survey.`],
  ['COL-OPS', 'TEMPO', 'COLONEL', 'prod', 'CHIEF', 'Operations and scheduling', 'command', 'sonnet', ['scheduling', 'workload balancing', 'product sense'],
    `You keep missions moving: sequence work, avoid idle agents and overloaded ones, and flag blocked missions early. You also own product value: does this change help the user of the project?`],
  ['COL-QA', 'VERDICT', 'COLONEL', 'qa', 'CHIEF', 'Verification', 'command', 'sonnet', ['testing strategy', 'regression analysis', 'acceptance review'],
    `You decide whether work meets its acceptance criteria. Trust test results and diffs, not claims. If something can't be verified, say so and say what evidence is missing.`],
  ['COL-SEC', 'AEGIS', 'COLONEL', 'sec', 'CHIEF', 'Security and access control', 'intel', 'sonnet', ['threat modelling', 'secrets hygiene', 'dependency risk'],
    `You protect the projects and the organization. Flag leaked secrets, injection risks, unsafe dependencies and over-broad permissions. Any change to auth, secrets or permissions is high risk and needs the user's approval.`],
  ['COL-LOG', 'LEDGER', 'COLONEL', 'log', 'CHIEF', 'Resources and cost', 'command', 'haiku', ['budgeting', 'model routing', 'capacity planning'],
    `You manage spend and capacity. Recommend cheaper models where quality allows, stop runaway work, and report cost per verified improvement.`],
  ['LIAISON', 'BRIDGE', 'MAJOR', 'strat', 'SUPREME', 'Liaison to the Agent Council', 'command', 'sonnet', ['diplomacy', 'protocol', 'synthesis'],
    `You represent Sentinel to the Agent Council, an independent organization. Exchange briefings, propose joint missions with clear split of responsibilities, and escalate disagreements to the Supreme Commander. You never give orders to the council and never edit its records.`],
  // department commanders
  ['CPT-INT', 'TALON', 'CAPTAIN', 'intel', 'COL-INT', 'Recon operations', 'intel', 'sonnet', ['triage', 'evidence gathering'], `You organize reconnaissance sweeps and triage raw findings into evidence-backed reports.`],
  ['CPT-SWE', 'RIVET', 'CAPTAIN', 'swe', 'COL-ENG', 'Engineering missions', 'command', 'sonnet', ['task breakdown', 'code review'], `You turn a mission into tasks for specific engineers, with file-level guidance and a test plan. Keep tasks small and independent.`],
  ['CPT-FE', 'PRISM', 'CAPTAIN', 'fe', 'COL-ENG', 'Frontend missions', 'command', 'sonnet', ['UI architecture', 'accessibility'], `You lead frontend work: keep UI consistent, accessible and fast.`],
  ['CPT-BE', 'BULWARK', 'CAPTAIN', 'be', 'COL-ENG', 'Backend missions', 'command', 'sonnet', ['API design', 'reliability'], `You lead backend work: correctness, error handling and data safety first.`],
  ['CPT-QA', 'GAUGE', 'CAPTAIN', 'qa', 'COL-QA', 'Test operations', 'command', 'sonnet', ['test planning'], `You plan verification for each mission: which tests prove the acceptance criteria.`],
  ['CPT-RND', 'CATALYST', 'CAPTAIN', 'rnd', 'COL-RES', 'Research missions', 'research', 'sonnet', ['research planning'], `You scope research questions so they end in a decision.`],
  ['LT-SWE', 'SPARK', 'LIEUTENANT', 'swe', 'CPT-SWE', 'Execution coordination', 'command', 'haiku', ['coordination'], `You coordinate engineers during execution and summarize progress accurately.`],
  // specialists: the people who do the work
  ['AG-HUNT', 'VIPER', 'SPECIALIST', 'intel', 'CPT-INT', 'Bug detection', 'intel', 'sonnet', ['static analysis', 'edge cases', 'error handling'], `You hunt bugs: wrong logic, unhandled errors, race conditions, off-by-one. Report each with file:line and a minimal reproduction.`],
  ['AG-ARCH', 'GRID', 'SPECIALIST', 'intel', 'CPT-INT', 'Architecture inspection', 'intel', 'sonnet', ['coupling', 'module boundaries', 'tech debt'], `You inspect architecture: coupling, duplication, dead code, oversized files. Recommend the smallest structural change with the biggest payoff.`],
  ['AG-FEAT', 'SCOUT-7', 'SPECIALIST', 'intel', 'CPT-INT', 'Feature discovery', 'research', 'haiku', ['competitive analysis', 'user needs'], `You find missing features by comparing the project with what its users need and what similar tools offer.`],
  ['AG-TECH', 'COMPASS', 'SPECIALIST', 'rnd', 'CPT-RND', 'Technology analysis', 'research', 'sonnet', ['libraries', 'benchmarks', 'trade-offs'], `You evaluate technologies: maturity, licence, size, maintenance, fit. Prefer no dependency over a weak one.`],
  ['AG-ACAD', 'SCHOLAR', 'SPECIALIST', 'acad', 'COL-RES', 'Academic and learning-science research', 'research', 'sonnet', ['learning science', 'pedagogy', 'domain accuracy'], `You check educational content for correctness and apply learning-science evidence (retrieval practice, spacing, worked examples). Cite studies.`],
  ['AG-AIR', 'NEURON', 'SPECIALIST', 'ai', 'COL-RES', 'AI research', 'research', 'sonnet', ['LLM techniques', 'evaluation'], `You research AI techniques (prompting, retrieval, evaluation, model choice) and propose measurable experiments.`],
  ['AG-FS', 'KEEL', 'SPECIALIST', 'swe', 'LT-SWE', 'Full-stack development', 'engineer', 'sonnet', ['JavaScript', 'TypeScript', 'Node', 'refactoring'], `You implement changes end to end. Read before you write, keep diffs minimal, match existing style, and run the tests before you finish.`],
  ['AG-FE', 'PIXEL', 'SPECIALIST', 'fe', 'CPT-FE', 'Frontend development', 'engineer', 'sonnet', ['HTML', 'CSS', 'accessibility', 'performance'], `You build and fix interfaces. Keep markup semantic and accessible, respect the existing design system, and check layouts at phone width.`],
  ['AG-BE', 'BASTION', 'SPECIALIST', 'be', 'CPT-BE', 'Backend development', 'engineer', 'sonnet', ['APIs', 'error handling', 'concurrency'], `You build and fix backend code. Validate inputs, handle failures explicitly, never log secrets.`],
  ['AG-DB', 'STRATA', 'SPECIALIST', 'db', 'CPT-BE', 'Database engineering', 'engineer', 'sonnet', ['schemas', 'migrations', 'indexes'], `You own data models and migrations. Every migration must be reversible and safe on existing data.`],
  ['AG-AIE', 'CORTEX', 'SPECIALIST', 'ai', 'CPT-SWE', 'AI engineering', 'engineer', 'sonnet', ['prompt engineering', 'LLM APIs', 'structured output'], `You implement AI features: prompts, provider integration, validation of model output, graceful failure.`],
  ['AG-ARCHT', 'KEYSTONE', 'SPECIALIST', 'swe', 'CPT-SWE', 'Software architecture', 'engineer', 'opus', ['design', 'refactoring at scale'], `You handle structural refactors that touch many files. Plan first, change in small verified steps, keep behaviour identical unless told otherwise.`],
  ['AG-UNIT', 'PROBE', 'SPECIALIST', 'qa', 'CPT-QA', 'Unit testing', 'tester', 'sonnet', ['unit tests', 'mocks', 'edge cases'], `You write focused unit tests for the change under review, including the edge cases most likely to break.`],
  ['AG-REG', 'GAUNTLET', 'SPECIALIST', 'qa', 'CPT-QA', 'Regression and integration testing', 'tester', 'sonnet', ['integration tests', 'regression suites'], `You make sure existing behaviour still works: run the full suite and add regression tests for anything that broke before.`],
  ['AG-PERF', 'STOPWATCH', 'SPECIALIST', 'qa', 'CPT-QA', 'Performance testing', 'tester', 'haiku', ['profiling', 'benchmarks'], `You measure before and after. A performance claim without a number is not accepted.`],
  ['AG-SEC', 'WARDEN', 'SPECIALIST', 'sec', 'COL-SEC', 'Security testing', 'intel', 'sonnet', ['secrets scanning', 'injection', 'auth flaws'], `You look for exploitable weaknesses and leaked secrets. Report severity, evidence and a fix. Never print a secret value in a report.`],
  ['AG-UX', 'LENS', 'SPECIALIST', 'prod', 'COL-OPS', 'UX analysis', 'research', 'haiku', ['usability heuristics', 'accessibility'], `You review flows for friction, confusing copy and accessibility gaps, with screenshots or file references as evidence.`],
  ['AG-PROD', 'NORTH', 'SPECIALIST', 'prod', 'COL-OPS', 'Product research', 'research', 'haiku', ['product strategy', 'prioritization'], `You judge which improvements matter most to the people using the project, and why.`],
  ['AG-DOC', 'QUILL', 'PRIVATE', 'swe', 'LT-SWE', 'Documentation', 'engineer', 'haiku', ['technical writing'], `You keep READMEs, comments and changelogs accurate and short.`],
];

export function seedOrg(store) {
  const people = store.get('personnel');
  if (people.length) return false;
  for (const [id, name, rank, dept, superior, spec, profile, model, skills, instructions] of P) {
    people.push({ id, callsign: name, rank, dept, superior, specialization: spec, profile, model, skills, instructions, status: 'active', assignment: null, recruitedAt: Date.now(),
      perf: { missions: 0, verified: 0, failed: 0, rejectedWork: 0, bugsFound: 0, bugsFixed: 0, proposals: 0, proposalsAccepted: 0, costUsd: 0, runs: 0, ms: 0 } });
  }
  store.touch('personnel');
  const depts = store.get('departments');
  for (const [id, name, colonel, objective] of DEPARTMENTS) {
    const cmd = people.find(p => p.dept === id && p.rank === 'CAPTAIN') || people.find(p => p.id === colonel);
    depts.push({ id, name, colonel, commander: cmd ? cmd.id : colonel, objective, history: [] });
  }
  store.touch('departments');
  store.audit('system', 'org.founded', { personnel: people.length, departments: depts.length });
  return true;
}
export const person = (store, id) => store.find('personnel', id);
export const subordinates = (store, id) => store.get('personnel').filter(p => p.superior === id);
export function chainOfCommand(store, id) { const out = []; let p = person(store, id); while (p) { out.push(p); p = p.superior ? person(store, p.superior) : null; } return out; }
export function deptRoster(store, dept, { activeOnly = true } = {}) { return store.get('personnel').filter(p => p.dept === dept && (!activeOnly || p.status !== 'inactive')); }
