#!/usr/bin/env node
// A stand-in for the `claude` CLI used by test/liaison.test.js. It plays two parts:
//  1. The Agent Council: for `/agentic-council:council --<mode> <idea>` it writes a session exactly where
//     and how the agentic-council plugin (v1.4.0, commands/_council-engine.md) does:
//     <cwd>/.claude/council/index.json and .claude/council/sessions/<slug>-<YYYYMMDD-HHmm>/ with the
//     plugin's real file names for that mode (--brainstorm writes nothing).
//  2. Sentinel's Supreme Commander evaluating a council request (MOCK_DECISION=accept|decline|clarify).
// Every other prompt goes to test/mock-claude.js unchanged.
// Env: MOCK_COUNCIL_LOG (jsonl of council calls), MOCK_COUNCIL_FAIL, MOCK_COUNCIL_DELAY (ms), MOCK_DECISION.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const a = process.argv.slice(2); const get = f => { const i = a.indexOf(f); return i >= 0 ? a[i + 1] : ''; };
const list = f => { const i = a.indexOf(f); if (i < 0) return []; const out = []; for (let j = i + 1; j < a.length && !a[j].startsWith('--'); j++) out.push(a[j]); return out; };
const prompt = get('-p'); const cwd = process.cwd();
const result = (text, cost = 0.05, err = false) => { process.stdout.write(JSON.stringify({ type: 'result', subtype: err ? 'error' : 'success', is_error: err, result: text, total_cost_usd: cost, num_turns: 9, usage: { input_tokens: 2000, output_tokens: 500 }, permission_denials: [] }) + '\n'); process.exit(err ? 1 : 0); };
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

if (a.includes('--version')) { console.log('2.1.200 (Claude Code, mock)'); process.exit(0); }

