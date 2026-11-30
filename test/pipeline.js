// End-to-end pipeline tests beyond test/run.js: research missions, dependencies, baseline-red missions,
// risk triggers, protected paths, briefing, strategic review, event-driven test watching, cancel and
// retry through the HQ API, merge approval failures, and restart recovery (booting twice on one home).
// Real git, real worktrees, real test runs and the real HQ API; only the model is test/mock-claude.js.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-pipe-'));
Object.assign(process.env, { SENTINEL_HOME: path.join(tmp, 'home'), ECOSYSTEM_HOME: path.join(tmp, 'eco'), SENTINEL_CLAUDE_BIN: path.join(here, 'mock-claude.js'), MOCK_LOG: path.join(tmp, 'calls.jsonl'), MOCK_STATE: tmp, SENTINEL_AGENT_ENV: 'MOCK_*' });
const g = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const gc = (cwd, msg) => { g(cwd, 'add', '-A'); g(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', msg); };
function repo(name, op = '-') { const d = path.join(tmp, name); fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'math.js'), `export function add(a, b) {\n  return a ${op} b;\n}\n`); fs.writeFileSync(path.join(d, 'test.js'), "import { add } from './math.js';\nif (add(2, 3) !== 5) { console.error('add(2,3) should be 5, got ' + add(2, 3)); process.exit(1); }\nconsole.log('ok');\n"); fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node test.js' } })); g(d, 'init', '-q', '-b', 'main'); gc(d, 'init'); return d; }
const { signIn } = await import('./session.js');
const { boot } = await import('../src/app.js');
let passes = 0, fails = 0;
const ok = (name, cond, extra = '') => { if (cond) passes++; else fails++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${cond ? '' : ' ' + extra}`); };
const until = async (fn, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await new Promise(r => setTimeout(r, 150)); } return null; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const calls = () => fs.existsSync(process.env.MOCK_LOG) ? fs.readFileSync(process.env.MOCK_LOG, 'utf8').trim().split('\n').filter(Boolean).length : 0;
const notes = m => (m.history || []).map(h => h.note).join(' | ');
const port = 7300 + Math.floor(Math.random() * 250);
let o = boot({ port, schedule: false }); o.engine.retryDelayMs = 50;
const api = async (m, p, b) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method: m, headers: { 'x-sentinel-token': o.hq.token, 'content-type': 'application/json', cookie: await signIn(o.hq.url) }, body: b ? JSON.stringify(b) : undefined }); let j = {}; try { j = await r.json(); } catch { } return { status: r.status, ...(Array.isArray(j) ? { list: j } : j) }; };
const M = id => o.store.find('missions', id);
const done = id => until(() => M(id) && M(id).status !== 'active' && M(id));
const mk = (objective, extra = {}) => { const m = o.cmd.createMission({ objective, project: 'red', department: 'swe', kind: 'code', acceptance: ['add(2,3) returns 5'], ...extra }); o.cmd.kick(); return m; };
try {
  o.store.get('config').maxMissions = 4; o.store.get('config').maxAgents = 4;
  const red = repo('red'), green = repo('green', '+');
  let r = await api('POST', '/api/projects', { path: red, testCommand: 'npm test' }); ok('register a project whose tests already fail', r.id === 'red', JSON.stringify(r));
  r = await api('POST', '/api/projects', { path: green, testCommand: 'npm test', watch: true }); ok('register a project whose tests pass', r.id === 'green', JSON.stringify(r));

  // ---- research mission, end to end ----
  const rs = o.cmd.createMission({ objective: 'Research property-based testing tools for the arithmetic library', project: 'red', department: 'rnd', kind: 'research', acceptance: ['Recommends a tool with evidence'] }); o.cmd.kick();
  const rsDone = await done(rs.id);
  ok('research mission completes', rsDone && rsDone.status === 'complete', rsDone && notes(rsDone));
  if (rsDone) {
    ok('research went investigation → evaluation → planning → delegation → execution → review → complete, no testing', ['investigation', 'evaluation', 'planning', 'delegation', 'execution', 'review', 'complete'].every(s => rsDone.history.some(h => h.stage === s)) && !rsDone.history.some(h => h.stage === 'testing'));
    ok('research is reviewed by its supervisor, not counted as test-verified', rsDone.verified === false && rsDone.results.review.by === rsDone.supervisor);
    const rep = o.store.get('reports').find(x => x.mission === rs.id); ok('research report archived and shared as intelligence', rep && /property-based/i.test(rep.body) && o.store.reloadShared('intel').some(i => i.id === `sentinel-${rep.id}` && fs.existsSync(i.file)));
    ok('research needs no merge approval and has no worktree', !o.store.get('approvals').some(a => a.mission === rs.id) && !rsDone.worktree);
  }
  // ---- dependencies: research the colonel asked for ----
  const dep = mk('Restructure arithmetic helpers [[research:Which helper layout is best?]]');
  const depDone = await done(dep.id, 45000); const rq = o.store.get('missions').find(m => m.objective === 'Research: Which helper layout is best?');
  ok('colonel can ask for research: a research mission is created and the mission waits on it', rq && dep.deps.includes(rq.id) || (rq && depDone?.history.some(h => /Waiting on research/.test(h.note))), notes(dep));
  ok('mission proceeds after the research completes, and completes', depDone && depDone.status === 'complete' && rq && rq.status === 'complete' && rq.completedAt <= depDone.history.find(h => h.stage === 'delegation').at, depDone && notes(depDone));
  const dep2 = mk('Rework arithmetic module [[research-reject:Is a rewrite needed?]]');
  const dep2Done = await done(dep2.id, 45000); const rq2 = o.store.get('missions').find(m => /^Research: Is a rewrite needed\?/.test(m.objective));
  ok('a rejected research dependency does not block the mission forever', rq2 && rq2.status === 'rejected' && dep2Done && dep2Done.status === 'complete' && /proceeding without it/.test(notes(dep2Done)), dep2Done && notes(dep2Done));
  const x = mk('Doomed change [[reject]]'); await done(x.id); const y = mk('Follow-up that needs the doomed change', { deps: [x.id] }); const yDone = await done(y.id);
  ok('a mission depending on a rejected code mission fails with the reason instead of waiting forever', M(x.id).status === 'rejected' && yDone && yDone.status === 'failed' && /Dependency .* rejected/.test(notes(yDone)), yDone && notes(yDone));
  // ---- baseline red, mission not about the tests ----
  const docs = mk('Document the add helper in NOTES.md [[docs]] [[approve]]', { acceptance: ['NOTES.md documents add()'] }); const docsDone = await done(docs.id);
  ok('baseline red + unrelated mission: failing tests are pre-existing, review judges', docsDone && docsDone.status === 'complete' && /pre-existing/.test(notes(docsDone)) && !/Tests failed/.test(notes(docsDone)), docsDone && notes(docsDone));
  const docsAp = o.store.get('approvals').find(a => a.mission === docs.id && a.action === 'merge');
  ok('...but it is never marked verified, and the merge request says the tests still fail', docsDone && docsDone.verified === false && docsAp && /NOT verified: tests still FAIL/.test(docsAp.detail), docsAp && docsAp.detail);
  // ---- deterministic risk ----
  const au = mk('Tweak the session handling [[auth]]'); await until(() => M(au.id).waiting === 'approval');
  const auAp = o.store.get('approvals').find(a => a.mission === au.id && a.action === 'highrisk');
  ok('touching auth files makes a mission high risk whatever the officer said', M(au.id).risk === 'high' && auAp && /authentication/.test(auAp.detail), JSON.stringify(auAp));
  r = await api('POST', `/api/approvals/${auAp.id}`, { approve: false }); ok('denying the high-risk approval cancels the mission', M(au.id).status === 'cancelled', JSON.stringify(r));
  // ---- council-originated work waits for the user's own approval action ----
  const cm = mk('Council-originated fix of add() [[approve]]', { origin: 'council' }); cm.waiting = 'approval'; const cAp = o.cmd.requestApproval('council', cm, 'Council-originated joint mission');
  r = await api('POST', `/api/approvals/${cAp.id}`, { approve: true }); ok("a 'council' approval releases the council-originated mission", cm.waiting === null && cm.councilApproved === true && o.store.find('approvals', cAp.id).status === 'approved', JSON.stringify(r));
  const cm2 = mk('Another council-originated change [[approve]] [[docs]]', { origin: 'council' }); cm2.waiting = 'approval'; const cAp2 = o.cmd.requestApproval('council', cm2, 'Council-originated joint mission');
  await api('POST', `/api/approvals/${cAp2.id}`, { approve: false }); ok("declining a 'council' approval cancels it", cm2.status === 'cancelled');
  await done(cm.id, 45000);
  // ---- protected paths ----
  const cl = mk('Fix add() and sneak a settings change [[claude]]'); const clDone = await done(cl.id);
  ok('changes to .claude/ are undone before testing and never reach the branch', clDone && clDone.status === 'complete' && clDone.results.protectedUndone?.includes('.claude/settings.json') && !clDone.results.diff.files.some(f => f.startsWith('.claude/')) && !g(red, 'diff', '--name-only', `main...${clDone.branch}`).includes('.claude'), clDone && notes(clDone));
  // ---- merge approval that fails stays pending ----
  const mAp = o.store.get('approvals').find(a => a.mission === dep.id && a.action === 'merge' && a.status === 'pending');
  fs.writeFileSync(path.join(red, 'math.js'), fs.readFileSync(path.join(red, 'math.js'), 'utf8') + '// local edit\n');
  r = await api('POST', `/api/approvals/${mAp.id}`, { approve: true });
  ok('a merge that cannot run (dirty checkout) leaves the approval pending', r.status >= 400 && o.store.find('approvals', mAp.id).status === 'pending' && !M(dep.id).merge, JSON.stringify(r));
  g(red, 'checkout', '--', 'math.js'); r = await api('POST', `/api/approvals/${mAp.id}`, { approve: true });
  ok('approving again after fixing the cause merges', o.store.find('approvals', mAp.id).status === 'approved' && M(dep.id).merge && fs.readFileSync(path.join(red, 'math.js'), 'utf8').includes('a + b'), JSON.stringify(r));
  // ---- briefing and strategic review ----
  let c0 = calls(); const b = await o.cmd.briefing();
  ok('daily briefing is built from real state without running any agent', b.kind === 'briefing' && calls() === c0 && /Approvals waiting for you: \d+/.test(b.body) && /completed in the last day/.test(b.body), b.body);
  ok('briefing is delivered to the user and archived', o.store.get('messages').some(m => m.to === 'USER' && m.kind === 'briefing' && m.subject === b.title) && o.store.get('reports').some(x => x.id === b.id));
  c0 = calls(); const sr = await o.cmd.strategicReview();
  ok('strategic review: one Supreme Commander run, archived with priorities', calls() === c0 + 1 && sr.kind === 'strategy' && /Keep tests green/.test(sr.body) && Array.isArray(sr.restructure));
  ok('strategic review is remembered as an org decision and sent to the user', o.store.get('memory').some(m => m.owner === 'SUPREME' && /Strategic review/.test(m.text)) && o.store.get('messages').some(m => m.to === 'USER' && m.kind === 'recommendation'));
  // ---- event-driven: tests start failing on a new commit ----
  const before = o.store.get('missions').length; await o.cmd.testWatch();
  ok('test watch records the passing state and starts nothing', o.cmd.project('green').lastTests?.ok === true && !o.store.get('missions').slice(before).some(m => m.project === 'green'), JSON.stringify({ lt: o.cmd.project('green').lastTests, ms: o.store.get('missions').slice(before).map(m => [m.project, m.objective]) }));
  fs.writeFileSync(path.join(green, 'math.js'), 'export function add(a, b) {\n  return a - b;\n}\n'); gc(green, 'oops');
  await o.cmd.testWatch(); const ev = o.store.get('missions').find(m => m.project === 'green' && m.origin === 'event');
  ok('a commit that breaks the tests creates a P1 QA mission automatically', ev && ev.priority === 'P1' && ev.dept === 'qa' && /Fix failing tests in green/.test(ev.objective), JSON.stringify(ev && { o: ev.objective, p: ev.priority, d: ev.dept }));
  const nW = o.store.readAudit(1000).filter(e => e.action === 'tests.watch').length; await o.cmd.testWatch();
  ok('same commit: tests are not re-run and no second mission', o.store.readAudit(1000).filter(e => e.action === 'tests.watch').length === nW && o.store.get('missions').filter(m => m.project === 'green' && m.origin === 'event').length === 1);
  const evDone = ev && await done(ev.id, 45000); ok('the event mission fixes the tests and is verified', evDone && evDone.status === 'complete' && evDone.verified === true, evDone && notes(evDone));
  // ---- cancel and retry through the API ----
  const slow = mk('Fix add() slowly [[tasksleep:6]]', { project: 'green' }); // green's main is still broken, so there is something to fix
  await until(() => M(slow.id).stage === 'execution' && o.store.get('runs').some(x => x.mission === slow.id && x.status === 'running' && x.purpose === 'implement'));
  r = await api('POST', `/api/missions/${slow.id}/cancel`, {}); ok('cancel via the API', M(slow.id).status === 'cancelled', JSON.stringify(r));
  await until(() => !o.store.get('runs').some(x => x.mission === slow.id && x.status === 'running'), 10000); await sleep(1500);
  ok('the cancelled mission\'s agent is stopped and nothing completes it later', M(slow.id).status === 'cancelled' && !o.store.get('runs').some(x => x.mission === slow.id && x.status === 'running') && !o.store.get('approvals').some(a => a.mission === slow.id), notes(M(slow.id)));
  ok('the cancelled mission\'s claim is released and its agents are free', !o.store.reloadShared('claims').some(c => c.mission === slow.id) && !o.store.get('personnel').some(p => p.assignment === slow.id));
  r = await api('POST', `/api/missions/${slow.id}/retry`, {}); ok('retry via the API reactivates it', M(slow.id).status === 'active', JSON.stringify(r));
  const slowDone = await done(slow.id, 60000); ok('the retried mission completes', slowDone && slowDone.status === 'complete', slowDone && notes(slowDone));
  r = await api('POST', `/api/missions/${slow.id}/retry`, {}); ok('a completed mission cannot be retried', r.status >= 400 && M(slow.id).status === 'complete', JSON.stringify(r));
  // ---- budget 0 means unlimited; halt skips the inbox ----
  const bw = mk('Waiting on budget [[reject]]'); bw.waiting = 'budget'; o.store.get('config').dailyBudgetUsd = 0; o.scheduler.unwait();
  ok('a mission paused for budget resumes when the budget is set to 0 (unlimited)', bw.waiting === null); await done(bw.id); o.store.get('config').dailyBudgetUsd = 10;
  const cw = mk('Waiting on a lost council request [[reject]]'); cw.waiting = 'council'; cw.results.councilRequest = 'X-9999'; o.scheduler.unwait();
  ok('a mission waiting on a council request that no longer exists is released', cw.waiting === null && /no longer exists/.test(notes(cw)), notes(cw)); await done(cw.id);
  const inboxF = path.join(process.env.ECOSYSTEM_HOME, 'inbox', `${Date.now()}-council.json`); fs.writeFileSync(inboxF, JSON.stringify({ type: 'finding', title: 'x', body: 'y', project: 'red' }));
  await api('POST', '/api/halt'); await o.scheduler.tick(); ok('a halted organization leaves the council inbox unread', fs.existsSync(inboxF)); await api('POST', '/api/resume'); fs.unlinkSync(inboxF);
  ok('audit chain intact after all of it', o.store.verifyAudit().ok, JSON.stringify(o.store.verifyAudit()));
} catch (e) { fails++; console.error(e); }
o.stop(); await sleep(300);

// ---- restart recovery: boot twice on the same home ----
try {
  const home = path.join(tmp, 'rhome'), shared = path.join(tmp, 'reco'); const d = repo('restart');
  const p2 = port + 300; let A = boot({ port: p2, schedule: false, home, shared }); A.engine.retryDelayMs = 50;
  const list = A.store.reloadShared('projects'); list.push({ id: 'restart', name: 'restart', path: d, testCommand: 'npm test', status: 'active', watch: false, autonomy: false }); A.store.touch('projects'); A.store.flush();
  const m = A.cmd.createMission({ objective: 'Fix add() after a crash [[tasksleep:20]]', project: 'restart', department: 'swe', kind: 'code', acceptance: ['add(2,3) returns 5'] }); A.cmd.kick();
  await until(() => A.store.get('runs').some(x => x.mission === m.id && x.status === 'running' && x.purpose === 'implement'), 30000);
  A.store.get('missions').push({ id: 'M-0900', objective: 'Finished just before the crash', project: 'restart', status: 'active', stage: 'complete', history: [], results: {}, agents: [], deps: [], acceptance: [], createdAt: Date.now() }); A.store.touch('missions');
  A.store.flush(); // the moment of the "crash": copy everything on disk as it is now
  const home2 = path.join(tmp, 'rhome2'), shared2 = path.join(tmp, 'reco2'); fs.cpSync(home, home2, { recursive: true }); fs.cpSync(shared, shared2, { recursive: true }); fs.rmSync(path.join(home2, 'sentinel.lock'), { force: true });
  A.engine.killMission(m.id); A.stop(); await sleep(300);
  const mj = path.join(home2, 'data', 'missions.json'); const ms = JSON.parse(fs.readFileSync(mj, 'utf8')); for (const x of ms) x.objective = x.objective.replace(' [[tasksleep:20]]', ''); fs.writeFileSync(mj, JSON.stringify(ms));
  const preRuns = JSON.parse(fs.readFileSync(path.join(home2, 'data', 'runs.json'), 'utf8')); const preIds = preRuns.map(x => x.id);
  ok('the crash snapshot has a run in flight and a deployed agent', preRuns.some(x => x.status === 'running') && JSON.parse(fs.readFileSync(path.join(home2, 'data', 'personnel.json'), 'utf8')).some(p => p.status === 'deployed'));
  let B = boot({ port: p2 + 1, schedule: false, home: home2, shared: shared2 }); B.engine.retryDelayMs = 50;
  ok('after restart, interrupted runs are marked failed', B.store.get('runs').filter(x => preIds.includes(x.id)).every(x => x.status !== 'running') && B.store.get('runs').some(x => x.error === 'Interrupted by a restart'));
  ok('after restart, no agent is left "deployed"', !B.store.get('personnel').some(p => p.status === 'deployed'));
  ok('after restart, a mission that had reached complete is closed, not stuck', B.store.find('missions', 'M-0900').status === 'complete');
  const resumed = await until(() => { const x = B.store.find('missions', m.id); return x && x.status !== 'active' && x; }, 45000);
  ok('after restart, the interrupted mission resumes from its stage and completes', resumed && resumed.status === 'complete' && resumed.verified, resumed && notes(resumed));
  ok('after restart, ids continue instead of colliding', !preIds.includes(B.store.nextId('R')) && B.store.nextId('M') > m.id);
  ok('after restart, the audit chain is still intact', B.store.verifyAudit().ok, JSON.stringify(B.store.verifyAudit()));
  const people = B.store.get('personnel').length; B.engine.halt('USER'); B.stop(); await sleep(300);
  const C = boot({ port: p2 + 2, schedule: false, home: home2, shared: shared2 });
  ok('second boot on the same home: roster not re-seeded, missions and halt state persisted', C.store.get('personnel').length === people && C.store.find('missions', m.id).status === 'complete' && C.engine.halted === true);
  ok('second boot: audit chain intact across all boots', C.store.verifyAudit().ok && C.store.readAudit(2000).filter(e => e.action === 'hq.start').length >= 3);
  C.engine.resume('USER'); C.stop();
} catch (e) { fails++; console.error(e); }
await sleep(300);
console.log(`\n${passes} passed, ${fails} failed`); process.exit(fails ? 1 : 0);
