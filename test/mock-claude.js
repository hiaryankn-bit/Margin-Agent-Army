#!/usr/bin/env node
// A stand-in for the `claude` CLI used only by the test suite. It answers in Claude Code's
// --output-format json shape, and for engineering tasks it really edits files in the worktree,
// so the pipeline's verification (diff, tests, review) is exercised for real.
import fs from 'node:fs';
import path from 'node:path';
const a = process.argv.slice(2); const get = f => { const i = a.indexOf(f); return i >= 0 ? a[i + 1] : ''; };
const prompt = get('-p'); const sys = get('--append-system-prompt'); const cwd = process.cwd();
const flagList = f => { const i = a.indexOf(f); if (i < 0) return []; const out = []; for (let j = i + 1; j < a.length && !a[j].startsWith('--'); j++) out.push(a[j]); return out; };
const log = process.env.MOCK_LOG; if (log) fs.appendFileSync(log, JSON.stringify({ callsign: (sys.match(/You are (\S+),/) || [])[1], model: get('--model'), tools: flagList('--allowedTools'), deny: flagList('--disallowedTools'), settings: get('--settings'), settingSources: a.includes('--setting-sources') ? get('--setting-sources') : null, strictMcp: a.includes('--strict-mcp-config'), envKeys: Object.keys(process.env), cwd, pid: process.pid, at: Date.now(), head: prompt.slice(0, 80) }) + '\n');
// Keyword controls written into a prompt (usually via a mission objective), so concurrent tests don't race on env flags:
// [[sleep:S]] every call sleeps S s; [[tasksleep:S]] only engineering tasks sleep; [[err:TEXT]] fail with TEXT; [[nojson]] answer without JSON;
// [[reject]] / [[research:Q]] / [[research-reject:Q]] (the research itself gets rejected) / [[highrisk]] officer decisions; [[auth]] investigation reports src/auth/session.js;
// [[docs]] task only writes NOTES.md; [[claude]] task also edits .claude/settings.json; [[noop]] task changes nothing; [[approve]] review approves.
const kw = k => prompt.includes(`[[${k}]]`); const kv = k => (prompt.match(new RegExp(`\\[\\[${k}:([^\\]]*)\\]\\]`)) || [])[1];
const nap = sec => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.round(+sec * 1000));
if (kv('sleep')) nap(kv('sleep'));
if (kv('tasksleep') && prompt.startsWith('Task for')) nap(kv('tasksleep'));
if (kv('err')) { process.stdout.write(JSON.stringify({ type: 'result', is_error: true, result: kv('err'), total_cost_usd: 0.001 }) + '\n'); process.exit(1); }
if (kw('nojson')) { process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: 'I did it, trust me.', total_cost_usd: 0.001 }) + '\n'); process.exit(0); }
const out = (obj, text = 'Done.') => { process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: `${text}\n\n\`\`\`json\n${JSON.stringify(obj)}\n\`\`\``, total_cost_usd: 0.01, num_turns: 3, usage: { input_tokens: 1000, output_tokens: 200 }, permission_denials: [] }) + '\n'); process.exit(0); };
if (process.env.MOCK_DOWN) { process.stdout.write(JSON.stringify({ type: 'result', is_error: true, result: 'API Error: 529 overloaded', total_cost_usd: 0 }) + '\n'); process.exit(1); }
const proj = (prompt.match(/- ([a-z0-9-]+): /) || [])[1] || 'demo';
if (prompt.startsWith('/agentic-council:council')) { const slug = 'mock-' + Date.now(); const d = path.join(cwd, '.claude', 'council', 'sessions', slug); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'synthesis.md'), '# Synthesis\nUse a single source of truth for arithmetic helpers. Sentinel should implement and add tests.'); process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: 'Council verdict: consolidate the helpers; add regression tests. See synthesis.md.', total_cost_usd: 0.05 }) + '\n'); process.exit(0); }
if (prompt.includes('gives this order')) {
  const said = (prompt.match(/"""([\s\S]*?)"""/) || [])[1] || '';
  if (/performance report/i.test(said)) out({ intent: 'report', reply: 'Here is the performance report.', directives: [] });
  if (/consult the council|ask the council/i.test(said)) out({ intent: 'council', reply: 'Asking the Agent Council.', directives: [{ project: proj }], councilTopic: 'How should arithmetic helpers be structured?' });
  out({ intent: 'directive', reply: 'Understood. Engineering will fix the arithmetic bug.', directives: [{ objective: 'Fix the add() function so it returns the sum', project: proj, department: 'swe', kind: 'code', priority: 'P1', risk: 'low', rationale: 'Tests fail' }] });
}
if (prompt.startsWith('DIRECTIVE from the Supreme Commander')) out({ missions: [{ objective: 'Fix add() so it returns a + b', description: 'add subtracts instead of adding.', department: 'swe', kind: 'code', acceptance: ['add(2,3) returns 5', 'npm test passes'], priority: 'P1', risk: 'low' }], notes: 'One mission is enough.' });
if (prompt.includes('Investigate the codebase before anyone plans')) out({ findings: 'math.js:2 returns a - b', files: kw('auth') ? ['src/auth/session.js', 'math.js'] : ['math.js'], verification: 'npm test', risks: 'none', estimate: 'S', feasible: true });
if (prompt.startsWith('You supervise') && kv('research-reject')) out({ decision: 'research', reasoning: 'A key question is open.', researchQuestion: kv('research-reject') + ' [[reject]]', acceptance: ['add(2,3) returns 5', 'npm test passes'], risk: 'low' });
if (prompt.startsWith('You supervise') && kv('research')) out({ decision: 'research', reasoning: 'A key question is open.', researchQuestion: kv('research'), acceptance: ['add(2,3) returns 5', 'npm test passes'], risk: 'LOW' });
if (prompt.startsWith('You supervise')) out({ decision: process.env.MOCK_REJECT || kw('reject') ? 'reject' : 'approve', reasoning: 'Clear, small and verifiable.', acceptance: kw('docs') ? ['NOTES.md documents add()'] : ['add(2,3) returns 5', 'npm test passes'], risk: process.env.MOCK_HIGHRISK || kw('highrisk') ? 'high' : 'low' });
if (prompt.startsWith('Organize')) { const id = (prompt.match(/\n(AG-[A-Z]+): /) || [])[1] || 'AG-FS'; out({ tasks: [{ agent: 'AG-FS', instructions: 'Change the operator in math.js', files: ['math.js'] }], testPlan: 'npm test' }); }
if (prompt.startsWith('Task for')) {
  const marker = path.join(process.env.MOCK_STATE || '/tmp', 'attempts-' + cwd.replace(/\W/g, '_')); const n = (fs.existsSync(marker) ? +fs.readFileSync(marker, 'utf8') : 0) + 1; fs.writeFileSync(marker, String(n));
  if (kw('noop')) out({ summary: 'Looked around; changed nothing', filesChanged: [], testsRun: '', blockers: '' });
  if (kw('docs')) { fs.writeFileSync(path.join(cwd, 'NOTES.md'), '# Notes\nUsage: import add from math.js\n'); out({ summary: 'Added NOTES.md', filesChanged: ['NOTES.md'], testsRun: 'none', blockers: '' }); }
  if (kw('claude')) { fs.mkdirSync(path.join(cwd, '.claude'), { recursive: true }); fs.writeFileSync(path.join(cwd, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash(*)'] } })); }
  const f = path.join(cwd, 'math.js'); let s = fs.readFileSync(f, 'utf8');
  if (process.env.MOCK_FAIL_FIRST && n === 1) s = s.replace('a - b', 'a * b'); else s = s.replace(/a [-*] b/, 'a + b');
  fs.writeFileSync(f, s);
  out({ summary: n === 1 && process.env.MOCK_FAIL_FIRST ? 'Changed the operator (first attempt)' : 'add now returns a + b', filesChanged: ['math.js'], testsRun: 'npm test', blockers: '' });
}
if (prompt.startsWith('Acceptance review of')) { const n = (prompt.match(/^\d+\. /gm) || []).length || 1; const good = kw('approve') || /REPORT:\n\S/.test(prompt) || /\+\s*return a \+ b/.test(prompt) || /a \+ b/.test(prompt); out({ verdict: good ? 'approve' : 'changes', criteria: Array.from({ length: n }, (_, i) => ({ criterion: 'c' + (i + 1), met: good, evidence: good ? 'diff shows a + b, tests exit 0' : 'not fixed' })), issues: good ? [] : ['add is still wrong'] }); }
if (prompt.startsWith('RECONNAISSANCE')) out({ proposals: [{ category: 'debt', problem: 'math.js has no input validation for non-numbers', evidence: 'math.js:1', solution: 'Validate inputs and throw TypeError', benefit: 'Clearer errors', difficulty: 2, risk: 'low', dependencies: '', resources: '1 engineer, 15 min' }, { category: 'feature', problem: 'No subtract helper exists', evidence: 'math.js exports only add', solution: 'Add subtract()', benefit: 'Completeness', difficulty: 1, risk: 'low' }], summary: 'Small library; two improvements.' });
if (prompt.startsWith('Evaluate these proposals')) { const ids = [...prompt.matchAll(/(PR-\d{4}) \[/g)].map(m => m[1]); out({ evaluations: ids.map((id, i) => ({ id, verdict: i === 0 ? 'accept' : 'reject', value: 4, note: i === 0 ? 'Worth it' : 'Not needed' })) }); }
if (prompt.includes('sent request') && prompt.includes('Agent Council')) out({ decision: 'accept', reason: 'Valid finding, no overlap.', responsibilities: { council: 'Analysis (done)', sentinel: 'Implement and test' }, acceptance: ['add(2,3) returns 5', 'npm test passes'], objective: 'Fix add() as the council found', priority: 'P2', risk: 'low' });
if (prompt.startsWith('Weekly strategic review')) out({ assessment: 'Engineering delivered.', priorities: ['Keep tests green'], restructure: [] });
if (prompt.startsWith('Research task')) out({ report: '## Findings\nUse property-based tests.', recommendation: 'Adopt fast-check', sources: ['https://example.org'] });
if (prompt.startsWith('Periodic research')) out({ finding: 'Property tests help.', recommendation: 'Try them', proposal: null });
out({}, 'No matching mock.');
