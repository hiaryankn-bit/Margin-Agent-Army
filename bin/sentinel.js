#!/usr/bin/env node
// Sentinel Command CLI
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = process.env.SENTINEL_HOME || path.join(os.homedir(), '.sentinel');
const [cmd, ...rest] = process.argv.slice(2);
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
  sentinel approve <A-id> | deny <A-id>
  sentinel halt | resume              emergency stop / resume
  sentinel install-envoy              install the Agent Council envoy skill into ~/.claude/skills
`;
try {
  if (!cmd || cmd === 'help' || cmd === '--help') console.log(help);
  else if (cmd === 'start') { const { boot } = await import('../src/app.js'); const o = boot({ port }); console.log(`\nSentinel HQ is running.\nOpen: ${o.hq.url}\n(This link contains your access token. Keep it private.)\nStop with Ctrl+C. Emergency stop: sentinel halt\n`); }
  else if (cmd === 'doctor') {
    const check = (name, f) => { try { const v = f(); console.log(`ok    ${name}${v ? ': ' + v : ''}`); } catch (e) { console.log(`FAIL  ${name}: ${e.message.split('\n')[0]}`); } };
    check('node', () => process.version);
    check('git', () => execFileSync('git', ['--version'], { encoding: 'utf8' }).trim());
    check('claude (Claude Code)', () => execFileSync(process.env.SENTINEL_CLAUDE_BIN || 'claude', ['--version'], { encoding: 'utf8' }).trim());
    check('Agent Council plugin', () => { const dirs = [path.join(os.homedir(), '.claude', 'plugins')]; const found = dirs.some(d => { try { return execFileSync('grep', ['-rl', '"name": "agentic-council"', d, '--include=plugin.json'], { encoding: 'utf8' }).trim(); } catch { return false; } }); if (!found) throw new Error('not found in ~/.claude/plugins. In Claude Code run: /plugin install agentic-council'); return 'installed'; });
    check('envoy skill', () => { if (!fs.existsSync(path.join(os.homedir(), '.claude', 'skills', 'council-envoy', 'SKILL.md'))) throw new Error('not installed. Run: sentinel install-envoy'); return 'installed'; });
  }
  else if (cmd === 'register') { const p = rest[0]; const r = await api('POST', '/api/projects', { path: p, testCommand: flag('test', ''), name: flag('name'), objective: flag('objective', '') }); console.log(`Registered ${r.id} (${r.path})${r.testCommand ? `, tests: ${r.testCommand}` : ', no test command (work can’t be auto-verified)'}`); }
  else if (cmd === 'order') { const r = await api('POST', '/api/order', { text: rest.join(' ') }); console.log(`Order ${r.accepted} sent to the Supreme Commander. Follow it in HQ → Command.`); }
  else if (cmd === 'status') { const s = await api('GET', '/api/state'); console.log(`${s.org.halted ? 'HALTED' : 'Operational'} · autonomy ${s.org.autonomy} · spent today $${s.org.spentToday} of $${s.org.budget}\nMissions: ${s.missions.counts.active} active, ${s.missions.counts.complete} complete (${s.missions.counts.verified} verified), ${s.missions.counts.failed} failed\nPersonnel: ${s.personnel.active} active, ${s.personnel.deployed} deployed\nApprovals waiting: ${s.approvals.length}`); for (const m of s.missions.active) console.log(`  ${m.id} [${m.stage}${m.waiting ? ', waiting: ' + m.waiting : ''}] ${m.objective}`); }
  else if (cmd === 'approvals') { const a = (await api('GET', '/api/approvals')).filter(x => x.status === 'pending'); if (!a.length) console.log('Nothing waiting.'); for (const x of a) console.log(`${x.id} ${x.action}: ${x.detail}`); }
  else if (cmd === 'approve' || cmd === 'deny') { const r = await api('POST', `/api/approvals/${rest[0]}`, { approve: cmd === 'approve' }); console.log(`${r.approval.id} ${r.approval.status}`); }
  else if (cmd === 'halt' || cmd === 'resume') { await api('POST', '/api/' + cmd); console.log(cmd === 'halt' ? 'Halted. All running agents were stopped.' : 'Resumed.'); }
  else if (cmd === 'install-envoy') { const dst = path.join(os.homedir(), '.claude', 'skills', 'council-envoy'); fs.mkdirSync(dst, { recursive: true }); fs.copyFileSync(path.join(ROOT, 'skills', 'council-envoy', 'SKILL.md'), path.join(dst, 'SKILL.md')); console.log(`Installed the council envoy skill to ${dst}. The Agent Council (and you, in Claude Code) can now send findings to Sentinel.`); }
  else { console.log(help); process.exitCode = 1; }
} catch (e) { console.error(e.message); process.exitCode = 1; }
