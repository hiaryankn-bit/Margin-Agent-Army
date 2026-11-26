// Agent execution. Every agent run is a headless Claude Code session (`claude -p`) with that
// agent's own model, instructions, memory and tool permissions. The engine adds concurrency
// limits, timeouts, retries, budget control, token/cost tracking and an emergency stop.
import { spawn } from 'node:child_process';
import { PROFILES, FORBIDDEN, RANK_TITLE } from './org.js';
import { recall } from './memory.js';

export class Engine {
  constructor(store) { this.store = store; this.active = new Map(); this.queue = []; this.halted = !!store.get('meta').halted; }
  cfg() { const c = this.store.get('config'); return { bin: process.env.SENTINEL_CLAUDE_BIN || c.claudeBin || 'claude', maxAgents: c.maxAgents || 2, dailyBudgetUsd: c.dailyBudgetUsd ?? 10, officerTimeoutMs: (c.officerTimeoutMin || 6) * 60e3, agentTimeoutMs: (c.agentTimeoutMin || 25) * 60e3 }; }
  spentToday() { const m = this.store.get('meta'); return (m.spend || {})[new Date().toISOString().slice(0, 10)] || 0; }
  #addSpend(usd) { const m = this.store.get('meta'); m.spend = m.spend || {}; const d = new Date().toISOString().slice(0, 10); m.spend[d] = (m.spend[d] || 0) + (usd || 0); this.store.touch('meta'); }
  halt(by = 'user') { this.halted = true; this.store.get('meta').halted = true; this.store.touch('meta'); for (const [, ch] of this.active) { try { ch.kill('SIGTERM'); setTimeout(() => { try { ch.kill('SIGKILL'); } catch { } }, 4000); } catch { } } for (const w of this.queue.splice(0)) w.reject(Object.assign(new Error('Organization halted'), { code: 'halted' })); this.store.audit(by, 'org.halt', { killed: this.active.size }); }
  resume(by = 'user') { this.halted = false; this.store.get('meta').halted = false; this.store.touch('meta'); this.store.audit(by, 'org.resume', {}); }
  async #slot() { if (this.active.size < this.cfg().maxAgents) return; await new Promise((resolve, reject) => this.queue.push({ resolve, reject })); }
  #release() { const w = this.queue.shift(); if (w) w.resolve(); }

  systemPrompt(agent, extra = '') {
    const p = this.store.get('personnel'); const sup = p.find(x => x.id === agent.superior);
    const mem = recall(this.store, agent.id, extra, 6);
    return [`You are ${agent.callsign}, ${RANK_TITLE[agent.rank]} in Sentinel Command, an organization that improves its user's software projects.`,
      `Role: ${agent.specialization}. Department: ${agent.dept}. You report to ${sup ? `${sup.callsign} (${RANK_TITLE[sup.rank]})` : 'the user directly'}.`,
      `Expertise: ${agent.skills.join(', ')}.`, agent.instructions,
      `Permissions: ${PROFILES[agent.profile].desc}. Never push, merge, deploy, delete branches or touch credentials: those need the user's approval and are done by the organization, not by you.`,
      `Honesty rules: only claim what you actually did or saw. If you could not do something, say so. Never invent file names, test results or citations.`,
      mem.length ? `Relevant memory from your past work:\n${mem.map(m => `- [${m.kind}] ${m.text}`).join('\n')}` : ''].filter(Boolean).join('\n\n');
  }

