// Boots the organization: state, roster, engine, chain of command, liaison, scheduler, HQ.
import fs from 'node:fs';
import path from 'node:path';
import { Store, HOME } from './store.js';
import { seedOrg } from './org.js';
import { Engine } from './engine.js';
import { Command } from './command.js';
import './intel.js';
import { Liaison } from './liaison.js';
import { Scheduler } from './scheduler.js';
import { serve } from './server.js';
import { configureSandbox } from './sandbox.js';

// One HQ per Sentinel home: two would fork the audit chain and race on every file.
function lock(home) {
  const f = path.join(home, 'sentinel.lock'); fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  for (let i = 0; i < 2; i++) {
    try { const fd = fs.openSync(f, 'wx', 0o600); fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() })); fs.closeSync(fd); return f; }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let pid = 0; try { pid = JSON.parse(fs.readFileSync(f, 'utf8')).pid; } catch { }
      let alive = false; if (pid) try { process.kill(pid, 0); alive = true; } catch (x) { alive = x.code === 'EPERM'; }
      if (alive) throw Object.assign(new Error(`Sentinel is already running for ${home} (pid ${pid}). Stop it first.`), { code: 'locked' });
      try { fs.unlinkSync(f); } catch { } // stale lock from a crashed instance
    }
  }
  throw new Error(`Could not take the lock ${f}`);
}

// Bring state left by a crash or restart back to something that can make progress.
export function recover(store) {
  const notes = [];
  for (const m of store.get('missions')) {
    if (m.status !== 'active') continue;
    m.faults = 0;
    if (m.stage === 'complete') { m.status = 'complete'; m.completedAt = m.completedAt || Date.now(); notes.push(`${m.id} had completed`); }
  }
  for (const r of store.get('runs')) if (r.status === 'running') { r.status = 'failed'; r.error = 'Interrupted by a restart'; notes.push(`run ${r.id} interrupted`); }
  const busy = new Set(store.get('missions').filter(m => m.status === 'active').map(m => m.id));
  for (const p of store.get('personnel')) { if (p.status === 'deployed') p.status = 'active'; if (p.assignment && !busy.has(p.assignment)) p.assignment = null; }
  store.touch('missions'); store.touch('runs'); store.touch('personnel');
  return notes;
}

export function boot({ port = 7171, schedule = true, home, shared } = {}) {
  const lockFile = lock(home || HOME); let store;
  try { store = new Store(home, shared); } catch (e) { try { fs.unlinkSync(lockFile); } catch { } throw e; }
  const c = store.get('config'); for (const [k, v] of Object.entries({ autonomy: 'assisted', autonomous: true, dailyBudgetUsd: 10, maxAgents: 2, maxMissions: 2, maxAutoMissionsPerDay: 2, jointReview: true })) if (!(k in c)) c[k] = v; store.touch('config');
  seedOrg(store);
  // test commands, engineer/tester sessions and council runs are sandboxed on macOS (src/sandbox.js)
  configureSandbox({ sentinelHome: store.home, sharedHome: store.shared, hqPort: port, mode: () => store.get('config').sandbox || 'auto' });
  const recovered = recover(store);
  const engine = new Engine(store); const cmd = new Command(store, engine); const liaison = new Liaison(store, engine, cmd); const scheduler = new Scheduler(store, cmd, liaison);
  const hq = serve({ store, engine, cmd, liaison, scheduler, port });
  if (schedule) scheduler.start();
  store.audit('system', 'hq.start', { port, recovered: recovered.length });
  // missions interrupted by a restart resume from their current stage, even when autonomy is off
  if (!engine.halted) cmd.kick();
  const onErr = e => { try { store.audit('system', 'uncaught', { error: e && e.message }); store.flush(); } catch { } console.error(e); };
  const onRej = e => { try { store.audit('system', 'unhandled', { error: String(e && e.message || e) }); } catch { } };
  const onSig = () => { stop(); process.exit(0); };
  let stopped = false;
  const stop = () => {
    if (stopped) return; stopped = true;
    scheduler.stop(); cmd.stop(); store.flush(); hq.server.close();
    for (const [ev, fn] of [['SIGINT', onSig], ['SIGTERM', onSig], ['uncaughtException', onErr], ['unhandledRejection', onRej]]) process.off(ev, fn);
    try { fs.unlinkSync(lockFile); } catch { }
  };
  process.on('SIGINT', onSig); process.on('SIGTERM', onSig); process.on('uncaughtException', onErr); process.on('unhandledRejection', onRej);
  return { store, engine, cmd, liaison, scheduler, hq, stop };
}
