#!/usr/bin/env node
// Sentinel Command CLI
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = process.env.SENTINEL_HOME || path.join(os.homedir(), '.sentinel');
// Claude Code's config folder (~/.claude unless CLAUDE_CONFIG_DIR is set): plugins/, skills/, settings.json
const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const SHARED = process.env.ECOSYSTEM_HOME || path.join(os.homedir(), '.agent-ecosystem');
const [cmd, ...rest] = process.argv.slice(2);
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const isCouncil = dir => (readJson(path.join(dir, '.claude-plugin', 'plugin.json')) || {}).name === 'agentic-council';
// Claude Code records installed plugins in plugins/installed_plugins.json ("agentic-council@<marketplace>",
// installPath under plugins/cache/<marketplace>/agentic-council/<version>/ or plugins/marketplaces/<marketplace>/).
// If that file is missing or stale, search plugins/ for a .claude-plugin/plugin.json named agentic-council.
function findCouncilPlugin() {
  const root = path.join(CLAUDE_DIR, 'plugins'); const settings = readJson(path.join(CLAUDE_DIR, 'settings.json')) || {};
  const enabledFor = key => { const e = settings.enabledPlugins || {}; const k = Object.keys(e).find(k => k === key || k.startsWith('agentic-council@')); return k == null ? undefined : !!e[k]; };
  const inst = readJson(path.join(root, 'installed_plugins.json'));
  for (const [key, v] of Object.entries((inst && inst.plugins) || {})) {
    if (!key.startsWith('agentic-council@')) continue;
    for (const e of [].concat(v)) { const dir = e && e.installPath; if (dir && isCouncil(dir)) return { dir, version: e.version || (readJson(path.join(dir, '.claude-plugin', 'plugin.json')) || {}).version, enabled: enabledFor(key), via: 'installed_plugins.json' }; }
  }
  const found = []; const walk = (d, depth) => { if (depth > 6 || found.length > 20) return; let ents = []; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } if (ents.some(e => e.name === '.claude-plugin' && e.isDirectory()) && isCouncil(d)) found.push(d); for (const e of ents) if (e.isDirectory() && !['node_modules', '.git', '.claude-plugin'].includes(e.name)) walk(path.join(d, e.name), depth + 1); };
  walk(root, 0); if (!found.length) return null;
  const withV = found.map(dir => ({ dir, version: (readJson(path.join(dir, '.claude-plugin', 'plugin.json')) || {}).version || '0' })).sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
  return { ...withV[0], enabled: enabledFor('agentic-council@'), via: 'found by search' };
}
const flag = (n, d) => { const i = rest.indexOf('--' + n); return i >= 0 ? rest[i + 1] : d; };
const port = Number(flag('port', process.env.SENTINEL_PORT || 7171));
async function api(method, p, body) {
  const t = fs.readFileSync(path.join(HOME, 'token'), 'utf8').trim();
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'x-sentinel-token': t, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).catch(() => { throw new Error('HQ is not running. Start it with: sentinel start'); });
  const j = await r.json(); if (!r.ok) throw new Error(j.error || r.status); return j;
}
const help = `Sentinel Command

  sentinel start [--port 7171]        start headquarters (keep it running)
  sentinel doctor                     check Claude Code, git and the Agent Council plugin
  sentinel register <path> --test "<command>" [--name N] [--objective "..."]
  sentinel order "<objective>"        give the Supreme Commander an order
  sentinel status                     organization status
  sentinel approvals                  list approvals waiting for you
  sentinel deny <A-id>                deny an approval (approving is done in the HQ app)
  sentinel halt | resume              emergency stop / resume
  sentinel install-envoy              install the Agent Council envoy skill into ~/.claude/skills
`;
try {
  if (!cmd || cmd === 'help' || cmd === '--help') console.log(help);
  else if (cmd === 'start') { const { boot } = await import('../src/app.js'); let o; try { o = boot({ port }); } catch (e) { if (e.code === 'locked') { console.error(e.message); process.exit(1); } throw e; } const { sandboxStatus } = await import('../src/sandbox.js'); const sb = sandboxStatus(); console.log(`\nSentinel HQ is running.\nOpen: ${o.hq.url}\n(This link contains your access token and a sign-in key that changes every start. Keep it private.\nApproving and changing settings work only in a browser opened from this link.)\n${sb.on ? 'Sandbox: on. Test commands, engineer sessions and council runs run under sandbox-exec.' : `WARNING: sandbox off (${sb.reason}). Test commands and the sessions that run them can read your files and use the network. Run: sentinel doctor`}\nStop with Ctrl+C. Emergency stop: sentinel halt\n`); }
  else if (cmd === 'doctor') {
    let failed = 0;
    const check = (name, f, warnOnly = false) => { try { const v = f(); console.log(`ok    ${name}${v ? ': ' + v : ''}`); } catch (e) { if (!warnOnly) failed++; console.log(`${warnOnly ? 'WARN' : 'FAIL'}  ${name}: ${e.message.split('\n')[0]}`); } };
    check('node', () => process.version);
    check('git', () => execFileSync('git', ['--version'], { encoding: 'utf8' }).trim());
    check('claude (Claude Code)', () => execFileSync(process.env.SENTINEL_CLAUDE_BIN || 'claude', ['--version'], { encoding: 'utf8' }).trim().split('\n').pop().slice(0, 120));
    check('Agent Council plugin', () => { const p = findCouncilPlugin(); if (!p) throw new Error(`not found under ${path.join(CLAUDE_DIR, 'plugins')}. In Claude Code run: /plugin marketplace add https://github.com/dtsong/agentic-council then /plugin install agentic-council`); if (p.enabled === false) throw new Error(`installed at ${p.dir} but disabled in settings.json (enabledPlugins). Enable it with /plugin`); if (!fs.existsSync(path.join(p.dir, 'commands', 'council.md'))) throw new Error(`${p.dir} has no commands/council.md`); return `v${p.version || '?'} at ${p.dir}${p.via ? ` (${p.via})` : ''}`; });
    check('python3 (live page for council sessions you run)', () => execFileSync('python3', ['--version'], { encoding: 'utf8' }).trim(), true);
    check('envoy skill', () => { const f = path.join(CLAUDE_DIR, 'skills', 'council-envoy', 'SKILL.md'); if (!fs.existsSync(f)) throw new Error('not installed. Run: sentinel install-envoy'); if (fs.readFileSync(f, 'utf8') !== fs.readFileSync(path.join(ROOT, 'skills', 'council-envoy', 'SKILL.md'), 'utf8')) throw new Error(`${f} is out of date. Run: sentinel install-envoy`); return f; });
    check('envoy signing key', () => { const f = path.join(SHARED, 'envoy.key'); if (!fs.existsSync(f)) throw new Error(`${f} is missing. Run: sentinel install-envoy (or start HQ once)`); const mode = fs.statSync(f).mode & 0o777; if (mode & 0o077) throw new Error(`${f} is readable by others (mode ${mode.toString(8)}). Run: chmod 600 ${f}`); return `${f} (mode 600)`; });
    // the OS sandbox around test commands, engineer/tester sessions and council runs (src/sandbox.js)
    { const { sandboxStatus, selfTest, configureSandbox } = await import('../src/sandbox.js'); const cfg = readJson(path.join(HOME, 'data', 'config.json')) || {}; configureSandbox({ sentinelHome: HOME, sharedHome: SHARED, mode: cfg.sandbox || 'auto' });
      const sb = sandboxStatus();
      if (!sb.on) check('sandbox', () => { throw new Error(`${sb.reason}. Test commands, engineer/tester sessions and council runs will run UNSANDBOXED: code the agents write can read your files (including ~/.sentinel/token) and use the network. Approving still needs the HQ browser sign-in.`); }, true);
      else { check('sandbox', () => 'sandbox-exec (macOS)'); let claudeBin = process.env.SENTINEL_CLAUDE_BIN || cfg.claudeBin || 'claude'; for (const t of await selfTest({ claudeBin })) check(`sandbox: ${t.name}`, () => { if (!t.ok) throw new Error(t.detail); return t.detail; }); } }
    process.exitCode = failed ? 1 : 0;
  }
  else if (cmd === 'register') { const p = rest[0]; const r = await api('POST', '/api/projects', { path: p, testCommand: flag('test', ''), name: flag('name'), objective: flag('objective', '') }); console.log(`Registered ${r.id} (${r.path})${r.testCommand ? `, tests: ${r.testCommand}` : ', no test command (work can’t be auto-verified)'}`); }
  else if (cmd === 'order') { const r = await api('POST', '/api/order', { text: rest.join(' ') }); console.log(`Order ${r.accepted} sent to the Supreme Commander. Follow it in HQ → Command.`); }
  else if (cmd === 'status') { const s = await api('GET', '/api/state'); console.log(`${s.org.halted ? 'HALTED' : 'Operational'} · autonomy ${s.org.autonomy} · spent today $${s.org.spentToday} of $${s.org.budget}\nMissions: ${s.missions.counts.active} active, ${s.missions.counts.complete} complete (${s.missions.counts.verified} verified), ${s.missions.counts.failed} failed\nPersonnel: ${s.personnel.active} active, ${s.personnel.deployed} deployed\nApprovals waiting: ${s.approvals.length}`); for (const m of s.missions.active) console.log(`  ${m.id} [${m.stage}${m.waiting ? ', waiting: ' + m.waiting : ''}] ${m.objective}`); }
  else if (cmd === 'approvals') { const a = (await api('GET', '/api/approvals')).filter(x => x.status === 'pending'); if (!a.length) console.log('Nothing waiting.'); for (const x of a) console.log(`${x.id} ${x.action}: ${x.detail}`); }
  else if (cmd === 'approve') { console.error('Approve in the HQ app, in a browser opened from the link `sentinel start` printed. The CLI only has the access token, and the token alone can\'t approve: that is what stops code an agent wrote from approving its own merge.'); process.exitCode = 1; }
  else if (cmd === 'deny') { const r = await api('POST', `/api/approvals/${rest[0]}`, { approve: false }); console.log(`${r.approval.id} ${r.approval.status}`); }
  else if (cmd === 'halt' || cmd === 'resume') { await api('POST', '/api/' + cmd); console.log(cmd === 'halt' ? 'Halted. All running agents were stopped.' : 'Resumed.'); }
  else if (cmd === 'install-envoy') { const dst = path.join(CLAUDE_DIR, 'skills', 'council-envoy'); fs.mkdirSync(dst, { recursive: true }); fs.copyFileSync(path.join(ROOT, 'skills', 'council-envoy', 'SKILL.md'), path.join(dst, 'SKILL.md')); const { ensureEnvoyKey, envoyKeyFile } = await import('../src/liaison.js'); ensureEnvoyKey(SHARED); console.log(`Installed the council envoy skill to ${dst}.\nIts signing key is ${envoyKeyFile(SHARED)} (mode 600; keep it private).\nThe Agent Council (and you, in Claude Code) can now send signed findings to Sentinel.`); }
  else { console.log(help); process.exitCode = 1; }
} catch (e) { console.error(e.message); process.exitCode = 1; }
