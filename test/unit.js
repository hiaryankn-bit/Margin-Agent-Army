// Focused tests for the runtime: store (shared-file merging, locks, audit chain), memory, engine
// (semaphore, retries, timeouts, env, permissions), workspace (worktrees, merges, test commands), org
// profiles and the single-instance lock. Agents are test/mock-claude.js; git and processes are real.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-unit-'));
Object.assign(process.env, { SENTINEL_HOME: path.join(tmp, 'home'), ECOSYSTEM_HOME: path.join(tmp, 'eco'), SENTINEL_CLAUDE_BIN: path.join(here, 'mock-claude.js'), MOCK_LOG: path.join(tmp, 'calls.jsonl'), MOCK_STATE: tmp, SENTINEL_AGENT_ENV: 'MOCK_*' });
const { Store, withLock } = await import('../src/store.js');
const { seedOrg, PROFILES, FORBIDDEN, testCommandRule, denyRules } = await import('../src/org.js');
const { Engine, agentEnv } = await import('../src/engine.js');
const mem = await import('../src/memory.js');
const ws = await import('../src/workspace.js');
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
    fs.writeFileSync(af, lines.slice(0, 4).join('\n') + '\n'); ok('truncating the tail is detected through the head anchor', !s2.verifyAudit().ok && /truncated/.test(s2.verifyAudit().reason));
    fs.writeFileSync(af, good + '{"at":"2026-01-01","actor":"t","act'); const s3 = new Store(s.home, s.shared); s3.audit('t', 'after-crash');
    ok('a torn last line (crash mid-append) is set aside and the chain continues', s3.verifyAudit().ok && s3.verifyAudit().entries === 7 && fs.readdirSync(path.dirname(af)).some(f => f.startsWith('audit.jsonl.torn-')), JSON.stringify(s3.verifyAudit()));
    s.flush(); s2.flush(); s3.flush();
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
