// Agent execution. Every agent run is a headless Claude Code session (`claude -p`) with that
// agent's own model, instructions, memory and tool permissions. The engine adds concurrency
// limits, timeouts, retries, budget control, token/cost tracking and an emergency stop.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PROFILES, FORBIDDEN, RANK_TITLE, denyRules, testCommandRule } from './org.js';
import { recall } from './memory.js';
import { killAll as killCommands } from './workspace.js';
import { agentProfile, wrap, sandboxStatus } from './sandbox.js';

// Agents get only the environment Claude Code needs (auth, proxy, locale), never the user's other
// secrets. Extra names can be allowed with config.agentEnv or SENTINEL_AGENT_ENV (comma list; "X_*" = prefix).
const ENV_KEYS = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'TMPDIR', 'TZ', 'XDG_CONFIG_HOME', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'ANTHROPIC_*', 'CLAUDE_CODE_*', 'CLAUDE_CONFIG_DIR'];
export function agentEnv(extra = [], src = process.env) {
  const pats = [...ENV_KEYS, ...extra, ...String(src.SENTINEL_AGENT_ENV || '').split(',')].map(x => x.trim()).filter(Boolean);
  const okKey = k => pats.some(p => p.endsWith('*') ? k.startsWith(p.slice(0, -1)) : k === p);
  return Object.fromEntries(Object.entries(src).filter(([k]) => okKey(k) && k !== 'SENTINEL_AGENT_ENV'));
}
// rough $/minute when a run is killed before Claude Code reports its cost, so the budget still counts it
const EST_USD_PER_MIN = { opus: .6, sonnet: .2, haiku: .05 };

const TRANSIENT = /overload|rate.?limit|too many requests|temporar|network|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up|api_error|\b5\d\d\b|timed? ?out/i;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const err = (msg, code, extra = {}) => Object.assign(new Error(msg), { code, ...extra });