if (prompt.startsWith('/agentic-council:council')) {
  const first = prompt.split('\n')[0]; const flag = (first.match(/^\/agentic-council:council\s+(--[a-z]+)/) || [])[1] || '';
  const mode = { '--brainstorm': 'brainstorm', '--quick': 'quick', '--audit': 'audit', '--deep': 'deep', '--meet': 'meeting', '--auto': 'auto' }[flag] || 'standard';
  const idea = first.replace(/^\/agentic-council:council\s+(--[a-z]+\s+)?/, '').trim();
  if (process.env.MOCK_COUNCIL_LOG) fs.appendFileSync(process.env.MOCK_COUNCIL_LOG, JSON.stringify({ cwd, mode, flag, idea, prompt, tools: list('--allowedTools'), deny: list('--disallowedTools'), args: a, request: process.env.SENTINEL_REQUEST_ID || null }) + '\n');
  if (process.env.MOCK_COUNCIL_DELAY) sleep(+process.env.MOCK_COUNCIL_DELAY);
  if (process.env.MOCK_COUNCIL_FAIL) result('API Error: 529 overloaded', 0, true);
  if (mode === 'brainstorm') result(`## Quick Council: \`${idea.slice(0, 60)}\`\n\n**Architect** says: keep one module.\n\n**Advocate** says: clear errors.\n\n**Skeptic** says: add regression tests first.\n\n---\n\n**Recommended next step:** Sentinel adds tests, then consolidates.`, 0.02);
  // Phase 1.1 setup, as in _council-engine.md
  const slug = idea.toLowerCase().replace(/ /g, '-').replace(/[^a-z0-9-]/g, '').slice(0, 40);
  const d = new Date(), p2 = n => String(n).padStart(2, '0'); const ts = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`;
  const id = `${slug}-${ts}`; const root = path.join(cwd, '.claude', 'council'); const dir = path.join(root, 'sessions', id);
  for (const r of ['round1', 'round2', 'round3']) fs.mkdirSync(path.join(dir, 'deliberation', r), { recursive: true });
  const w = (f, s) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); };
  const phases = { quick: ['assembly', 'deliberation', 'planning'], audit: ['verification'], deep: ['interview', 'assembly', 'deliberation', 'verdict', 'planning', 'verification'], meeting: ['interview', 'assembly', 'deliberation'] }[mode] || ['interview', 'assembly', 'deliberation', 'verdict', 'planning', 'verification'];
  w('session.md', `# Council Session: ${idea}\nDate: ${d.toISOString().slice(0, 10)}\nSession ID: ${id}\nPhase: planning\nSlug: ${slug}\nProfile: balanced\nBackend: sequential\n`);
  w('session-state.json', JSON.stringify({ phase: phases[phases.length - 1], complete: true, idea, themeName: 'Council', sessionId: id, date: d.toISOString().slice(0, 10), mode, profile: 'balanced', backend: 'sequential', roster: [{ name: 'Architect', color: '#60a5fa', score: 9, rationale: 'new functionality', skills: ['codebase-context'], status: 'active' }], tensionPairs: [], costEstimate: '~20-35K tokens', phases }, null, 2));
  w('session.html', '<!doctype html><title>Council session</title><p>Live session page</p>');
  w('render-session.py', '# scribe copy pinned per session\n'); w('session-page.template.html', '<!-- template -->');
  if (mode !== 'audit') { w('assembly.md', '# Assembly\n| Agent | Score |\n|---|---|\n| Architect | 9 |\n| Skeptic | 8 |\n| Craftsman | 7 |\n'); for (const ag of ['architect', 'skeptic', 'craftsman']) w(`deliberation/round1/${ag}.md`, `# ${ag} position\nCore recommendation for: ${idea}\n`); }
  if (mode === 'quick') { w('design-sketch.md', `# Design Sketch: ${idea}\n\n## Overview\nConsolidate the arithmetic helpers into one module.\n\n## Key recommendations\n- Architect: single source of truth\n- Skeptic: regression tests before refactoring\n- Craftsman: property-based tests\n\nSentinel should implement and add tests.\n`); w('plan.md', '# Task list\n1. Add regression tests\n2. Consolidate helpers\n'); }
  if (mode === 'audit' || mode === 'deep') { w('audit/state.md', 'active: false\npass: 2\nconvergence: converged\n'); w('audit/coverage.md', '| Zone | Files | LOC | Status | Pass | Agent |\n'); w('audit/findings.md', '# Findings\n- F-1 math.js:2 operator\n'); w('audit/report.md', `# Deep Audit Report\nCriteria: ${idea}\n\n## Findings\n- F-1 (high) math.js:2 add() subtracts.\n`); }
  if (mode === 'meeting') w('meeting-notes.md', `# Meeting notes: ${idea}\n- Discussion only; no plan.\n`);
  if (['deep', 'standard', 'auto', 'guided'].includes(mode)) { w('interview-summary.md', '# Interview summary\n'); for (const ag of ['architect', 'skeptic']) w(`deliberation/round3/${ag}.md`, `# ${ag} final\nConverged.\n`); w('design.md', `# Design: ${idea}\n\n## Overview\nOne arithmetic module with tests.\n`); w('plan.md', '# Plan\n1. Tests\n2. Refactor\n'); w('prd.md', '# PRD\n'); w('acceptance-contract.md', '# Acceptance contract\nStatus: locked\n'); }
  const indexF = path.join(root, 'index.json'); let index = { version: '1.0', workspace: cwd, sessions: [] }; try { index = JSON.parse(fs.readFileSync(indexF, 'utf8')); } catch { }
  const now = new Date().toISOString(); index.sessions.push({ id, slug, idea, created: now, updated: now, phase: phases[phases.length - 1], status: process.env.MOCK_COUNCIL_ACTIVE ? 'active' : 'completed', profile: 'balanced', agents: ['Architect', 'Skeptic', 'Craftsman'], skills_used: [], contract_generated: false, contract_issue: null, archived_to: null });
  if (process.env.MOCK_COUNCIL_ACTIVE) { index.sessions[index.sessions.length - 1].phase = 'deliberation'; }
  fs.writeFileSync(indexF, JSON.stringify(index, null, 2));
  result(`Council ${mode} complete for "${idea.slice(0, 60)}". Recommendation: consolidate the helpers and add regression tests; Sentinel should implement. Session: .claude/council/sessions/${id}/`);
}

if (prompt.includes('sent request') && prompt.includes('Agent Council')) {
  if (process.env.MOCK_LOG) fs.appendFileSync(process.env.MOCK_LOG, JSON.stringify({ kind: 'evaluate', callsign: 'ZENITH', model: get('--model'), tools: list('--allowedTools'), cwd, head: prompt.slice(0, 80), prompt }) + '\n');
  const decision = process.env.MOCK_DECISION || 'accept'; const title = (prompt.match(/\nTitle: (.*)\n/) || [])[1] || 'council finding';
  const j = { decision, reason: { accept: 'Valid finding, no overlap.', decline: 'Not worth it: the behaviour is intended.', clarify: 'Which file and which input fails?' }[decision], question: decision === 'clarify' ? 'Which file and which input fails?' : undefined, responsibilities: { council: 'Analysis and independent review', sentinel: 'Implement and test' }, acceptance: ['add(2,3) returns 5', 'npm test passes'], objective: `Resolve: ${title}`, priority: 'P2', risk: 'low' };
  process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: `Evaluated.\n\n\`\`\`json\n${JSON.stringify(j)}\n\`\`\``, total_cost_usd: 0.01, num_turns: 2, usage: { input_tokens: 800, output_tokens: 100 }, permission_denials: [] }) + '\n'); process.exit(0);
}

// everything else: CORE's mock
const r = spawnSync(process.execPath, [path.join(here, 'mock-claude.js'), ...a], { cwd, stdio: 'inherit', env: process.env });
process.exit(r.status ?? 1);
