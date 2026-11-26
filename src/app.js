// Boots the organization: state, roster, engine, chain of command, liaison, scheduler, HQ.
import { Store } from './store.js';
import { seedOrg } from './org.js';
import { Engine } from './engine.js';
import { Command } from './command.js';
import './intel.js';
import { Liaison } from './liaison.js';
import { Scheduler } from './scheduler.js';
import { serve } from './server.js';

export function boot({ port = 7171, schedule = true, home, shared } = {}) {
  const store = new Store(home, shared);
  const c = store.get('config'); for (const [k, v] of Object.entries({ autonomy: 'assisted', autonomous: true, dailyBudgetUsd: 10, maxAgents: 2, maxMissions: 2, maxAutoMissionsPerDay: 2, jointReview: true })) if (!(k in c)) c[k] = v; store.touch('config');
  seedOrg(store);
  // missions interrupted by a restart resume from their current stage
  for (const m of store.get('missions')) if (m.status === 'active') m.faults = 0;
  for (const r of store.get('runs')) if (r.status === 'running') { r.status = 'failed'; r.error = 'Interrupted by a restart'; }
  for (const p of store.get('personnel')) if (p.status === 'deployed') p.status = 'active';
  store.touch('runs'); store.touch('personnel');
  const engine = new Engine(store); const cmd = new Command(store, engine); const liaison = new Liaison(store, engine, cmd); const scheduler = new Scheduler(store, cmd, liaison);
  const hq = serve({ store, engine, cmd, liaison, scheduler, port });
  if (schedule) scheduler.start();
  store.audit('system', 'hq.start', { port });
  const stop = () => { scheduler.stop(); store.flush(); hq.server.close(); };
  process.on('SIGINT', () => { stop(); process.exit(0); }); process.on('SIGTERM', () => { stop(); process.exit(0); });
  process.on('uncaughtException', e => { try { store.audit('system', 'uncaught', { error: e.message }); store.flush(); } catch { } console.error(e); });
  process.on('unhandledRejection', e => { try { store.audit('system', 'unhandled', { error: String(e && e.message || e) }); } catch { } });
  return { store, engine, cmd, liaison, scheduler, hq, stop };
}
