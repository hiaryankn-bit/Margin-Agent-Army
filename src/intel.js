// Intelligence, research and strategic review. Reconnaissance starts from deterministic facts
// (git history, TODO markers, file sizes, test results) so proposals are grounded in evidence.
// Engineering evaluates every proposal before it can become a mission, and the backlog is
// executed, not just reported: autonomy settings decide how much runs without the user.
import { projectFacts, runCommand, head } from './workspace.js';
import { remember, fingerprint, similar } from './memory.js';
import { Command } from './command.js';

const P = Command.prototype;

P.recon = async function (pid, trigger = 'schedule') {
  const pj = this.project(pid); if (!pj) throw new Error('Unknown project ' + pid);
  const facts = projectFacts(pj); let tests = null;
  if (pj.testCommand) { const t = await runCommand(pj.path, pj.testCommand, (pj.testTimeoutMin || 15) * 60e3, 4000, { loopback: !!pj.testLoopback }); tests = { ok: t.ok, code: t.code, tail: t.tail.slice(-1500) }; pj.lastTests = { ...tests, at: Date.now(), head: facts.head }; this.store.touch('projects'); }
  const known = this.store.get('proposals').filter(p => p.project === pid).slice(-40).map(p => `- [${p.status}] ${p.problem}`).join('\n');
  const done = this.store.get('missions').filter(m => m.project === pid).slice(-20).map(m => `- [${m.status}] ${m.objective}`).join('\n');
  const I = this.P('COL-INT');
  this.send('COL-INT', 'CPT-INT', 'order', `Reconnaissance: ${pj.name}`, `Trigger: ${trigger}`);
  const r = await this.engine.run(I, `RECONNAISSANCE of ${pj.name} (${pj.path}). Trigger: ${trigger}.\nProject objective: ${pj.objective || 'not stated'}\n\nFACTS (gathered by tools, reliable):\n${JSON.stringify({ ...facts, tests }, null, 1).slice(0, 9000)}\n\nALREADY KNOWN (don't repeat these):\n${known || '- none'}\nMISSIONS ALREADY DONE OR RUNNING:\n${done || '- none'}\n\nInspect the code (read files, history) and report up to 5 NEW problems or opportunities: bugs, technical debt, performance, missing features, architecture weaknesses, security issues. Every proposal needs concrete evidence (file:line, test output, a measurement). Skip anything you can't evidence.`,
    { cwd: pj.path, purpose: 'reconnaissance', expectJson: `{"proposals":[{"category":"bug|debt|performance|feature|architecture|security|research","problem":"...","evidence":"file:line or output","solution":"...","benefit":"...","difficulty":1,"risk":"low|medium|high","dependencies":"...","resources":"agents/time needed"}],"summary":"2-3 sentences for command"}` });
  const out = [];
  for (const x of (Array.isArray(r.json?.proposals) ? r.json.proposals : []).slice(0, 5)) {
    if (!x.problem || !x.evidence) continue; const fp = fingerprint(x.problem, pid);
    if (this.store.get('proposals').some(p => p.project === pid && similar(p.fingerprint, fp) >= .75)) continue;
    const p = { id: this.store.nextId('PR'), project: pid, from: 'COL-INT', trigger, category: x.category || 'debt', problem: x.problem, evidence: x.evidence, solution: x.solution || '', benefit: x.benefit || '', difficulty: Math.max(1, Math.min(5, +x.difficulty || 3)), risk: ['low', 'medium', 'high'].includes(String(x.risk).toLowerCase()) ? String(x.risk).toLowerCase() : 'medium', dependencies: x.dependencies || '', resources: x.resources || '', fingerprint: fp, status: 'proposed', score: 0, at: Date.now() };
    this.store.insert('proposals', p); out.push(p); I.perf.proposals++; if (p.category === 'bug') I.perf.bugsFound++;
  }
  const rep = { id: this.store.nextId('RPT'), kind: 'recon', project: pid, title: `Reconnaissance: ${pj.name}`, body: `${r.json?.summary || ''}\n\nFacts: ${facts.fileCount} files, ${facts.markerCount} TODO/FIXME markers, ${tests ? (tests.ok ? 'tests pass' : `tests FAIL (exit ${tests.code})`) : 'no test command'}.\nNew proposals: ${out.map(p => p.id).join(', ') || 'none'}`, by: ['COL-INT'], at: Date.now() };
  this.store.insert('reports', rep); pj.lastRecon = Date.now(); this.store.touch('projects');
  this.send('COL-INT', 'CHIEF', 'intel', rep.title, rep.body);
  remember(this.store, 'COL-INT', 'finding', `Recon ${pj.name}: ${r.json?.summary || ''}`.slice(0, 600), { project: pid, scope: 'org' });
  if (out.length) await this.evaluateProposals(out);
  return { report: rep, proposals: out };
};
// Engineering judges feasibility and value; the score orders the backlog
P.evaluateProposals = async function (list) {
  const E = this.P('COL-ENG');
  const r = await this.engine.run(E, `Evaluate these proposals from Intelligence as the Colonel of Engineering. For each: is it real (does the evidence hold up), is it worth doing now, and how much value per effort? Be willing to reject.\n\n${list.map(p => `${p.id} [${p.category}, difficulty ${p.difficulty}/5, risk ${p.risk}]\nProblem: ${p.problem}\nEvidence: ${p.evidence}\nSolution: ${p.solution}\nBenefit: ${p.benefit}`).join('\n\n')}`,
    { cwd: (this.project(list[0].project) || {}).path, purpose: 'evaluate proposals', expectJson: `{"evaluations":[{"id":"PR-0001","verdict":"accept|reject|needs-research","value":1,"note":"why"}]}` });
  const ids = new Set(list.map(p => p.id)); // an evaluation may only judge the proposals it was shown
  for (const ev of (Array.isArray(r.json?.evaluations) ? r.json.evaluations : [])) {
    const p = ids.has(ev && ev.id) && this.store.find('proposals', ev.id); if (!p || p.status !== 'proposed') continue;
    const value = Math.max(1, Math.min(5, +ev.value || 2)); p.score = +(value * 2 / p.difficulty * (p.risk === 'high' ? .5 : p.risk === 'medium' ? .8 : 1)).toFixed(2);
    p.evaluation = { by: E.id, verdict: ev.verdict, value, note: ev.note }; if (ev.verdict === 'reject') p.status = 'rejected';
  }
  this.store.touch('proposals'); await this.autoExecute();
};
// Balance research and execution: under "assisted" autonomy the best low-risk items run automatically
P.autoExecute = async function () {
  const c = this.store.get('config'); const mode = c.autonomy || 'assisted'; if (mode === 'manual' || this.engine.halted) return;
  const today = new Date().toISOString().slice(0, 10); const meta = this.store.get('meta'); meta.auto = meta.auto || {}; const used = meta.auto[today] || 0; const cap = c.maxAutoMissionsPerDay ?? 2;
  const cands = this.store.get('proposals').filter(p => p.status === 'proposed' && p.evaluation && p.evaluation.verdict === 'accept' && (mode === 'full' ? p.risk !== 'high' : p.risk === 'low' && p.score >= 2)).sort((a, b) => b.score - a.score);
  let n = used; for (const p of cands) { if (n >= cap) break; if (this.acceptProposal(p, 'SUPREME')) n++; }
  meta.auto[today] = n; this.store.touch('meta');
};
P.acceptProposal = function (p, by = 'USER') {
  if (p.status !== 'proposed') return null;
  const dept = { bug: 'swe', debt: 'swe', performance: 'swe', feature: 'prod', architecture: 'swe', security: 'sec', research: 'rnd' }[p.category] || 'swe';
  const m = this.createMission({ objective: p.problem.length < 120 ? `Fix: ${p.problem}` : p.solution.slice(0, 120), description: `${p.problem}\nEvidence: ${p.evidence}\nProposed solution: ${p.solution}\nBenefit: ${p.benefit}`, project: p.project, department: dept === 'sec' ? 'swe' : dept, kind: p.category === 'research' ? 'research' : 'code', acceptance: [`The problem is resolved: ${p.problem}`, 'Existing tests still pass', 'No unrelated changes'], priority: p.score >= 4 ? 'P1' : p.score >= 2 ? 'P2' : 'P3', risk: p.risk, origin: 'recon', proposal: p.id });
  // a proposal that duplicates existing work is closed, so autoExecute doesn't retry it every hour
  if (!m) { p.status = 'duplicate'; this.store.touch('proposals'); this.store.audit(by, 'proposal.duplicate', { proposal: p.id }); return null; }
  p.status = 'mission'; p.mission = m.id; p.acceptedBy = by; this.store.touch('proposals');
  const I = this.P(p.from); if (I) I.perf.proposalsAccepted++; this.store.audit(by, 'proposal.accepted', { proposal: p.id, mission: m.id }); this.kick(); return m;
};
P.research = async function (pid, question) {
  const R = this.P('COL-RES'); const pj = this.project(pid); if (!pj) throw new Error('Unknown project ' + pid);
  const r = await this.engine.run(R, `Periodic research for ${pj.name}: ${question || 'What recent techniques, tools or approaches would most improve this project? Look at what it does and at current best practice.'}\nDecide the single most promising direction, with evidence and sources, and say exactly what engineering should build or try first.`,
    { cwd: pj.path, purpose: 'research', expectJson: `{"finding":"markdown","recommendation":"...","proposal":{"problem":"...","evidence":"sources","solution":"...","benefit":"...","difficulty":3,"risk":"low"}}` });
  const rep = { id: this.store.nextId('RPT'), kind: 'research', project: pid, title: `Research: ${question || pj.name}`, body: r.json?.finding || r.text, by: ['COL-RES'], at: Date.now() }; this.store.insert('reports', rep);
  const x = r.json?.proposal; if (x && x.problem) { const fp = fingerprint(x.problem, pid); if (!this.store.get('proposals').some(p => p.project === pid && similar(p.fingerprint, fp) >= .75)) { const p = { id: this.store.nextId('PR'), project: pid, from: 'COL-RES', trigger: 'research', category: 'research', problem: String(x.problem), evidence: String(x.evidence || ''), solution: String(x.solution || ''), benefit: String(x.benefit || ''), difficulty: Math.max(1, Math.min(5, +x.difficulty || 3)), risk: ['low', 'medium', 'high'].includes(String(x.risk).toLowerCase()) ? String(x.risk).toLowerCase() : 'medium', fingerprint: fp, status: 'proposed', score: 0, at: Date.now() }; this.store.insert('proposals', p); await this.evaluateProposals([p]); } }
  return rep;
};
P.briefing = async function () {
  const rep = this.performanceReport(); const since = Date.now() - 864e5; const ms = this.store.get('missions');
  const body = [`Missions: ${rep.totals.active} active, ${ms.filter(m => m.completedAt > since).length} completed in the last day (${ms.filter(m => m.completedAt > since && m.verified).length} verified), ${ms.filter(m => m.status === 'failed' && (m.failedAt || m.updatedAt) > since).length} failed.`,
    `Approvals waiting for you: ${this.store.get('approvals').filter(a => a.status === 'pending').length}.`, `Backlog: ${this.store.get('proposals').filter(p => p.status === 'proposed').length} proposals.`, `Spend today: $${this.engine.spentToday().toFixed(2)}.`, ...rep.recommendations.slice(0, 4)].join('\n');
  const b = { id: this.store.nextId('RPT'), kind: 'briefing', title: `Daily briefing ${new Date().toLocaleDateString('en-CA')}`, body, by: ['CHIEF'], at: Date.now() };
  this.store.insert('reports', b); this.send('CHIEF', 'USER', 'briefing', b.title, body); return b;
};
P.strategicReview = async function () {
  const rep = this.performanceReport(); const S = this.P('SUPREME');
  const r = await this.engine.run(S, `Weekly strategic review. Real organizational data:\n${JSON.stringify({ totals: rep.totals, depts: rep.depts, topAgents: rep.agents.slice(0, 8), bottomAgents: rep.agents.slice(-6), recommendations: rep.recommendations }, null, 1)}\n\nAssess what is working, what is wasting resources, and what to change next week (priorities, restructuring, recruiting or deactivating personnel, autonomy level). Be specific and grounded in the numbers.`,
    { purpose: 'strategic review', expectJson: `{"assessment":"markdown","priorities":["..."],"restructure":[{"action":"promote|deactivate|recruit|reassign","target":"personnel id or role","reason":"..."}]}` });
  const restructure = (Array.isArray(r.json?.restructure) ? r.json.restructure : []).filter(x => x && x.action);
  const b = { id: this.store.nextId('RPT'), kind: 'strategy', title: `Strategic review ${new Date().toLocaleDateString('en-CA')}`, body: `${r.json?.assessment || r.text}\n\nPriorities:\n${(Array.isArray(r.json?.priorities) ? r.json.priorities : []).map(x => '- ' + x).join('\n')}\n\nRecommended restructuring (needs your approval in Personnel):\n${restructure.map(x => `- ${x.action} ${x.target}: ${x.reason}`).join('\n') || '- none'}`, by: ['SUPREME'], at: Date.now(), restructure };
  this.store.insert('reports', b); this.send('SUPREME', 'USER', 'recommendation', b.title, b.body); remember(this.store, 'SUPREME', 'decision', `Strategic review: ${(Array.isArray(r.json?.priorities) ? r.json.priorities : []).join('; ')}`, { scope: 'org' }); return b;
};
// Event-driven: a project's tests started failing on a new commit
P.testWatch = async function () {
  for (const pj of this.projects()) {
    if (!pj.testCommand || !pj.watch || this.engine.halted) continue; const facts = { head: head(pj.path) };
    if (!facts.head || (pj.lastTests && pj.lastTests.head === facts.head.slice(0, 10))) continue;
    const t = await runCommand(pj.path, pj.testCommand, (pj.testTimeoutMin || 15) * 60e3, 4000, { loopback: !!pj.testLoopback }); const live = this.project(pj.id) || pj; const was = live.lastTests; live.lastTests = { ok: t.ok, code: t.code, tail: t.tail.slice(-1500), at: Date.now(), head: facts.head.slice(0, 10) }; this.store.touch('projects');
    this.store.audit('CPT-QA', 'tests.watch', { project: pj.id, exit: t.code });
    if (!t.ok && (!was || was.ok)) { this.send('CPT-QA', 'COL-QA', 'escalation', `${pj.name}: tests started failing`, t.tail.slice(-1500)); this.createMission({ objective: `Fix failing tests in ${pj.name} after commit ${facts.head.slice(0, 8)}`, description: `The test command \`${pj.testCommand}\` passed before and now fails.\n${t.tail.slice(-1500)}`, project: pj.id, department: 'qa', kind: 'code', acceptance: [`\`${pj.testCommand}\` passes`, 'The fix addresses the cause, not the test'], priority: 'P1', risk: 'low', origin: 'event' }); this.kick(); }
  }
};
