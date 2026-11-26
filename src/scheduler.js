// Scheduled and event-driven operation. Nothing runs an AI agent unless there is work:
// reconnaissance once a day per project, a daily briefing, weekly research and strategy,
// test watching on new commits, and polling the council inbox and session folders.
export class Scheduler {
  constructor(store, command, liaison) { this.store = store; this.cmd = command; this.li = liaison; this.timer = null; this.running = new Set(); }
  cfg() { const c = this.store.get('config'); return { enabled: c.autonomous !== false, reconHour: c.reconHour ?? 9, briefingHour: c.briefingHour ?? 8, researchWeekday: c.researchWeekday ?? 1, reviewWeekday: c.reviewWeekday ?? 0, reviewHour: c.reviewHour ?? 18, testWatchMin: c.testWatchMin ?? 30 }; }
  start() { this.timer = setInterval(() => this.tick().catch(e => this.store.audit('scheduler', 'error', { error: e.message })), 30e3); setTimeout(() => this.tick(), 3000); }
  stop() { clearInterval(this.timer); }
  last(job) { return (this.store.get('meta').jobs || {})[job] || 0; }
  mark(job) { const m = this.store.get('meta'); m.jobs = m.jobs || {}; m.jobs[job] = Date.now(); this.store.touch('meta'); }
  async job(name, every, fn) { if (this.running.has(name) || Date.now() - this.last(name) < every) return; this.running.add(name); this.mark(name); try { await fn(); this.store.audit('scheduler', 'job.' + name, {}); } catch (e) { this.store.audit('scheduler', 'job.error', { job: name, error: e.message }); } finally { this.running.delete(name); } }
  async tick() {
    const c = this.cfg(); const now = new Date(); const h = now.getHours();
    await this.job('inbox', 25e3, () => this.li.pollInbox());
    await this.job('councilScan', 10 * 60e3, async () => this.li.scanSessions());
    this.unwait();
    if (this.cmd.engine.halted || !c.enabled) return;
    this.cmd.kick();
    if (h >= c.briefingHour) await this.job('briefing', 20 * 36e5, () => this.cmd.briefing());
    if (h >= c.reconHour) for (const p of this.cmd.projects().filter(p => p.autonomy !== false)) await this.job('recon:' + p.id, 20 * 36e5, () => this.cmd.recon(p.id, 'daily'));
    await this.job('testWatch', c.testWatchMin * 60e3, () => this.cmd.testWatch());
    if (now.getDay() === c.researchWeekday && h >= 10) for (const p of this.cmd.projects().filter(p => p.autonomy !== false)) await this.job('research:' + p.id, 6 * 864e5, () => this.cmd.research(p.id));
    if (now.getDay() === c.reviewWeekday && h >= c.reviewHour) await this.job('strategy', 6 * 864e5, () => this.cmd.strategicReview());
    await this.job('autoExecute', 60 * 60e3, () => this.cmd.autoExecute());
  }
  // missions waiting on something that has since cleared
  unwait() {
    for (const m of this.store.get('missions').filter(m => m.status === 'active' && m.waiting)) {
      if (m.waiting === 'conflict' && !this.li.conflicts(m).length) { m.waiting = null; this.cmd.log(m, 'LIAISON', 'Conflict cleared'); }
      if (m.waiting === 'budget' && this.cmd.engine.spentToday() < this.cmd.engine.cfg().dailyBudgetUsd) { m.waiting = null; this.cmd.log(m, 'COL-LOG', 'Budget available again'); }
      if (m.waiting === 'council') { const r = this.li.requests().find(x => x.id === m.results.councilRequest); if (r && ['answered', 'failed', 'declined'].includes(r.status)) { m.waiting = null; this.cmd.log(m, 'LIAISON', `Council request ${r.id} ${r.status}`); } }
    }
    this.store.touch('missions');
  }
}