export class Engine {
  constructor(store) { this.store = store; this.active = new Map(); this.queue = []; this.inUse = 0; this.killed = new Set(); this.halted = !!store.get('meta').halted; this.retryDelayMs = 15e3; this.settingsFile = this.#writeSettings(); }
  cfg() { const c = this.store.get('config'); return { bin: process.env.SENTINEL_CLAUDE_BIN || c.claudeBin || 'claude', maxAgents: c.maxAgents || 2, dailyBudgetUsd: c.dailyBudgetUsd ?? 10, officerTimeoutMs: (c.officerTimeoutMin || 6) * 60e3, agentTimeoutMs: (c.agentTimeoutMin || 25) * 60e3, settingSources: c.agentSettingSources ?? 'user', agentEnv: Array.isArray(c.agentEnv) ? c.agentEnv : [] }; }
  // Sentinel's own settings for every agent: the deny list again (settings can't be widened by the
  // project's .claude/settings.json, which is not loaded), no hooks, no project MCP servers.
  // Runs Sentinel wraps in its own sandbox-exec profile turn Claude Code's sandbox off (a second
  // sandbox can't be applied inside the first, so its Bash calls would fail).
  #writeSettings() {
    const v = { permissions: { deny: FORBIDDEN, defaultMode: 'dontAsk' }, disableAllHooks: true, enableAllProjectMcpServers: false };
    const f = path.join(this.store.home, 'agent-settings.json'), sf = path.join(this.store.home, 'agent-settings-sandboxed.json');
    try { fs.writeFileSync(f, JSON.stringify(v, null, 1), { mode: 0o600 }); fs.writeFileSync(sf, JSON.stringify({ ...v, sandbox: { enabled: false } }, null, 1), { mode: 0o600 }); } catch { }
    this.sandboxedSettingsFile = sf; return f;
  }
  spentToday() { const m = this.store.get('meta'); return (m.spend || {})[new Date().toISOString().slice(0, 10)] || 0; }
  overBudget() { const b = this.cfg().dailyBudgetUsd; return b > 0 && this.spentToday() >= b; }
  #addSpend(usd) { const m = this.store.get('meta'); m.spend = m.spend || {}; const d = new Date().toISOString().slice(0, 10); m.spend[d] = (m.spend[d] || 0) + (usd || 0); this.store.touch('meta'); }
  halt(by = 'user') { this.halted = true; this.store.get('meta').halted = true; this.store.touch('meta'); const n = this.active.size; for (const [id, ch] of this.active) { this.killed.add(id); kill(ch); } const tests = killCommands(); for (const w of this.queue.splice(0)) w.reject(err('Organization halted', 'halted')); this.store.audit(by, 'org.halt', { killed: n, testCommands: tests }); }
  resume(by = 'user') { this.halted = false; this.store.get('meta').halted = false; this.store.touch('meta'); this.store.audit(by, 'org.resume', {}); this.#drain(); }
  // stop the agent runs of one mission (used when a mission is cancelled)
  killMission(id) { let n = 0; for (const r of this.store.get('runs')) if (r.mission === id && r.status === 'running' && this.active.has(r.id)) { this.killed.add(r.id); kill(this.active.get(r.id)); n++; } if (n) this.store.audit('system', 'mission.runs.killed', { mission: id, runs: n }); return n; }
  // Counting semaphore: the count is taken synchronously, so concurrent callers can't overshoot maxAgents,
  // and every acquire is paired with exactly one release (in finally), so a slot can't leak on an exception.
  async #slot() { if (this.inUse < this.cfg().maxAgents && !this.queue.length) { this.inUse++; return; } await new Promise((resolve, reject) => this.queue.push({ resolve, reject })); }
  #release() { this.inUse = Math.max(0, this.inUse - 1); this.#drain(); }
  #drain() { while (this.queue.length && this.inUse < this.cfg().maxAgents) { this.inUse++; this.queue.shift().resolve(); } }
  // The same slots for work that isn't an engine run (Agent Council sessions): wait in the same FIFO
  // queue, run fn, and always give the slot back. A halt rejects the wait with code 'halted'.
  async withSlot(fn) {
    if (this.halted) throw err('Organization halted', 'halted');
    await this.#slot();
    try { if (this.halted) throw err('Organization halted', 'halted'); return await fn(); } finally { this.#release(); }
  }
  stats() { return { inUse: this.inUse, queued: this.queue.length, active: this.active.size }; }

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
  #setStatus(agent) { const running = this.store.get('runs').some(r => r.agent === agent.id && r.status === 'running'); this.store.update('personnel', agent.id, { status: agent.status === 'inactive' ? 'inactive' : running ? 'deployed' : 'active' }); }

  // run(agent, prompt, {cwd, purpose, mission, expectJson, timeoutMs, maxTurns, addDirs, testCommand})
  // Up to 3 attempts: transient failures (overload, rate limit, network, timeout) back off and retry;
  // a missing JSON answer is retried once; anything else fails at once. Budget and halt are checked per attempt.
  async run(agent, prompt, o = {}) {
    if (this.halted) throw err('Organization halted', 'halted');
    const cfg = this.cfg();
    if (agent.status === 'inactive') throw err(`${agent.callsign} is deactivated`, 'inactive');
    const prof = PROFILES[agent.profile]; if (!prof) throw err(`${agent.callsign} has an unknown permission profile`, 'config');
    const fullPrompt = prompt + (o.expectJson ? `\n\nFinish your reply with exactly one JSON object in a \`\`\`json code block, matching this shape:\n${o.expectJson}` : '');
    const testRule = prof.testCommand ? testCommandRule(o.testCommand) : null;
    // Write profiles run the project's test command (code the agents wrote) inside the session, so on
    // macOS the whole session runs under sandbox-exec: no reads of Sentinel's home or credentials, no
    // localhost (HQ), writes only in the worktree, temp folders and Claude Code's own state.
    const sandbox = prof.testCommand && o.cwd && sandboxStatus().on;
    const settingsFile = sandbox ? this.sandboxedSettingsFile : this.settingsFile;
    const args = ['-p', fullPrompt, '--output-format', 'json', '--model', agent.model, '--append-system-prompt', this.systemPrompt(agent, prompt.slice(0, 600)),
      '--permission-mode', 'dontAsk', '--max-turns', String(o.maxTurns || (prof.write ? 60 : 25)), '--no-session-persistence',
      '--settings', settingsFile, '--setting-sources', cfg.settingSources, '--strict-mcp-config',
      '--allowedTools', ...prof.tools, ...(testRule ? [testRule] : []), '--disallowedTools', ...denyRules(testRule ? o.testCommand : '')];
    if (o.addDirs) for (const d of o.addDirs) args.push('--add-dir', d);
    const timeoutMs = o.timeoutMs || (prof.write ? cfg.agentTimeoutMs : cfg.officerTimeoutMs);
    let last = null, jsonRetried = false;
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (this.overBudget()) throw err(`Daily budget of $${this.cfg().dailyBudgetUsd} reached`, 'budget');
      await this.#slot();
      let retry = false;
      const runId = this.store.nextId('R'); const t0 = Date.now();
      const rec = this.store.insert('runs', { id: runId, agent: agent.id, mission: o.mission || null, purpose: o.purpose || '', cwd: o.cwd || null, startedAt: t0, status: 'running', attempt, sandboxed: !!sandbox });
      try {
        if (this.halted) throw err('Organization halted', 'halted');
        this.#setStatus(agent);
        const env = agentEnv(cfg.agentEnv); let bin = cfg.bin, argv = args;
        if (sandbox) { const w = wrap(cfg.bin, args, agentProfile({ cwd: o.cwd, readable: [settingsFile], env })); bin = w.bin; argv = w.args; env.DISABLE_AUTOUPDATER = '1'; }
        const out = await this.#exec(bin, argv, o.cwd || this.store.home, timeoutMs, runId, env);
        let d; try { d = JSON.parse(out.stdout.trim().split('\n').filter(Boolean).pop()); } catch { d = { is_error: true, result: (out.stderr || out.stdout || 'No output').slice(-800) }; }
        const ms = Date.now() - t0, u = d.usage || {}; let cost = +d.total_cost_usd || 0;
        const estimated = !cost && (out.timedOut || out.code === null || out.signal); if (estimated) cost = +(ms / 60e3 * (EST_USD_PER_MIN[agent.model] ?? .2)).toFixed(4);
        const tokens = (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
        this.#addSpend(cost);
        const perf = agent.perf; perf.runs++; perf.costUsd += cost; perf.ms += ms;
        const text = String(d.result || '');
        const ok = !d.is_error && out.code === 0 && !out.timedOut;
        Object.assign(rec, { status: ok ? 'done' : 'failed', ms, costUsd: cost, tokens, turns: d.num_turns || 0, denials: (d.permission_denials || []).length, error: ok ? null : (text || out.stderr || '').slice(0, 400), exit: out.code, timedOut: out.timedOut, costEstimated: !!estimated });
        if (ok) {
          const json = o.expectJson ? (d.structured_output || extractJson(text)) : null;
          if (!o.expectJson || json) return { text, json, cost, tokens, ms, runId, denials: d.permission_denials || [] };
          last = err('The agent did not return the required JSON', 'nojson'); rec.status = 'failed'; rec.error = last.message;
          if (jsonRetried) throw last; jsonRetried = true; retry = true;
        } else {
          if (this.halted) throw err('Organization halted', 'halted');
          if (this.killed.has(runId)) throw err('The run was stopped (mission cancelled)', 'killed'); // never retried
          last = err(out.timedOut ? `Timed out after ${Math.round(timeoutMs / 60e3)} min` : text.slice(0, 300) || out.stderr.slice(-300) || `Exited with code ${out.code}`, out.timedOut ? 'timeout' : 'agent', { transient: out.timedOut || TRANSIENT.test(text + ' ' + out.stderr) });
          if (!last.transient) throw last; retry = true;
        }
      } catch (e) {
        if (rec.status === 'running') Object.assign(rec, { status: 'failed', error: e.message, ms: Date.now() - t0 });
        throw e;
      } finally { this.active.delete(runId); this.killed.delete(runId); this.store.touch('runs'); this.#release(); this.#setStatus(agent); }
      if (retry && last.code !== 'nojson' && attempt < 3) await sleep(attempt * this.retryDelayMs); // backoff without holding a slot
      if (this.halted) throw err('Organization halted', 'halted');
    }
    throw last;
  }
  #exec(bin, args, cwd, timeoutMs, runId, env) {
    return new Promise(resolve => {
      let stdout = '', stderr = '', timedOut = false, done = false, grace = null, signal = null;
      const finish = code => { if (done) return; done = true; clearTimeout(t); clearTimeout(grace); this.active.delete(runId); resolve({ code, signal, stdout, stderr, timedOut }); };
      let ch; try { ch = spawn(bin, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', env: { ...env, SENTINEL_RUN: runId } }); } catch (e) { return resolve({ code: -1, stdout, stderr: String(e.message), timedOut }); }
      this.active.set(runId, ch);
      const t = setTimeout(() => { timedOut = true; kill(ch); }, timeoutMs);
      ch.stdout.setEncoding('utf8'); ch.stderr.setEncoding('utf8');
      ch.stdout.on('data', b => { stdout += b; if (stdout.length > 4e6) stdout = stdout.slice(-2e6); });
      ch.stderr.on('data', b => { stderr += b; if (stderr.length > 2e5) stderr = stderr.slice(-1e5); });
      ch.on('error', e => finish(-1, stderr += String(e.message) + (e.code === 'ENOENT' ? ` (is Claude Code installed? Looked for "${bin}")` : '')));
      // a grandchild can keep the pipes open after the agent exits: don't wait on it forever
      ch.on('exit', (code, sig) => { signal = sig; grace = setTimeout(() => finish(code), 3000); });
      ch.on('close', code => finish(code));
    });
  }
}
// kill the whole process group (the agent and anything it spawned), then force it
function kill(ch) { const sig = s => { try { if (ch.pid && process.platform !== 'win32') process.kill(-ch.pid, s); else ch.kill(s); } catch { try { ch.kill(s); } catch { } } }; sig('SIGTERM'); setTimeout(() => sig('SIGKILL'), 4000).unref(); }
export function extractJson(text) {
  const blocks = [...String(text).matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map(m => m[1]);
  for (const b of blocks.reverse()) { try { return JSON.parse(b); } catch { } }
  const i = text.lastIndexOf('{'), j = text.lastIndexOf('}');
  for (let s = text.indexOf('{'); s >= 0 && s < j; s = text.indexOf('{', s + 1)) { try { return JSON.parse(text.slice(s, j + 1)); } catch { } }
  return null;
}