  // run(agent, prompt, {cwd, purpose, mission, expectJson, timeoutMs, maxTurns, schema})
  async run(agent, prompt, o = {}) {
    if (this.halted) throw Object.assign(new Error('Organization halted'), { code: 'halted' });
    const cfg = this.cfg();
    if (cfg.dailyBudgetUsd > 0 && this.spentToday() >= cfg.dailyBudgetUsd) throw Object.assign(new Error(`Daily budget of $${cfg.dailyBudgetUsd} reached`), { code: 'budget' });
    if (agent.status === 'inactive') throw new Error(`${agent.callsign} is deactivated`);
    const prof = PROFILES[agent.profile];
    const fullPrompt = prompt + (o.expectJson ? `\n\nFinish your reply with exactly one JSON object in a \`\`\`json code block, matching this shape:\n${o.expectJson}` : '');
    const args = ['-p', fullPrompt, '--output-format', 'json', '--model', agent.model, '--append-system-prompt', this.systemPrompt(agent, prompt.slice(0, 600)),
      '--permission-mode', 'dontAsk', '--max-turns', String(o.maxTurns || (prof.write ? 60 : 25)), '--no-session-persistence',
      '--allowedTools', ...prof.tools, '--disallowedTools', ...FORBIDDEN];
    if (o.addDirs) for (const d of o.addDirs) args.push('--add-dir', d);
    const timeoutMs = o.timeoutMs || (prof.write ? cfg.agentTimeoutMs : cfg.officerTimeoutMs);
    let attempt = 0, last;
    while (attempt < 3) {
      attempt++;
      await this.#slot();
      if (this.halted) { this.#release(); throw Object.assign(new Error('Organization halted'), { code: 'halted' }); }
      const runId = this.store.nextId('R'); const t0 = Date.now();
      const rec = this.store.insert('runs', { id: runId, agent: agent.id, mission: o.mission || null, purpose: o.purpose || '', cwd: o.cwd || null, startedAt: t0, status: 'running', attempt });
      this.store.update('personnel', agent.id, { status: 'deployed' });
      try {
        const out = await this.#exec(cfg.bin, args, o.cwd || this.store.home, timeoutMs, runId);
        let d; try { d = JSON.parse(out.stdout.trim().split('\n').filter(Boolean).pop()); } catch { d = { is_error: true, result: (out.stderr || out.stdout || 'No output').slice(-800) }; }
        const ms = Date.now() - t0, cost = d.total_cost_usd || 0, u = d.usage || {};
        const tokens = (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
        this.#addSpend(cost);
        const perf = agent.perf; perf.runs++; perf.costUsd += cost; perf.ms += ms;
        const text = String(d.result || '');
        const ok = !d.is_error && out.code === 0;
        Object.assign(rec, { status: ok ? 'done' : 'failed', ms, costUsd: cost, tokens, turns: d.num_turns || 0, denials: (d.permission_denials || []).length, error: ok ? null : text.slice(0, 400), exit: out.code, timedOut: out.timedOut });
        this.store.touch('runs'); this.store.update('personnel', agent.id, { status: 'active' });
        if (ok) { const json = o.expectJson ? (d.structured_output || extractJson(text)) : null; if (o.expectJson && !json) { last = new Error('The agent did not return the required JSON'); rec.status = 'failed'; rec.error = last.message; this.store.touch('runs'); if (attempt < 2) continue; throw last; } return { text, json, cost, tokens, ms, runId, denials: d.permission_denials || [] }; }
        last = Object.assign(new Error(out.timedOut ? `Timed out after ${Math.round(timeoutMs / 60e3)} min` : text.slice(0, 300) || `Exited with code ${out.code}`), { code: out.timedOut ? 'timeout' : 'agent' });
        const transient = /overload|rate.?limit|temporar|network|ECONN|api_error|5\d\d|timeout/i.test(text) || out.timedOut;
        if (!transient || this.halted) throw last;
        await new Promise(r => setTimeout(r, attempt * 15e3));
      } catch (e) { if (rec.status === 'running') Object.assign(rec, { status: 'failed', error: e.message, ms: Date.now() - t0 }); this.store.touch('runs'); this.store.update('personnel', agent.id, { status: 'active' }); last = e; if (e.code === 'halted' || e.code === 'budget' || !/overload|rate|temporar|network|ECONN|timeout/i.test(e.message)) throw e; }
      finally { this.active.delete(runId); this.#release(); }
    }
    throw last;
  }
  #exec(bin, args, cwd, timeoutMs, runId) {
    return new Promise(resolve => {
      let stdout = '', stderr = '', timedOut = false;
      const ch = spawn(bin, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, SENTINEL_RUN: runId } });
      this.active.set(runId, ch);
      const t = setTimeout(() => { timedOut = true; try { ch.kill('SIGTERM'); } catch { } setTimeout(() => { try { ch.kill('SIGKILL'); } catch { } }, 5000); }, timeoutMs);
      ch.stdout.on('data', b => { stdout += b; if (stdout.length > 4e6) stdout = stdout.slice(-2e6); });
      ch.stderr.on('data', b => { stderr += b; if (stderr.length > 2e5) stderr = stderr.slice(-1e5); });
      ch.on('error', e => { clearTimeout(t); resolve({ code: -1, stdout, stderr: String(e.message) + (e.code === 'ENOENT' ? ` (is Claude Code installed? Looked for "${bin}")` : ''), timedOut }); });
      ch.on('close', code => { clearTimeout(t); resolve({ code, stdout, stderr, timedOut }); });
    });
  }
}
export function extractJson(text) {
  const blocks = [...String(text).matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map(m => m[1]);
  for (const b of blocks.reverse()) { try { return JSON.parse(b); } catch { } }
  const i = text.lastIndexOf('{'), j = text.lastIndexOf('}');
  for (let s = text.indexOf('{'); s >= 0 && s < j; s = text.indexOf('{', s + 1)) { try { return JSON.parse(text.slice(s, j + 1)); } catch { } }
  return null;
}
