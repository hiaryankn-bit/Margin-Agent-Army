// Scheduled and event-driven operation. Nothing runs an AI agent unless there is work:
// reconnaissance once a day per project, a daily briefing, weekly research and strategy,
// test watching on new commits, and polling the council inbox and session folders.
export class Scheduler {
  constructor(store, command, liaison) { this.store = store; this.cmd = command; this.li = liaison; this.timer = null; this.boot = null; this.running = new Set(); }
  cfg() { const c = this.store.get('config'); return { enabled: c.autonomous !== false, reconHour: c.reconHour ?? 9, briefingHour: c.briefingHour ?? 8, researchWeekday: c.researchWeekday ?? 1, reviewWeekday: c.reviewWeekday ?? 0, reviewHour: c.reviewHour ?? 18, testWatchMin: c.testWatchMin ?? 30, councilWaitMin: c.councilWaitMin ?? 90 }; }
  start() { const t = () => this.tick().catch(e => this.store.audit('scheduler', 'error', { error: e.message })); this.timer = setInterval(t, 30e3); this.boot = setTimeout(t, 3000); }
  stop() { clearInterval(this.timer); clearTimeout(this.boot); }
  last(job) { return (this.store.get('meta').jobs || {})[job] || 0; }
  mark(job, at = Date.now()) { const m = this.store.get('meta'); m.jobs = m.jobs || {}; m.jobs[job] = at; this.store.touch('meta'); }
  // A job runs at most once per `every`; a failed job is retried after 30 min instead of waiting a whole period.
  async job(name, every, fn) {
    if (this.running.has(name) || Date.now() - this.last(name) < every) return; this.running.add(name); this.mark(name);
    try { await fn(); this.store.audit('scheduler', 'job.' + name, {}); }
    catch (e) { this.mark(name, Date.now() - every + Math.min(every, 30 * 60e3)); this.store.audit('scheduler', 'job.error', { job: name, error: e.message }); }
    finally { this.running.delete(name); }
  }
  // Each tick only starts jobs; long ones (recon, research) run in the background so the inbox,
  // un-waiting and the mission worker are never stuck behind them.
  async tick() {
    const c = this.cfg(); const now = new Date(); const h = now.getHours(); const bg = [];
    const run = (...a) => { bg.push(this.job(...a)); };
    this.unwait();
    if (this.cmd.engine.halted) return; // a halted organization reads no messages it would have to act on
    run('inbox', 25e3, () => this.li.pollInbox());
    run('councilScan', 10 * 60e3, async () => this.li.scanSessions());
    if (!c.enabled) return Promise.all(bg);
    this.cmd.kick();
    if (h >= c.briefingHour) run('briefing', 20 * 36e5, () => this.cmd.briefing());
    if (h >= c.reconHour) for (const p of this.cmd.projects().filter(p => p.autonomy !== false)) run('recon:' + p.id, 20 * 36e5, () => this.cmd.recon(p.id, 'daily'));
    run('testWatch', c.testWatchMin * 60e3, () => this.cmd.testWatch());
    if (now.getDay() === c.researchWeekday && h >= 10) for (const p of this.cmd.projects().filter(p => p.autonomy !== false)) run('research:' + p.id, 6 * 864e5, () => this.cmd.research(p.id));
    if (now.getDay() === c.reviewWeekday && h >= c.reviewHour) run('strategy', 6 * 864e5, () => this.cmd.strategicReview());
    run('autoExecute', 60 * 60e3, () => this.cmd.autoExecute());
    return Promise.all(bg);
  }
  // missions waiting on something that has since cleared
  unwait() {
    let changed = false; const free = (m, who, note) => { m.waiting = null; changed = true; this.cmd.log(m, who, note); };
    const e = this.cmd.engine; const budget = e.cfg().dailyBudgetUsd;
    for (const m of this.store.get('missions').filter(m => m.status === 'active' && m.waiting)) {
      if (m.waiting === 'conflict' && !this.li.conflicts(m).length) free(m, 'LIAISON', 'Conflict cleared');
      // a budget of 0 means "no limit"
      else if (m.waiting === 'budget' && (!(budget > 0) || e.spentToday() < budget)) free(m, 'COL-LOG', 'Budget available again');
      else if (m.waiting === 'council') {
        const r = this.li.requests().find(x => x.id === m.results.councilRequest);
        if (!r) free(m, 'LIAISON', `Council request ${m.results.councilRequest || '?'} no longer exists; proceeding without it`);
        else if (['answered', 'failed', 'declined', 'reviewed'].includes(r.status)) free(m, 'LIAISON', `Council request ${r.id} ${r.status}`);
        else if (Date.now() - (r.at || 0) > this.cfg().councilWaitMin * 60e3) free(m, 'LIAISON', `No answer from the Agent Council on ${r.id} after ${this.cfg().councilWaitMin} min; proceeding without it`);
      }
    }
    if (changed) { this.store.touch('missions'); this.cmd.kick(); }
  }
}
