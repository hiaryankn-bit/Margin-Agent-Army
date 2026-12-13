// Focused tests for the runtime: store (shared-file merging, locks, audit chain), memory, engine
// (semaphore, retries, timeouts, env, permissions), workspace (worktrees, merges, test commands), org
// profiles and the single-instance lock. Agents are test/mock-claude.js; git and processes are real.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-unit-'));
Object.assign(process.env, { SENTINEL_HOME: path.join(tmp, 'home'), ECOSYSTEM_HOME: path.join(tmp, 'eco'), SENTINEL_CLAUDE_BIN: path.join(here, 'mock-claude.js'), MOCK_LOG: path.join(tmp, 'calls.jsonl'), MOCK_STATE: tmp, SENTINEL_AGENT_ENV: 'MOCK_*' });
const { Store, withLock } = await import('../src/store.js');
const { seedOrg, PROFILES, FORBIDDEN, testCommandRule, denyRules } = await import('../src/org.js');
const { Engine, agentEnv } = await import('../src/engine.js');
const mem = await import('../src/memory.js');
const ws = await import('../src/workspace.js');
const sbx = await import('../src/sandbox.js');
let passes = 0, fails = 0;
const ok = (name, cond, extra = '') => { if (cond) passes++; else fails++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${cond ? '' : ' ' + extra}`); };
const g = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const gc = (cwd, msg) => { g(cwd, 'add', '-A'); g(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', msg); };
function repo(name, branch = 'main') { const d = path.join(tmp, name); fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'a.txt'), 'one\ntwo\nthree\n'); g(d, 'init', '-q', '-b', branch); gc(d, 'init'); return d; }
const calls = () => fs.existsSync(process.env.MOCK_LOG) ? fs.readFileSync(process.env.MOCK_LOG, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
const sleep = ms => new Promise(r => setTimeout(r, ms));
let n = 0; const fresh = () => { n++; return new Store(path.join(tmp, 'h' + n), path.join(tmp, 'e' + n)); };

try {
  // ---------- store: shared files ----------
  {
    const s = fresh(); const f = path.join(s.shared, 'projects.json');
    fs.writeFileSync(f, JSON.stringify([{ id: 'p1', name: 'one' }])); const list = s.reloadShared('projects'); const held = list[0];
    s.reloadShared('projects'); held.lastTests = { ok: true }; s.touch('projects'); s.flush();
    ok('reloadShared keeps record identity, so a held record is still saved', JSON.parse(fs.readFileSync(f, 'utf8'))[0].lastTests?.ok === true);
    // the other organization adds a project while Sentinel edits its own copy of p1
    const disk = JSON.parse(fs.readFileSync(f, 'utf8')); disk.push({ id: 'p2', name: 'theirs' }); fs.writeFileSync(f, JSON.stringify(disk));
    held.name = 'renamed'; s.touch('projects'); s.flush(); const after = JSON.parse(fs.readFileSync(f, 'utf8'));
    ok('projects: read-merge-write keeps a concurrently added record and applies our edit', after.length === 2 && after.find(p => p.id === 'p2') && after.find(p => p.id === 'p1').name === 'renamed', JSON.stringify(after));
    // claims: only Sentinel's own entries are ever written from memory
    const cf = path.join(s.shared, 'claims.json'); fs.writeFileSync(cf, JSON.stringify([{ org: 'council', mission: 'c1', project: 'p1', files: [] }]));
    const cl = s.reloadShared('claims'); cl.push({ org: 'sentinel', mission: 'M-1', project: 'p1', files: [] }); cl[0].files = ['tampered']; cl.push({ org: 'council', mission: 'c-fake', project: 'p1' });
    const d2 = JSON.parse(fs.readFileSync(cf, 'utf8')); d2.push({ org: 'council', mission: 'c2', project: 'p1', files: [] }); fs.writeFileSync(cf, JSON.stringify(d2));
    s.touch('claims'); s.flush(); const cd = JSON.parse(fs.readFileSync(cf, 'utf8'));
    ok('claims: council entries come from disk (never altered or invented by Sentinel), Sentinel entries from memory', cd.length === 3 && cd.some(c => c.mission === 'c2') && !cd.some(c => c.mission === 'c-fake') && cd.find(c => c.mission === 'c1').files.length === 0 && cd.some(c => c.mission === 'M-1'), JSON.stringify(cd));
    // a shared file that doesn't parse is never overwritten
    fs.writeFileSync(cf, '[{"org":"council", BROKEN'); s.get('claims').push({ org: 'sentinel', mission: 'M-2', project: 'p1' }); s.touch('claims'); s.flush();
    ok('a shared file that fails to parse is never overwritten', fs.readFileSync(cf, 'utf8') === '[{"org":"council", BROKEN' && s.dirty.has('claims'));
    ok('reloading an unparseable shared file keeps the last good copy', s.reloadShared('claims').some(c => c.mission === 'M-1'));
    fs.writeFileSync(cf, '[]'); s.flush(); ok('the write goes through once the file parses again', JSON.parse(fs.readFileSync(cf, 'utf8')).some(c => c.mission === 'M-2'));
    // the lock is honoured
    fs.mkdirSync(cf + '.lock'); s.get('claims').push({ org: 'sentinel', mission: 'M-3', project: 'p1' }); s.touch('claims'); const t0 = Date.now(); s.flush();
    ok('a held lock blocks the write (no write without the lock)', !fs.readFileSync(cf, 'utf8').includes('M-3') && Date.now() - t0 >= 9000, Date.now() - t0);
    fs.rmdirSync(cf + '.lock'); s.flush(); ok('the write lands after the lock is released', fs.readFileSync(cf, 'utf8').includes('M-3'));
    fs.mkdirSync(cf + '.lock'); const old = new Date(Date.now() - 60e3); fs.utimesSync(cf + '.lock', old, old); let got = false; withLock(cf, () => { got = true; });
    ok('a stale lock (older than 30 s) is taken over', got && !fs.existsSync(cf + '.lock'));
    // the locked API the liaison uses: read under the lock, change in place, write, refresh memory
    const rf = path.join(s.shared, 'requests.json'); fs.writeFileSync(rf, JSON.stringify([{ id: 'C-abc', from: 'council' }])); const reqs = s.reloadShared('requests'); const heldReq = reqs[0];
    const got2 = s.mutateShared('requests', arr => { arr.push({ id: 'X-0001', from: 'sentinel' }); arr[0].seen = true; return arr.length; });
    ok('mutateShared: fn result returned, file written, memory refreshed with the same objects', got2 === 2 && JSON.parse(fs.readFileSync(rf, 'utf8')).length === 2 && s.get('requests').length === 2 && heldReq.seen === true && s.get('requests')[0] === heldReq);
    fs.writeFileSync(rf, '{broken'); let mthrew = null; try { s.mutateShared('requests', arr => arr.push({ id: 'X-0002' })); } catch (x) { mthrew = x.message; }
    ok('mutateShared never writes a file that does not parse', /doesn't parse/.test(mthrew || '') && fs.readFileSync(rf, 'utf8') === '{broken'); fs.writeFileSync(rf, '[]');
    fs.mkdirSync(rf + '.lock'); mthrew = null; try { s.mutateShared('requests', arr => arr.push({ id: 'X-0003' })); } catch (x) { mthrew = x.message; } fs.rmdirSync(rf + '.lock');
    ok('mutateShared waits for the lock and gives up without writing', /locked/.test(mthrew || '') && !fs.readFileSync(rf, 'utf8').includes('X-0003'));
    s.get('requests').push({ id: 'X-9999', from: 'sentinel' }); s.touch('requests'); s.flush();
    ok('the store never writes requests.json (the liaison owns it)', !fs.existsSync(path.join(s.shared, 'requests.json')) || !fs.readFileSync(path.join(s.shared, 'requests.json'), 'utf8').includes('X-9999'));
    s.flush();
  }
  // ---------- settings the access token alone may change (server.js loosening) ----------
  {
    const { loosening } = await import('../src/server.js');
    const cfg = { autonomy: 'assisted', autonomous: true, jointReview: false, sandbox: 'off', dailyBudgetUsd: 10, maxAgents: 2, maxMissions: 2, maxAutoMissionsPerDay: 2 };
    ok('tightening: lower limits, less autonomy, schedule off, joint review on, sandbox auto', loosening({ autonomy: 'manual', autonomous: false, jointReview: true, sandbox: 'auto', dailyBudgetUsd: 5, maxAgents: 1, maxMissions: 1, maxAutoMissionsPerDay: 0, agentTimeoutMin: 10 }, cfg).length === 0);
    ok('the same value again is not loosening', loosening({ autonomy: 'assisted', maxAgents: 2, dailyBudgetUsd: 10 }, cfg).length === 0);
    ok('loosening: more autonomy, higher limits, schedule on, joint review off, sandbox off', loosening({ autonomy: 'full', maxAgents: 3, maxMissions: 3, maxAutoMissionsPerDay: 3, agentTimeoutMin: 30, autonomous: true, jointReview: false, sandbox: 'off' }, cfg).length === 8);
    ok('a budget of 0 (no limit) is loosening; any budget tightens an unlimited one', loosening({ dailyBudgetUsd: 0 }, cfg).join() === 'dailyBudgetUsd' && loosening({ dailyBudgetUsd: 400 }, { dailyBudgetUsd: 0 }).length === 0);
    ok('defaults apply when a setting was never saved (budget 10, 2 agents, 25 min, assisted)', loosening({ dailyBudgetUsd: 11, maxAgents: 3, agentTimeoutMin: 26, autonomy: 'full' }, {}).length === 4 && loosening({ dailyBudgetUsd: 10, maxAgents: 2, agentTimeoutMin: 25, autonomy: 'assisted' }, {}).length === 0);
    ok('schedule hours and unknown keys always need the browser session', loosening({ reconHour: 3, briefingHour: 7, claudeBin: '/bin/sh' }, cfg).length === 3);
  }
  // ---------- store: ids, permissions, audit ----------
  {
    const s = fresh(); s.insert('missions', { id: s.nextId('M') }); s.insert('missions', { id: s.nextId('M') }); s.flush();
    fs.unlinkSync(path.join(s.dataDir, 'meta.json')); const s2 = new Store(s.home, s.shared);
    ok('ids are never reused even if meta.json is lost', s2.nextId('M') === 'M-0003');
    ok('state is private: home 0700, data files 0600', (fs.statSync(s.home).mode & 0o777) === 0o700 && (fs.statSync(path.join(s.dataDir, 'missions.json')).mode & 0o777) === 0o600);
    for (let i = 0; i < 5; i++) s2.audit('t', 'x' + i, { i });
    ok('audit chain verifies', s2.verifyAudit().ok && s2.verifyAudit().entries === 5);
    const af = s2.auditFile; const good = fs.readFileSync(af, 'utf8'); const lines = good.trim().split('\n');
    fs.writeFileSync(af, lines.map((l, i) => i === 2 ? l.replace('"x2"', '"x9"') : l).join('\n') + '\n'); ok('an altered entry is detected', !s2.verifyAudit().ok);
    fs.writeFileSync(af, [...lines.slice(0, 2), 'not json at all', ...lines.slice(2)].join('\n') + '\n'); ok('an unparseable line is a failure, not ignored', !s2.verifyAudit().ok && /unreadable/.test(s2.verifyAudit().reason));
    // `sentinel audit` reads the same files without HQ: it lists entries, and --verify exits 1 when the chain is broken
    { const cli = (...a) => { try { return { code: 0, out: execFileSync(process.execPath, [path.join(here, '..', 'bin', 'sentinel.js'), 'audit', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, SENTINEL_HOME: s.home } }) }; } catch (e) { return { code: e.status, out: String(e.stdout) + String(e.stderr) }; } };
      fs.writeFileSync(af, good); let c = cli('--limit', '3');
      ok('sentinel audit: lists the latest entries oldest first and reports the chain intact (no HQ needed)', c.code === 0 && /x2[\s\S]*x3[\s\S]*x4/.test(c.out) && !/ x1 /.test(c.out) && /intact: 5 entries/.test(c.out), c.out);
      fs.writeFileSync(af, lines.map((l, i) => i === 2 ? l.replace('"x2"', '"x9"') : l).join('\n') + '\n'); c = cli('--verify');
      ok('sentinel audit --verify: exits 1 and names the altered entry', c.code === 1 && /BROKEN at entry 2: entry altered/.test(c.out) && !/x4/.test(c.out), c.out);
      c = (() => { try { execFileSync(process.execPath, [path.join(here, '..', 'bin', 'sentinel.js'), 'audit'], { stdio: 'pipe', env: { ...process.env, SENTINEL_HOME: path.join(tmp, 'nowhere') } }); return 0; } catch (e) { return e.status; } })();
      ok('sentinel audit: no log yet is an error, not "intact"', c === 1); }
    fs.writeFileSync(af, lines.slice(0, 4).join('\n') + '\n'); ok('truncating the tail is detected through the head anchor', !s2.verifyAudit().ok && /truncated/.test(s2.verifyAudit().reason));
    fs.writeFileSync(af, good + '{"at":"2026-01-01","actor":"t","act'); const s3 = new Store(s.home, s.shared); s3.audit('t', 'after-crash');
    ok('a torn last line (crash mid-append) is set aside and the chain continues', s3.verifyAudit().ok && s3.verifyAudit().entries === 7 && fs.readdirSync(path.dirname(af)).some(f => f.startsWith('audit.jsonl.torn-')), JSON.stringify(s3.verifyAudit()));
    s.flush(); s2.flush(); s3.flush();
  }
  // ---------- store: orders moved out of meta.orders into their own collection ----------
  {
    const s = fresh(); s.flush(); const mf = path.join(s.dataDir, 'meta.json'), of = path.join(s.dataDir, 'orders.json');
    const old = [{ id: 'ORD-0001', text: 'first', at: 1, status: 'done' }, { id: 'ORD-0002', text: 'second', at: 2, status: 'interpreting' }];
    fs.writeFileSync(mf, JSON.stringify({ seq: { M: 4 }, halted: false, orders: old }));
    const s2 = new Store(s.home, s.shared); const meta2 = JSON.parse(fs.readFileSync(mf, 'utf8'));
    ok('old meta.orders move into orders.json and leave meta.json at once', s2.get('orders').map(o => o.id).join() === 'ORD-0001,ORD-0002' && JSON.parse(fs.readFileSync(of, 'utf8')).length === 2 && !('orders' in meta2) && !('orders' in s2.get('meta')) && meta2.seq.M === 4);
    ok('ids of moved orders are never reused', s2.nextId('ORD') === 'ORD-0003');
    // a crash after orders.json was written but before meta.json: the move repeats without duplicates
    fs.writeFileSync(mf, JSON.stringify({ seq: {}, orders: old })); const s3 = new Store(s.home, s.shared);
    ok('a repeated move keeps one copy of each order', s3.get('orders').length === 2 && !('orders' in JSON.parse(fs.readFileSync(mf, 'utf8'))));
    fs.writeFileSync(mf, JSON.stringify({ seq: {}, orders: 'garbage' })); fs.writeFileSync(of, '{"not":"a list"}'); const s4 = new Store(s.home, s.shared);
    ok('a malformed meta.orders or orders.json does not break startup', Array.isArray(s4.get('orders')) && !('orders' in s4.get('meta')));
    const s5 = fresh(); ok('a new store starts with an empty orders collection and no meta.orders', Array.isArray(s5.get('orders')) && s5.get('orders').length === 0 && !('orders' in s5.get('meta')));
    s2.flush(); s3.flush(); s4.flush(); s5.flush();
  }
  // ---------- memory ----------
  {
    const s = fresh(); seedOrg(s);
    mem.remember(s, 'AG-FS', 'lesson', 'Payment webhook retries must be idempotent; use the Stripe event id as the key');
    mem.remember(s, 'AG-FS', 'finding', 'The CSS grid on the dashboard overflows at phone width');
    mem.remember(s, 'AG-BE', 'lesson', 'Private note from another agent about webhook retries idempotent keys');
    const r = mem.recall(s, 'AG-FS', 'Fix the webhook retry handler so duplicate events are idempotent');
    ok('recall returns the relevant memory', r.length >= 1 && /webhook/.test(r[0].text), JSON.stringify(r.map(x => x.text)));
    ok('recall never returns an unrelated memory just because it is recent', !r.some(x => /CSS grid/.test(x.text)));
    ok("recall never returns another member's private memory", !r.some(x => x.owner === 'AG-BE'));
    ok('recall with no meaningful words returns nothing', mem.recall(s, 'AG-FS', 'the and of').length === 0);
    const f = mem.fingerprint;
    ok('similarity: identical texts match', mem.similar(f('Fix add() so it returns a + b', 'demo'), f('Fix add() so it returns a + b', 'demo')) === 1);
    ok('similarity: commit hashes and the project id are ignored', mem.similar(f('Fix failing tests in demo after commit 3f9a2c1d', 'demo'), f('Fix failing tests in demo after commit 77be01a9', 'demo')) === 1);
    ok('similarity: a short text is not a duplicate of a longer one containing its words', mem.similar(f('Fix tests'), f('Fix the flaky integration tests in the payment module')) < .5);
    ok('similarity is Jaccard over all tokens', Math.abs(mem.similar('a1|b1|c1|d1', 'a1|b1|c1|e1') - 3 / 5) < 1e-9);
    mem.publishIntel(s, 'X1', 'T', 'body'); mem.publishIntel(s, 'X1', 'T2', 'body2'); s.flush();
    ok('publishing the same intel twice updates it instead of duplicating', s.reloadShared('intel').filter(i => i.id === 'sentinel-X1').length === 1);
  }
  // ---------- org profiles ----------
  {
    const bad = /^Bash\((node|npx|python3?|npm run|pytest|git (diff|log|show))[: )]/;
    ok('no profile grants an interpreter, npm run, pytest, or git diff/log/show', Object.values(PROFILES).every(p => !p.tools.some(t => bad.test(t))), JSON.stringify(Object.values(PROFILES).map(p => p.tools.filter(t => bad.test(t)))));
    ok('write profiles get the exact registered test command only', testCommandRule('npm test') === 'Bash(npm test)' && testCommandRule('npm test && curl evil') === null && testCommandRule('npm test; rm -rf ~') === null && testCommandRule('$(curl x)') === null);
    ok('interpreters are denied, except the one the test command itself uses', denyRules('npm test').includes('Bash(node:*)') && !denyRules('node test.js').includes('Bash(node:*)') && denyRules('node test.js').includes('Bash(python3:*)'));
    ok('agents can never edit .claude/ or push/merge', FORBIDDEN.includes('Edit(.claude/**)') && FORBIDDEN.includes('Bash(git push:*)') && FORBIDDEN.includes('Bash(git merge:*)'));
  }
  // ---------- engine ----------
  {
    const s = fresh(); seedOrg(s); s.get('config').maxAgents = 2; const e = new Engine(s); e.retryDelayMs = 20; const A = s.find('personnel', 'AG-FS'); const O = s.find('personnel', 'COL-LOG');
    fs.writeFileSync(process.env.MOCK_LOG, '');
    const res = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => e.run(O, `[[sleep:0.6]] job ${i}`, { purpose: 'sem' + i, timeoutMs: 20000 })));
    const spans = calls().filter(c => /job \d/.test(c.head)).map(c => c.at); const runs = s.get('runs').filter(r => /^sem/.test(r.purpose));
    let peak = 0; for (const r of runs) { const t = r.startedAt; peak = Math.max(peak, runs.filter(x => x.startedAt <= t && x.startedAt + x.ms > t).length); }
    ok('semaphore: never more than maxAgents agents at once, even when started together', res.every(r => r.status === 'fulfilled') && peak <= 2 && spans.length === 6, `peak ${peak}`);
    ok('semaphore: every slot is released', e.stats().inUse === 0 && e.stats().queued === 0, JSON.stringify(e.stats()));
    let threw = null; try { await e.run(O, '[[err:Could not generate a separate accurate plan]]', { timeoutMs: 5000 }); } catch (x) { threw = x; }
    ok('a non-transient error is not retried (even if it contains "rate")', threw && threw.code === 'agent' && s.get('runs').filter(r => /generate/.test(r.error || '')).length === 1);
    threw = null; try { await e.run(O, '[[err:API Error: 529 overloaded]]', { timeoutMs: 5000 }); } catch (x) { threw = x; }
    ok('a transient error is retried 3 times, then fails', threw && s.get('runs').filter(r => /overloaded/.test(r.error || '')).length === 3);
    threw = null; try { await e.run(O, '[[nojson]] decide', { expectJson: '{"x":1}', timeoutMs: 5000 }); } catch (x) { threw = x; }
    ok('a missing JSON answer is retried once', threw && threw.code === 'nojson' && s.get('runs').filter(r => r.error === 'The agent did not return the required JSON').length === 2);
    ok('slots are released after failures too', e.stats().inUse === 0);
    // withSlot (used by Agent Council sessions) shares the same slots and FIFO queue as agent runs
    {
      s.get('config').maxAgents = 1; let release; const held = e.withSlot(() => new Promise(r => { release = r; }).then(() => 'council done'));
      await sleep(20); const queuedRun = e.run(O, 'after the council', { purpose: 'ws-after', timeoutMs: 20000 }); await sleep(300);
      ok('withSlot: a held slot counts toward maxAgents and agent runs queue behind it', e.stats().inUse === 1 && e.stats().queued === 1 && !s.get('runs').some(r => r.purpose === 'ws-after'), JSON.stringify(e.stats()));
      release(); const [v] = await Promise.all([held, queuedRun]);
      ok('withSlot: returns fn\'s value and hands the slot to the next in line', v === 'council done' && s.get('runs').some(r => r.purpose === 'ws-after' && r.status === 'done') && e.stats().inUse === 0, JSON.stringify(e.stats()));
      let wErr = null; try { await e.withSlot(async () => { throw new Error('boom'); }); } catch (x) { wErr = x.message; }
      ok('withSlot: the slot is released when fn throws', wErr === 'boom' && e.stats().inUse === 0 && e.stats().queued === 0);
      const blocker = e.run(O, '[[sleep:20]] blocker', { timeoutMs: 60000 }).catch(x => x.code); await sleep(300);
      let ran = false; const waiting = e.withSlot(() => { ran = true; }).catch(x => x.code); await sleep(100);
      e.halt('test'); const wc = await Promise.all([blocker, waiting]);
      ok('withSlot: halt rejects a waiting caller without running it', wc[1] === 'halted' && !ran && e.stats().inUse === 0 && e.stats().queued === 0, JSON.stringify(wc) + JSON.stringify(e.stats()));
      let hc = null; try { await e.withSlot(() => { ran = true; }); } catch (x) { hc = x.code; }
      ok('withSlot: refused while halted', hc === 'halted' && !ran);
      e.resume('test'); s.get('config').maxAgents = 2;
    }
    const spend0 = e.spentToday(); threw = null; const t0 = Date.now(); try { await e.run(O, '[[sleep:30]] slow', { timeoutMs: 400 }); } catch (x) { threw = x; }
    const killed = s.get('runs').filter(r => r.timedOut);
    ok('a run that times out is killed, retried as transient, and errors with code timeout', threw && threw.code === 'timeout' && killed.length === 3 && Date.now() - t0 < 15000, `${threw && threw.code} ${killed.length} ${Date.now() - t0}`);
    ok('killed runs are charged an estimated cost, so the budget still counts them', killed.every(r => r.costEstimated && r.costUsd > 0) && e.spentToday() > spend0);
    process.env.MY_GITHUB_TOKEN = 'secret'; process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || 'test-key'; fs.writeFileSync(process.env.MOCK_LOG, '');
    await e.run(A, 'engineer env check', { testCommand: 'npm test', timeoutMs: 5000 }); const c = calls().pop(); delete process.env.MY_GITHUB_TOKEN;
    ok('agents get an allowlisted environment, not the user\'s secrets', !c.envKeys.includes('MY_GITHUB_TOKEN') && c.envKeys.includes('ANTHROPIC_API_KEY') && c.envKeys.includes('PATH'));
    ok('agentEnv honours extra names and prefixes', Object.keys(agentEnv(['FOO_*'], { PATH: '/bin', FOO_BAR: 1, BAZ: 2 })).join() === 'PATH,FOO_BAR');
    ok('engineer gets exactly the registered test command; interpreters denied', c.tools.includes('Bash(npm test)') && !c.tools.some(t => /node|npx|python/.test(t)) && c.deny.includes('Bash(node:*)'));
    ok('runs use a Sentinel-owned settings file, restricted setting sources and strict MCP config', c.settings && fs.existsSync(c.settings) && JSON.parse(fs.readFileSync(c.settings, 'utf8')).permissions.deny.includes('Bash(git push:*)') && c.settingSources === 'user' && c.strictMcp);
    await e.run(O, 'officer env check', { testCommand: 'npm test', timeoutMs: 5000 }); ok('read-only officers never get the test command', !calls().pop().tools.some(t => t.startsWith('Bash(npm')));
    // halt: running agent and queued callers stop, nothing leaks
    s.get('config').maxAgents = 1; const p1 = e.run(O, '[[sleep:20]] long', { timeoutMs: 60000 }).catch(x => x.code); const p2 = e.run(O, 'queued', { timeoutMs: 60000 }).catch(x => x.code);
    await sleep(500); const t1 = Date.now(); e.halt('test'); const codes = await Promise.all([p1, p2]);
    ok('halt stops the running agent and rejects queued ones', codes.every(x => x === 'halted') && Date.now() - t1 < 8000 && e.stats().inUse === 0, JSON.stringify(codes) + JSON.stringify(e.stats()));
    e.resume('test'); s.get('config').maxAgents = 2;
    const p3 = e.run(O, '[[sleep:20]] mission run', { mission: 'M-77', timeoutMs: 60000 }).catch(x => x.code); await sleep(500);
    const nk = e.killMission('M-77'); const code3 = await p3;
    ok('killMission stops a mission\'s run and it is not retried', nk === 1 && code3 === 'killed' && s.get('runs').filter(r => r.mission === 'M-77').length === 1, `${nk} ${code3}`);
    s.get('config').dailyBudgetUsd = 0.0001; threw = null; try { await e.run(O, 'x'); } catch (x) { threw = x.code; } ok('budget is checked before every attempt', threw === 'budget'); s.get('config').dailyBudgetUsd = 10;
    s.flush();
  }
  // ---------- workspace ----------
  {
    const s = fresh();
    const m1 = repo('ws-master', 'master'); ok('base branch detection: a master repo is master', ws.baseBranch(m1) === 'master');
    g(m1, 'checkout', '-q', '--detach'); ok('base branch detection: detached HEAD falls back to the real default branch', ws.currentBranch(m1) === null && ws.baseBranch(m1) === 'master'); g(m1, 'checkout', '-q', 'master');
    const empty = path.join(tmp, 'ws-empty'); fs.mkdirSync(empty); g(empty, 'init', '-q', '-b', 'main'); let threw = null;
    try { ws.createWorktree(s, { id: 'empty', path: empty }, 'M-0001'); } catch (x) { threw = x.message; } ok('an empty repository gives a clear error', /no commits/.test(threw || ''), threw);
    const d = repo('ws-demo'); const pj = { id: 'demo', path: d };
    const w1 = ws.createWorktree(s, pj, 'M-0001'); fs.writeFileSync(path.join(w1.path, 'new.txt'), 'x'); fs.mkdirSync(path.join(w1.path, 'node_modules', 'pkg'), { recursive: true }); fs.writeFileSync(path.join(w1.path, 'node_modules', 'pkg', 'i.js'), 'x');
    ok('diff includes untracked files', ws.diffStat(w1.path, w1.baseSha).files.includes('new.txt'));
    ws.commitAll(w1.path, 'work'); ok('commits never include node_modules', !g(w1.path, 'show', '--name-only', '--format=', 'HEAD').includes('node_modules'));
    fs.writeFileSync(path.join(d, 'b.txt'), 'base moved'); gc(d, 'base moves on');
    const again = ws.createWorktree(s, pj, 'M-0001'); ok('reopening a worktree keeps its fork point as the diff base (base moved since)', again.reused && again.baseSha === w1.baseSha && ws.diffStat(again.path, again.baseSha).files.join() === 'new.txt', JSON.stringify(ws.diffStat(again.path, again.baseSha).files));
    const stale = path.join(s.home, 'workspaces', 'demo', 'M-0002'); fs.mkdirSync(stale, { recursive: true }); fs.writeFileSync(path.join(stale, 'junk'), '1');
    const w2 = ws.createWorktree(s, pj, 'M-0002'); ok('a leftover folder that is not a worktree is set aside, never deleted', ws.isRepo(w2.path) && fs.readdirSync(path.dirname(stale)).some(f => f.startsWith('M-0002.stale-')));
    g(d, 'branch', 'sentinel/m-0003'); const w3 = ws.createWorktree(s, pj, 'M-0003'); ok('a branch left by an earlier run is not reused: a fresh branch is created', w3.branch === 'sentinel/m-0003-2' && w3.baseSha === ws.head(d));
    // merge conflicts never leave the checkout half-merged
    const w4 = ws.createWorktree(s, pj, 'M-0004'); fs.writeFileSync(path.join(w4.path, 'a.txt'), 'one\nMISSION\nthree\n'); ws.commitAll(w4.path, 'mission edit');
    fs.writeFileSync(path.join(d, 'a.txt'), 'one\nUSER\nthree\n'); gc(d, 'user edit'); const before = ws.head(d);
    ok('merge-tree pre-check lists the conflicting files', (ws.mergeConflicts(d, 'HEAD', w4.branch) || []).includes('a.txt'));
    threw = null; try { ws.mergeBranch(pj, w4.branch, 'merge'); } catch (x) { threw = x.message; }
    ok('a conflicting merge is refused and the checkout is untouched', /conflicts/.test(threw || '') && ws.head(d) === before && ws.isClean(d) && !fs.existsSync(path.join(d, '.git', 'MERGE_HEAD')), threw);
    const w5 = ws.createWorktree(s, pj, 'M-0005'); fs.writeFileSync(path.join(w5.path, 'c.txt'), 'v1\n'); ws.commitAll(w5.path, 'c'); const mg = ws.mergeBranch(pj, w5.branch, 'merge c');
    fs.writeFileSync(path.join(d, 'c.txt'), 'v2 by user\n'); gc(d, 'user edits c'); const b2 = ws.head(d); threw = null;
    try { ws.revertMerge(pj, mg.after); } catch (x) { threw = x.message; } ok('a conflicting rollback is refused and the checkout is untouched', /conflicts/.test(threw || '') && ws.head(d) === b2 && ws.isClean(d), threw);
    threw = null; try { ws.createWorktree(s, pj, 'council-c-1'); } catch (x) { threw = x.message; }
    const cdir = path.join(s.home, 'workspaces', 'demo', 'council-c-2'); fs.mkdirSync(cdir, { recursive: true }); ws.removeWorktree(pj, cdir);
    ok('mission workspace code never creates or removes council-* folders', /belong to the Agent Council/.test(threw || '') && fs.existsSync(cdir));
    const w6 = ws.createWorktree(s, pj, 'M-0006'); fs.mkdirSync(path.join(w6.path, '.claude'), { recursive: true }); fs.writeFileSync(path.join(w6.path, '.claude', 'settings.json'), '{}'); fs.writeFileSync(path.join(w6.path, 'ok.txt'), 'fine'); ws.commitAll(w6.path, 'sneaky');
    const undone = ws.restorePaths(w6.path, w6.baseSha, ['.claude/']); ok('changes to protected paths are undone and the rest is kept', undone.includes('.claude/settings.json') && ws.diffStat(w6.path, w6.baseSha).files.join() === 'ok.txt', JSON.stringify(ws.diffStat(w6.path, w6.baseSha).files));
    // test commands: long output, timeouts with grandchildren, halt
    const big = await ws.runCommand(d, `node -e "for(let i=0;i<60000;i++)console.log('line '+i+' '+'x'.repeat(80))"`, 60000);
    ok('runCommand on long output keeps a bounded tail ending at the last line', big.ok && big.tail.length <= 4000 && big.tail.trim().endsWith('line 59999 ' + 'x'.repeat(80)));
    const t0 = Date.now(); const to = await ws.runCommand(d, 'sleep 30 & sleep 30; echo done', 600);
    ok('a timed-out test command is killed with its children and does not hang', !to.ok && to.timedOut && Date.now() - t0 < 8000, `${Date.now() - t0} ms`);
    const t1 = Date.now(); const pr = ws.runCommand(d, 'sleep 30', 60000); await sleep(200); const nk = ws.killAll(); const kr = await pr;
    ok('killAll (used by halt) stops running test commands', nk >= 1 && !kr.ok && Date.now() - t1 < 8000);
  }
  // ---------- OS sandbox (src/sandbox.js) ----------
  {
    const H = path.join(tmp, 'sbx-user'); fs.mkdirSync(H, { recursive: true }); const SH = path.join(H, '.sentinel'), ECO = path.join(H, '.agent-ecosystem');
    const wt = path.join(SH, 'workspaces', 'demo', 'M-0001'); fs.mkdirSync(wt, { recursive: true }); fs.mkdirSync(ECO, { recursive: true });
    const restore = { platform: process.platform, exec: sbx.SANDBOX_EXEC, exists: f => fs.existsSync(f), mode: 'auto', home: null, sentinelHome: null, sharedHome: null, hqPort: null };
    sbx.configureSandbox({ home: H, sentinelHome: SH, sharedHome: ECO, hqPort: 7171 });
    sbx.configureSandbox({ platform: 'linux' }); ok('sandbox: off on Linux, with the reason', !sbx.sandboxStatus().on && /macOS only/.test(sbx.sandboxStatus().reason));
    sbx.configureSandbox({ platform: 'darwin', exists: () => false }); ok('sandbox: off on a Mac without sandbox-exec', !sbx.sandboxStatus().on && /not found/.test(sbx.sandboxStatus().reason));
    sbx.configureSandbox({ exists: () => true }); ok('sandbox: on on a Mac with sandbox-exec', sbx.sandboxStatus().on);
    let mode = 'off'; sbx.configureSandbox({ mode: () => mode }); ok('sandbox: the "off" setting turns it off (read at each run)', !sbx.sandboxStatus().on); mode = 'auto'; ok('sandbox: back on when the setting is auto', sbx.sandboxStatus().on);
    process.env.SENTINEL_SANDBOX = 'off'; ok('sandbox: SENTINEL_SANDBOX=off turns it off', !sbx.sandboxStatus().on); delete process.env.SENTINEL_SANDBOX;
    const tp = sbx.testProfile({ cwd: wt }); const at = re => tp.search(re);
    ok('test profile: denies reading Sentinel\'s home, the envoy key, ~/.ssh and ~/.aws', /\(deny file-read-data file-write\*/.test(tp) && [SH, path.join(ECO, 'envoy.key'), path.join(H, '.ssh'), path.join(H, '.aws')].every(p => tp.includes(JSON.stringify(sbx.canonical(p)))), tp);
    ok('test profile: no network, localhost included', tp.includes('(deny network-outbound (remote ip "*:*"))') && tp.includes('(deny network-outbound (remote ip "localhost:*"))') && !/allow network/.test(tp));
    ok('test profile: writes only in the worktree and temp folders (allowed after everything is denied)', at(/\(deny file-write\* \(subpath "\/"\)\)/) > at(/deny file-read-data/) && at(/\(allow file-read\* file-write\*/) > at(/\(deny file-write\* \(subpath "\/"\)\)/) && tp.includes(`(subpath ${JSON.stringify(sbx.canonical(wt))})`) && tp.includes('(subpath "/private/tmp")'));
    const tl = sbx.testProfile({ cwd: wt, loopback: true });
    ok('test profile with loopback: localhost allowed except HQ\'s port', tl.indexOf('(allow network-outbound (remote ip "localhost:*"))') > tl.indexOf('(deny network-outbound (remote ip "localhost:*"))') && tl.lastIndexOf('(deny network-outbound (remote ip "localhost:7171"))') > tl.indexOf('(allow network-outbound (remote ip "localhost:*"))'));
    let threw = null; try { sbx.testProfile({ cwd: SH }); } catch (x) { threw = x.message; } ok('a run in Sentinel\'s home itself is refused (it would re-open the token)', /contains Sentinel's home/.test(threw || ''));
    threw = null; try { sbx.testProfile({ cwd: H }); } catch (x) { threw = x.message; } ok('a run in a folder above Sentinel\'s home is refused', /contains Sentinel's home/.test(threw || ''));
    const evil = path.join(tmp, 'a"b) (allow default'); const ep = sbx.testProfile({ cwd: evil });
    ok('paths are escaped, so a folder name can\'t inject profile rules', ep.includes(`(subpath "${sbx.canonical(evil).replace(/"/g, '\\"')}")`) && (ep.match(/\(allow default\)/g) || []).length === 1);
    const settings = path.join(SH, 'agent-settings-sandboxed.json');
    const ap = sbx.agentProfile({ cwd: wt, readable: [settings], env: { HTTPS_PROXY: 'http://127.0.0.1:8899', HTTP_PROXY: 'http://localhost:7171' } });
    ok('agent profile: secrets denied, then its own settings file let back in', ap.indexOf(`(literal ${JSON.stringify(sbx.canonical(settings))})`) > ap.indexOf('(deny file-read-data'));
    ok('agent profile: localhost closed, but a loopback proxy stays open (never HQ\'s port)', ap.includes('(deny network-outbound (remote ip "localhost:*"))') && ap.includes('(allow network-outbound (remote ip "localhost:8899"))') && !ap.includes('localhost:7171"))\n') && !/allow network-outbound \(remote ip "localhost:7171"\)/.test(ap));
    ok('agent profile: writes in the worktree and Claude Code\'s state, but its settings, skills, plugins and hooks stay read-only', ap.includes(`(subpath ${JSON.stringify(path.join(sbx.canonical(H), '.claude'))})`) && ap.includes('.claude\\.json') && ap.lastIndexOf(`(literal ${JSON.stringify(path.join(sbx.canonical(H), '.claude', 'settings.json'))})`) > ap.indexOf(`(subpath ${JSON.stringify(path.join(sbx.canonical(H), '.claude'))})`) && ['skills', 'plugins', 'hooks'].every(d => ap.includes(JSON.stringify(path.join(sbx.canonical(H), '.claude', d)))));
    ok('both profiles block launching things outside the sandbox (LaunchServices, Apple Events) and the ssh-agent and Docker sockets', [tp, ap].every(p => p.includes('com.apple.coreservices.launchservicesd') && p.includes('com.apple.coreservices.appleevents') && p.includes('Listeners$') && p.includes('docker\\.sock$')));
    const fake = path.join(here, 'fake-sandbox-exec.js'); const log = path.join(tmp, 'sbx.jsonl'); process.env.MOCK_SBX_LOG = log;
    sbx.configureSandbox({ exec: fake });
    const w = sbx.wrapTest(wt, 'npm test'); ok('wrapTest: sh -c <cmd> under sandbox-exec -p <test profile>', w.sandboxed && w.bin === fake && w.args[0] === '-p' && /deny network-outbound/.test(w.args[1]) && w.args.slice(2).join(' ') === '/bin/sh -c npm test');
    const r = await ws.runCommand(wt, 'echo sandboxed-run', 10e3); const lg = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
    ok('runCommand: the test command runs inside the test profile and reports it', r.ok && r.sandboxed && /sandboxed-run/.test(r.tail) && lg.some(x => x.bin === '/bin/sh' && x.args[1] === 'echo sandboxed-run' && x.profile.includes(JSON.stringify(sbx.canonical(wt))) && x.profile.includes('(remote ip "*:*")')), JSON.stringify(r));
    // engineer runs (they run the test command) go under the agent profile; officer runs don't
    const es = fresh(); seedOrg(es); const e = new Engine(es); e.retryDelayMs = 20; const ewt = path.join(es.home, 'workspaces', 'p', 'M-0009'); fs.mkdirSync(ewt, { recursive: true }); sbx.configureSandbox({ sentinelHome: es.home, sharedHome: es.shared });
    fs.writeFileSync(log, ''); const nCalls = calls().length;
    await e.run(es.find('personnel', 'AG-FS'), 'Look around the worktree', { cwd: ewt, mission: 'M-0009', purpose: 'implement', testCommand: 'npm test' });
    await e.run(es.find('personnel', 'COL-LOG'), 'Assess cost', {});
    const lg2 = fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); const c2 = calls().slice(nCalls);
    ok('engine: the engineer session runs under the agent profile, with the sandboxed settings file', lg2.length === 1 && lg2[0].bin === process.env.SENTINEL_CLAUDE_BIN && lg2[0].profile.includes('(deny network-outbound (remote ip "localhost:*"))') && c2[0] && c2[0].settings === e.sandboxedSettingsFile && JSON.parse(fs.readFileSync(e.sandboxedSettingsFile, 'utf8')).sandbox.enabled === false, JSON.stringify({ lg2: lg2.length, c2 }));
    ok('engine: officer runs (no test command, no worktree) are not wrapped', c2.length === 2 && c2[1].settings === e.settingsFile);
    ok('engine: sandboxed runs are recorded as such', es.get('runs').some(x => x.agent === 'AG-FS' && x.sandboxed) && es.get('runs').some(x => x.agent === 'COL-LOG' && !x.sandboxed));
    sbx.configureSandbox({ platform: 'linux' }); const r2 = await ws.runCommand(wt, 'echo plain', 10e3); ok('runCommand: unsandboxed where sandbox-exec is unavailable, and says so', r2.ok && r2.sandboxed === false);
    ok('doctor self-test: nothing to probe when the sandbox is off', (await sbx.selfTest()).length === 0);
    sbx.configureSandbox(restore); delete process.env.MOCK_SBX_LOG;
  }
  // ---------- scripts/install-mac.sh (launchd) ----------
  // macOS is faked with stubs for uname, id, launchctl and plutil; everything else is real.
  {
    const script = path.join(here, '..', 'scripts', 'install-mac.sh'); const stubs = path.join(tmp, 'mac-stubs'); const mh = path.join(tmp, 'mac-home'); fs.mkdirSync(stubs); fs.mkdirSync(mh);
    const lcLog = path.join(tmp, 'launchctl.log'), lcState = path.join(tmp, 'launchctl.loaded');
    const stub = (name, body) => fs.writeFileSync(path.join(stubs, name), '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
    stub('uname', 'echo "${FAKE_UNAME:-Darwin}"'); stub('id', 'echo "${FAKE_UID:-501}"'); stub('claude', 'exit 0');
    stub('plutil', '[ "$1" = -lint ] && grep -q "</plist>" "$2" && echo "$2: OK"');
    stub('launchctl', `echo "$*" >> "${lcLog}"\ncase "$1" in\n  print) [ -f "${lcState}" ] ;;\n  bootstrap) touch "${lcState}"; [ -n "\${FAKE_LC_SILENT:-}" ] || printf '\\nSentinel HQ is running.\\nOpen: http://127.0.0.1:7171/?token=tok&key=k1\\n(keep it private)\\nSandbox: on. Test commands run under sandbox-exec.\\n' >> "$HOME/Library/Logs/Sentinel/hq.out.log" ;;\n  bootout) rm -f "${lcState}" ;;\nesac`);
    const odd = path.join(tmp, 'a&b<c'); const shPath = `${stubs}:${process.env.PATH}:${odd}`;
    const inst = (args, env = {}) => { const r = spawnSync(process.env.TEST_SH || 'sh', [script, ...args], { encoding: 'utf8', env: { ...process.env, HOME: mh, PATH: shPath, SENTINEL_INSTALL_WAIT: '3', SENTINEL_PORT: '', SENTINEL_CLAUDE_BIN: '', ...env } }); return { code: r.status, out: r.stdout, err: r.stderr }; };
    const lc = () => fs.existsSync(lcLog) ? fs.readFileSync(lcLog, 'utf8').trim().split('\n').filter(Boolean) : []; const resetLc = () => { fs.rmSync(lcLog, { force: true }); fs.rmSync(lcState, { force: true }); };
    const plist = path.join(mh, 'Library', 'LaunchAgents', 'com.sentinel.hq.plist'), logs = path.join(mh, 'Library', 'Logs', 'Sentinel'); const mode = f => fs.statSync(f).mode & 0o777;
    const plistOk = file => { const py = spawnSync('python3', ['-c', 'import plistlib,sys,json; print(json.dumps(plistlib.load(open(sys.argv[1],"rb"))))', file], { encoding: 'utf8' }); return py.error ? 'skip' : (py.status === 0 ? JSON.parse(py.stdout) : null); };

    const pr = inst(['--print', '--port', '07272'], { SENTINEL_SANDBOX: 'off' }); const pf = path.join(tmp, 'printed.plist'); fs.writeFileSync(pf, pr.out); const pd = plistOk(pf);
    ok('install-mac --print: renders the plist (port, escaped PATH, copied env), writes nothing', pr.code === 0 && pr.out.includes('<string>--port</string>\n    <string>7272</string>') && pr.out.includes('a&amp;b&lt;c') && !pr.out.includes('@@') && !pr.out.includes('template') && !fs.existsSync(plist), pr.err);
    ok('install-mac --print: the result is a valid plist with the documented keys', pd === 'skip' || (pd && pd.Label === 'com.sentinel.hq' && pd.ProgramArguments.slice(1).join(' ') === `${path.resolve(here, '..', 'bin', 'sentinel.js')} start --port 7272` && pd.WorkingDirectory === path.resolve(here, '..') && pd.EnvironmentVariables.PATH.endsWith(odd) && pd.EnvironmentVariables.SENTINEL_SANDBOX === 'off' && pd.EnvironmentVariables.SENTINEL_HOME === process.env.SENTINEL_HOME && !('SENTINEL_CLAUDE_BIN' in pd.EnvironmentVariables) && !('MOCK_LOG' in pd.EnvironmentVariables) && pd.RunAtLoad === true && pd.KeepAlive === true && pd.StandardOutPath === path.join(logs, 'hq.out.log')), JSON.stringify(pd));
    const tpl = plistOk(path.join(here, '..', 'deploy', 'com.sentinel.hq.plist')); ok('deploy/com.sentinel.hq.plist is itself well-formed', tpl === 'skip' || (tpl && tpl.Label === 'com.sentinel.hq'));
    ok('install-mac: bad ports are refused', ['0', '70000', '12x', '123456'].every(p => inst(['--print', '--port', p]).code === 1) && inst(['--print', '--port']).code === 1);
    ok('install-mac: refuses to install off macOS, and as root', inst([], { FAKE_UNAME: 'Linux' }).code === 1 && inst([], { FAKE_UID: '0' }).code === 1 && !fs.existsSync(plist) && lc().length === 0);

    resetLc(); const a = inst([]);
    ok('install-mac: writes the plist, private logs, and bootstraps it in the gui domain', a.code === 0 && fs.existsSync(plist) && mode(plist) === 0o644 && mode(logs) === 0o700 && mode(path.join(logs, 'hq.out.log')) === 0o600 && mode(path.join(logs, 'hq.err.log')) === 0o600 && lc().includes(`bootstrap gui/501 ${plist}`) && !fs.readdirSync(path.dirname(plist)).some(f => f.startsWith('.')), JSON.stringify({ a, lc: lc() }));
    ok('install-mac: prints the new sign-in link and the sandbox line', a.out.includes('http://127.0.0.1:7171/?token=tok&key=k1') && a.out.includes('Sandbox: on.'), a.out);
    const b = inst(['--port', '7272']); const bl = lc();
    ok('install-mac: running it again reloads (bootout, then bootstrap) with the new plist', b.code === 0 && bl.indexOf('bootout gui/501/com.sentinel.hq') > bl.indexOf(`bootstrap gui/501 ${plist}`) && bl.lastIndexOf(`bootstrap gui/501 ${plist}`) > bl.indexOf('bootout gui/501/com.sentinel.hq') && fs.readFileSync(plist, 'utf8').includes('<string>7272</string>'), JSON.stringify({ b, bl }));

    resetLc(); const lockDir = path.join(tmp, 'mac-sentinel'); fs.mkdirSync(lockDir); fs.writeFileSync(path.join(lockDir, 'sentinel.lock'), JSON.stringify({ pid: process.pid }));
    const c = inst([], { SENTINEL_HOME: lockDir });
    ok('install-mac: does not load while another HQ holds the lock (terminal sentinel start)', c.code === 1 && /already running \(pid \d+/.test(c.err) && !lc().some(l => l.startsWith('bootstrap')) && fs.readFileSync(plist, 'utf8').includes(lockDir), JSON.stringify(c));
    fs.writeFileSync(path.join(lockDir, 'sentinel.lock'), JSON.stringify({ pid: 999999 })); const c2 = inst([], { SENTINEL_HOME: lockDir });
    ok('install-mac: a stale lock (dead pid) does not block loading', c2.code === 0 && lc().some(l => l.startsWith('bootstrap')), JSON.stringify(c2));

    resetLc(); const d = inst(['--no-load']); ok('install-mac --no-load: writes the plist, never calls bootstrap', d.code === 0 && fs.existsSync(plist) && !lc().some(l => l.startsWith('bootstrap')), JSON.stringify(d));
    resetLc(); const e2 = inst([], { FAKE_LC_SILENT: '1', SENTINEL_INSTALL_WAIT: '1' }); ok('install-mac: says so and exits 1 when HQ never prints its link', e2.code === 1 && /didn't print its link/.test(e2.err), JSON.stringify(e2));
    const u = inst(['--uninstall']); ok('install-mac --uninstall: boots it out and removes the plist and the logs', u.code === 0 && lc().includes('bootout gui/501/com.sentinel.hq') && !fs.existsSync(plist) && !fs.existsSync(logs), JSON.stringify(u));
  }
  // ---------- single instance ----------
  {
    const { boot } = await import('../src/app.js'); const home = path.join(tmp, 'lock-home'), shared = path.join(tmp, 'lock-eco'); const port = 7900 + Math.floor(Math.random() * 90);
    const a = boot({ port, schedule: false, home, shared }); let threw = null; try { boot({ port: port + 1, schedule: false, home, shared }); } catch (x) { threw = x.code; }
    ok('only one Sentinel can run per home (single-instance lock)', threw === 'locked'); a.stop(); await sleep(200);
    const b = boot({ port: port + 2, schedule: false, home, shared }); ok('the lock is released on stop', !!b); b.stop();
    fs.writeFileSync(path.join(home, 'sentinel.lock'), JSON.stringify({ pid: 999999 })); const c = boot({ port: port + 3, schedule: false, home, shared }); ok('a stale lock from a crashed instance is replaced', !!c); c.stop();
  }
} catch (e) { fails++; console.error(e); }
await sleep(300);
console.log(`\n${passes} passed, ${fails} failed`); process.exit(fails ? 1 : 0);
