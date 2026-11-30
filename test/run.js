// End-to-end tests. Uses a real git repository, real worktrees, real test runs and the real HQ API;
// only the model is replaced by test/mock-claude.js.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-test-'));
process.env.SENTINEL_HOME = path.join(tmp, 'home'); process.env.ECOSYSTEM_HOME = path.join(tmp, 'eco'); process.env.SENTINEL_CLAUDE_BIN = path.join(here, 'mock-claude.js'); process.env.MOCK_LOG = path.join(tmp, 'calls.jsonl'); process.env.MOCK_STATE = tmp; process.env.SENTINEL_AGENT_ENV = 'MOCK_*';
const g = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
function repo(name) { const d = path.join(tmp, name); fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'math.js'), 'export function add(a, b) {\n  return a - b;\n}\n'); fs.writeFileSync(path.join(d, 'test.js'), "import { add } from './math.js';\nif (add(2, 3) !== 5) { console.error('add(2,3) should be 5, got ' + add(2, 3)); process.exit(1); }\nconsole.log('ok');\n"); fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node test.js' } })); g(d, 'init', '-q', '-b', 'main'); g(d, '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.'); g(d, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'); return d; }
const { signIn } = await import('./session.js');
const { boot } = await import('../src/app.js');
const { signMessage } = await import('../src/liaison.js');
const port = 7600 + Math.floor(Math.random() * 300);
const o = boot({ port, schedule: false });
const T = o.hq.token; let fails = 0, passes = 0;
const api = async (m, p, b) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method: m, headers: { 'x-sentinel-token': T, 'content-type': 'application/json', cookie: await signIn(o.hq.url) }, body: b ? JSON.stringify(b) : undefined }); const j = await r.json(); return { status: r.status, ...(Array.isArray(j) ? { list: j } : j) }; };
// the same call made with only the access token (what code that read ~/.sentinel/token could do), or with a made-up session cookie
const bare = async (m, p, b, cookie) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method: m, headers: { 'x-sentinel-token': T, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: b ? JSON.stringify(b) : undefined }); let j = {}; try { j = await r.json(); } catch { } return { status: r.status, ...j }; };
const ok = (name, cond, extra = '') => { if (cond) passes++; else fails++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${cond ? '' : ' ' + extra}`); };
const until = async (fn, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await new Promise(r => setTimeout(r, 150)); } return null; };
const mission = id => o.store.find('missions', id);
try {
  // ---- phase 1: organization ----
  const ppl = o.store.get('personnel');
  ok('hierarchy founded', ppl.length >= 30 && ppl.some(p => p.rank === 'SUPREME') && ppl.filter(p => p.rank === 'COLONEL').length === 7, ppl.length);
  ok('13 departments with commanders', o.store.get('departments').length === 13 && o.store.get('departments').every(d => o.store.find('personnel', d.commander)));
  ok('every member reports to an existing superior', ppl.every(p => !p.superior || o.store.find('personnel', p.superior)));
  ok('distinct instructions for every member', new Set(ppl.map(p => p.instructions)).size === ppl.length);
  ok('API rejects missing token', (await fetch(`http://127.0.0.1:${port}/api/state`)).status === 401);
  // ---- HQ browser sessions: the token alone can't approve or change settings ----
  {
    ok('the start link carries a sign-in key that is not the token', /[?&]key=[\w-]{20,}/.test(o.hq.url) && !o.hq.url.split('key=')[1].includes(T));
    const tk = await bare('GET', '/api/session'); ok('token alone: session reports not signed in and never reveals the sign-in key', tk.status === 200 && tk.signedIn === false && !JSON.stringify(tk).includes(o.hq.url.split('key=')[1]), JSON.stringify(tk));
    ok('signed-in browser: session reports signed in', (await api('GET', '/api/session')).signedIn === true);
    ok('the token file holds only the token', fs.readFileSync(path.join(process.env.SENTINEL_HOME, 'token'), 'utf8').trim() === T && !fs.readdirSync(process.env.SENTINEL_HOME).some(f => { try { return fs.statSync(path.join(process.env.SENTINEL_HOME, f)).isFile() && fs.readFileSync(path.join(process.env.SENTINEL_HOME, f), 'utf8').includes(o.hq.url.split('key=')[1]); } catch { return false; } }));
    const wrong = await fetch(`http://127.0.0.1:${port}/?token=${T}&key=not-the-key`, { redirect: 'manual' }); ok('a sign-in link with the wrong key is refused and sets no cookie', wrong.status === 401 && !wrong.headers.getSetCookie().length);
    const viewOnly = await fetch(`http://127.0.0.1:${port}/?token=${T}`, { redirect: 'manual' }); ok('a token-only link still opens HQ, without a browser session', viewOnly.status === 302 && viewOnly.headers.getSetCookie().every(c => !c.startsWith('ss=')));
    ok('settings: refused with the token alone', (await bare('POST', '/api/config', { autonomy: 'full' })).status === 403 && o.store.get('config').autonomy !== 'full');
    ok('settings: refused with a made-up session cookie', (await bare('POST', '/api/config', { autonomy: 'full' }, 'ss=forged-session-value-forged-session')).status === 403);
    ok('settings: sandbox accepts auto or off from a signed-in browser', (await api('POST', '/api/config', { sandbox: 'off' })).sandbox === 'off' && (await api('POST', '/api/config', { sandbox: 'auto' })).sandbox === 'auto' && (await api('POST', '/api/config', { sandbox: 'maybe' })).status === 400);
    const a0 = o.cmd.requestApproval('merge', null, 'session test');
    ok('approving: refused with the token alone', (await bare('POST', `/api/approvals/${a0.id}`, { approve: true })).status === 403 && o.store.find('approvals', a0.id).status === 'pending');
    ok('denying: allowed with the token alone (always safe; `sentinel deny` uses it)', (await bare('POST', `/api/approvals/${a0.id}`, { approve: false })).approval?.status === 'denied');
  }
  // ---- phase 2: personnel management ----
  let r = await api('POST', '/api/personnel', { callsign: 'Meridian', specialization: 'Accessibility', dept: 'fe', superior: 'CPT-FE', profile: 'engineer', model: 'haiku', skills: ['WCAG'], instructions: 'Fix accessibility issues.' });
  ok('recruit an agent', r.id === 'AG-MERIDIAN' && r.status === 'active', JSON.stringify(r));
  ok('duplicate callsign refused', (await api('POST', '/api/personnel', { callsign: 'MERIDIAN', specialization: 'x', dept: 'fe', superior: 'CPT-FE', profile: 'engineer', instructions: 'x' })).status === 400);
  r = await api('POST', '/api/personnel/AG-MERIDIAN/promote'); ok('promote', r.rank === 'LIEUTENANT');
  r = await api('POST', '/api/personnel/AG-MERIDIAN/deactivate'); ok('deactivate', r.status === 'inactive');
  ok('cannot deactivate the Supreme Commander', (await api('POST', '/api/personnel/SUPREME/deactivate')).status === 400);
  // ---- phase 3: projects, orders, the full mission pipeline ----
  const d1 = repo('demo');
  r = await api('POST', '/api/projects', { path: d1, testCommand: 'npm test', objective: 'Arithmetic library' }); ok('register project', r.id === 'demo', JSON.stringify(r));
  ok('non-git folder refused', (await api('POST', '/api/projects', { path: tmp })).status === 400);
  ok('turning a project\'s autonomy off works with the token alone', (await bare('POST', '/api/projects/demo', { autonomy: false })).autonomy === false);
  ok('turning it back on needs the browser session', (await bare('POST', '/api/projects/demo', { autonomy: true })).status === 403 && (await api('POST', '/api/projects/demo', { autonomy: true })).autonomy === true);
  ok('letting tests use localhost needs the browser session', (await bare('POST', '/api/projects/demo', { testLoopback: true })).status === 403 && (await api('POST', '/api/projects/demo', { testLoopback: true })).testLoopback === true && (await api('POST', '/api/projects/demo', { testLoopback: false })).testLoopback === false);
  r = await api('POST', '/api/order', { text: 'Fix the failing tests in demo' }); ok('order accepted', !!r.accepted);
  const m1 = await until(() => o.store.get('missions').find(m => m.status === 'complete'), 30000);
  ok('mission completed', !!m1, JSON.stringify(o.store.get('missions').map(m => [m.id, m.status, m.stage, (m.history || []).slice(-1)[0]?.note])));
  if (m1) {
    ok('went through every stage', ['investigation', 'evaluation', 'planning', 'delegation', 'execution', 'testing', 'review', 'complete'].every(s => m1.history.some(h => h.stage === s)), m1.history.map(h => h.stage).join(','));
    ok('verified by tests (baseline failed, after passed)', m1.verified && m1.results.tests.ok && m1.results.baseline.ok === false);
    ok('real diff on its own branch', m1.results.diff.files.includes('math.js') && g(d1, 'branch', '--list', m1.branch).includes(m1.branch));
    ok("user's checkout untouched before approval", fs.readFileSync(path.join(d1, 'math.js'), 'utf8').includes('a - b'));
    const ap = o.store.get('approvals').find(a => a.mission === m1.id && a.action === 'merge'); ok('merge waits for approval', ap && ap.status === 'pending');
    r = await api('POST', `/api/approvals/${ap.id}`, { approve: true }); ok('approve merge', r.approval && r.approval.status === 'approved', JSON.stringify(r));
    ok('merged into main', fs.readFileSync(path.join(d1, 'math.js'), 'utf8').includes('a + b') && execFileSync('npm', ['test'], { cwd: d1, encoding: 'utf8' }).includes('ok'));
    r = await api('POST', `/api/missions/${m1.id}/rollback`); ok('rollback needs approval', r.action === 'rollback' && r.status === 'pending');
    await api('POST', `/api/approvals/${r.id}`, { approve: true }); ok('rollback reverts', fs.readFileSync(path.join(d1, 'math.js'), 'utf8').includes('a - b'));
    const agent = o.store.find('personnel', 'AG-FS'); ok('agent credited only for verified work', agent.perf.verified === 1 && agent.perf.failed === 0);
    ok('agent remembers the lesson', o.store.get('memory').some(x => x.owner === 'AG-FS' && x.kind === 'lesson'));
    ok('orders and reports flowed both ways', ['order', 'report', 'review'].every(k => o.store.get('messages').some(x => x.mission === m1.id && x.kind === k)));
    ok('claim released after completion', !o.store.reloadShared('claims').some(c => c.mission === m1.id));
  }
  // permissions handed to Claude Code
  const calls = fs.readFileSync(process.env.MOCK_LOG, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const eng = calls.find(c => c.head.startsWith('Task for')), off = calls.find(c => c.head.startsWith('You supervise'));
  ok('engineers can edit; officers are read-only', eng.tools.includes('Edit') && !off.tools.includes('Edit') && !off.tools.includes('Write'));
  ok('engineers work in the worktree, not the checkout', eng.cwd.includes(path.join('home', 'workspaces')));
  ok('different models per role', new Set(calls.map(c => c.model)).size >= 2);
  // duplicate detection
  const before = o.store.get('missions').length; o.cmd.createMission({ objective: 'Fix add() so it returns a + b', project: 'demo', department: 'swe', kind: 'code', acceptance: ['x'] }); ok('duplicate mission not created', o.store.get('missions').length === before);
  // ---- rework: tests fail first, agents fix it ----
  const d2 = repo('demo2'); await api('POST', '/api/projects', { path: d2, testCommand: 'npm test' }); process.env.MOCK_FAIL_FIRST = '1';
  const m2 = o.cmd.createMission({ objective: 'Repair arithmetic in demo2', project: 'demo2', department: 'swe', kind: 'code', acceptance: ['tests pass'] }); o.cmd.kick();
  await until(() => mission(m2.id).status !== 'active', 30000); delete process.env.MOCK_FAIL_FIRST;
  ok('failed tests sent work back, then it passed', mission(m2.id).status === 'complete' && mission(m2.id).history.some(h => /Tests failed/.test(h.note)), mission(m2.id).history.map(h => h.note).join(' | '));
  // ---- officer rejection ----
  process.env.MOCK_REJECT = '1'; const m3 = o.cmd.createMission({ objective: 'Rewrite everything in Rust', project: 'demo2', department: 'swe', kind: 'code', acceptance: ['x'] }); o.cmd.kick();
  await until(() => mission(m3.id).status !== 'active'); delete process.env.MOCK_REJECT; ok('colonel can reject a mission', mission(m3.id).status === 'rejected');
  // ---- high risk needs approval ----
  process.env.MOCK_HIGHRISK = '1'; const m4 = o.cmd.createMission({ objective: 'Change authentication flow', project: 'demo2', department: 'swe', kind: 'code', acceptance: ['x'] }); o.cmd.kick();
  await until(() => mission(m4.id).waiting === 'approval'); delete process.env.MOCK_HIGHRISK; ok('high-risk mission waits for the user', mission(m4.id).waiting === 'approval' && o.store.get('approvals').some(a => a.mission === m4.id && a.action === 'highrisk'));
  await api('POST', `/api/missions/${m4.id}/cancel`);
  // ---- phase 4: reconnaissance, backlog, autonomy ----
  o.store.get('config').autonomy = 'assisted';
  const rc = await o.cmd.recon('demo', 'test'); ok('reconnaissance produced evidence-backed proposals', rc.proposals.length === 2 && rc.proposals.every(p => p.evidence));
  ok('engineering evaluated and scored them', rc.proposals.every(p => o.store.find('proposals', p.id).evaluation));
  ok('best low-risk proposal became a mission automatically', o.store.get('missions').some(m => m.proposal === rc.proposals[0].id));
  ok('rejected proposal stays out', o.store.find('proposals', rc.proposals[1].id).status === 'rejected');
  const rc2 = await o.cmd.recon('demo', 'test'); ok('same findings are not reported twice', rc2.proposals.length === 0);
  // ---- phase 7: council liaison ----
  const req = await o.liaison.requestCouncil({ topic: 'How should arithmetic helpers be structured?', project: 'demo', mode: 'brainstorm' });
  const ans = await until(() => o.liaison.requests().find(x => x.id === req.id && x.status === 'answered'));
  ok('council request answered through a real council session folder', ans && ans.response.session && fs.existsSync(path.join(ans.response.session, 'synthesis.md')));
  ok('council session records left untouched', ans && fs.readFileSync(path.join(ans.response.session, 'synthesis.md'), 'utf8').startsWith('# Synthesis'));
  // the envoy signs every inbox message (HMAC with envoy.key) and writes the .sig before the message
  { const raw = JSON.stringify({ type: 'finding', title: 'add() returns the wrong result in demo2', body: 'Skeptic found math.js returns a - b', project: 'demo2', priority: 'P2', author: 'Steward' }); const key = fs.readFileSync(path.join(process.env.ECOSYSTEM_HOME, 'envoy.key'), 'utf8').trim(); const f = path.join(process.env.ECOSYSTEM_HOME, 'inbox', `${Date.now()}-council.json`); fs.writeFileSync(f + '.sig', signMessage(key, raw)); fs.writeFileSync(f, raw); }
  await o.liaison.pollInbox(); const inbound = o.liaison.requests().find(x => x.from === 'council');
  ok('council finding evaluated and accepted as a joint mission', inbound && inbound.status === 'accepted' && inbound.joint && inbound.responsibilities, JSON.stringify(inbound));
  // council claims block conflicting work
  // the council writes its own claim straight into claims.json (Sentinel's store never writes council entries)
  const claimsFile = path.join(process.env.ECOSYSTEM_HOME, 'claims.json'); const onDisk = JSON.parse(fs.existsSync(claimsFile) ? fs.readFileSync(claimsFile, 'utf8') || '[]' : '[]'); onDisk.push({ org: 'council', project: 'demo', mission: 'council-x', objective: 'Council edits math.js', files: ['math.js'] }); fs.writeFileSync(claimsFile, JSON.stringify(onDisk)); o.store.reloadShared('claims');
  const m5 = o.cmd.createMission({ objective: 'Tidy math helpers in demo', project: 'demo', department: 'swe', kind: 'code', acceptance: ['tidy'] }); o.cmd.kick();
  await until(() => mission(m5.id).waiting === 'conflict'); ok('waits instead of colliding with council work', mission(m5.id).waiting === 'conflict');
  const cl2 = o.store.reloadShared('claims').filter(c => c.org !== 'council'); fs.writeFileSync(path.join(process.env.ECOSYSTEM_HOME, 'claims.json'), JSON.stringify(cl2)); o.store.reloadShared('claims'); o.scheduler.unwait(); o.cmd.kick();
  await until(() => !mission(m5.id).waiting && mission(m5.id).stage !== 'delegation'); ok('resumes once the council releases its claim', mission(m5.id).waiting === null);
  o.liaison.scanSessions(); ok('council sessions shared as intelligence', o.store.reloadShared('intel').some(i => i.org === 'council' || i.org === 'sentinel'));
  // ---- phase 6: security: halt, budget, audit ----
  r = await api('POST', '/api/halt'); ok('emergency halt', r.halted && o.engine.halted);
  let threw = null; try { await o.engine.run(o.store.find('personnel', 'AG-FS'), 'x'); } catch (e) { threw = e.code; } ok('no agent can run while halted', threw === 'halted');
  await api('POST', '/api/resume');
  o.store.get('config').dailyBudgetUsd = 0.0001; threw = null; try { await o.engine.run(o.store.find('personnel', 'AG-FS'), 'x'); } catch (e) { threw = e.code; } ok('budget stops new runs', threw === 'budget'); o.store.get('config').dailyBudgetUsd = 10;
  process.env.MOCK_DOWN = '1'; threw = null; const t0 = Date.now(); try { await o.engine.run(o.store.find('personnel', 'COL-LOG'), 'x', { timeoutMs: 5000 }); } catch (e) { threw = e.message; } delete process.env.MOCK_DOWN; ok('failing agent errors cleanly without crashing the organization', !!threw && o.store.get('runs').some(x => x.status === 'failed'));
  const au = await api('GET', '/api/audit'); ok('audit log intact and hash-chained', au.integrity.ok && au.entries.length > 30, JSON.stringify(au.integrity));
  // ---- phase 8: performance ----
  r = await api('GET', '/api/report'); ok('performance report from real data', r.totals.verified >= 2 && r.agents[0].score > 0 && r.totals.spendUsd > 0);
  // state endpoint used by HQ
  r = await api('GET', '/api/state'); ok('HQ state', r.supreme.callsign === 'ZENITH' && r.departments.length === 13 && Array.isArray(r.council.requests));
  r = await fetch(`http://127.0.0.1:${port}/app.js`, { headers: { cookie: `st=${T}` } }); ok('HQ app served', r.status === 200);
} catch (e) { fails++; console.error(e); }
o.stop(); await new Promise(r => setTimeout(r, 300));
console.log(`\n${passes} passed, ${fails} failed`); process.exit(fails ? 1 : 0);
