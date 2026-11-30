// Operating-system sandbox for code Sentinel did not write: the project's test command (which runs
// whatever the engineer agents changed) and the Claude Code sessions that can run it (engineer and
// tester runs, Agent Council runs). On macOS these run under sandbox-exec (Seatbelt) with a profile
// built here; elsewhere they run unsandboxed and `sentinel doctor` says so.
//
// Test commands: no network at all (including localhost, so HQ can't be reached), no reads of
// Sentinel's home (token, data, other missions), the envoy key, ~/.ssh, ~/.aws and similar, and
// writes only inside the folder they run in and the temp folders.
// Agent and council sessions: the same secrets are unreadable and localhost is closed (Claude Code
// itself needs the internet for the model), and writes are limited to the worktree, temp folders and
// Claude Code's own state. Claude Code's configuration (settings, skills, plugins, hooks, agents,
// commands, CLAUDE.md) stays read-only, so a run can't widen the permissions of later runs.
//
// In Seatbelt profiles the last matching rule wins, so each profile starts broad and narrows.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawnSync } from 'node:child_process';

export const SANDBOX_EXEC = '/usr/bin/sandbox-exec';
export const SANDBOX_MODES = ['auto', 'off'];

const ctx = { exec: SANDBOX_EXEC, mode: 'auto', sentinelHome: null, sharedHome: null, hqPort: null, home: null, claudeDir: null, platform: process.platform, exists: f => fs.existsSync(f) };
// boot() calls this once with Sentinel's home, the shared ecosystem folder and the HQ port.
// mode may be a function so a settings change applies to the next run without a restart.
export function configureSandbox(o = {}) { for (const [k, v] of Object.entries(o)) if (v !== undefined) ctx[k] = v; return ctx; }
const cur = k => typeof ctx[k] === 'function' ? ctx[k]() : ctx[k];
const homeDir = () => ctx.home || process.env.HOME || os.homedir();

// Whether sandboxing is on for the next run, and why not when it isn't.
export function sandboxStatus() {
  const mode = String(process.env.SENTINEL_SANDBOX || cur('mode') || 'auto').toLowerCase();
  if (mode === 'off') return { on: false, mode, reason: 'turned off in settings (sandbox: off) or by SENTINEL_SANDBOX=off' };
  if (ctx.platform !== 'darwin') return { on: false, mode, reason: `sandbox-exec is macOS only (this system is ${ctx.platform})` };
  if (!ctx.exists(ctx.exec)) return { on: false, mode, reason: `${ctx.exec} was not found` };
  return { on: true, mode, reason: 'sandbox-exec' };
}

// Seatbelt matches canonical paths (/tmp is /private/tmp on macOS). Paths that don't exist yet are
// resolved through their nearest existing parent.
export function canonical(p) {
  const abs = path.resolve(String(p));
  try { return fs.realpathSync(abs); } catch { const parent = path.dirname(abs); return parent === abs ? abs : path.join(canonical(parent), path.basename(abs)); }
}
export const sbString = s => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
const reEsc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const subpath = p => `(subpath ${sbString(canonical(p))})`;
const literal = p => `(literal ${sbString(canonical(p))})`;
const inside = (child, parent) => { const c = canonical(child), p = canonical(parent); return c === p || c.startsWith(p + path.sep); };

// What no sandboxed process may read or change.
function secretFilters(sentinelHome = cur('sentinelHome')) {
  const h = homeDir(); const out = [];
  if (sentinelHome) out.push(subpath(sentinelHome));
  if (ctx.sharedHome) out.push(literal(path.join(ctx.sharedHome, 'envoy.key')));
  for (const d of ['.sentinel', '.ssh', '.aws', '.gnupg', path.join('.config', 'gh'), path.join('.agent-ecosystem', 'envoy.key')]) out.push(subpath(path.join(h, d)));
  out.push(literal(path.join(h, '.netrc')));
  return [...new Set(out)];
}
// Ways out of a sandbox through other processes: asking LaunchServices or Apple Events to start
// something (it would run outside the sandbox), the user's ssh-agent, and the Docker socket.
const ESCAPES = ['(deny mach-lookup (global-name "com.apple.coreservices.launchservicesd") (global-name "com.apple.coreservices.appleevents"))',
  '(deny network-outbound (remote unix-socket (path-regex #"^/private/tmp/com\\.apple\\.launchd\\.[^/]+/Listeners$")) (remote unix-socket (path-regex #"docker\\.sock$")))'];
const tempDirs = () => [...new Set([canonical(os.tmpdir()), '/private/tmp', '/private/var/folders'])];
const DEVICES = ['(literal "/dev/null")', '(literal "/dev/zero")', '(literal "/dev/dtracehelper")', '(literal "/dev/ptmx")', '(regex #"^/dev/tty")', '(regex #"^/dev/fd/")'];
// The folder a run works in is usually inside Sentinel's home (workspaces/<project>/<mission>). It is
// let back in after the home is closed, but never Sentinel's home itself or anything above it.
function workFilters(dirs, sentinelHome = cur('sentinelHome')) {
  const out = [];
  for (const d of dirs.filter(Boolean)) {
    if (sentinelHome && inside(sentinelHome, d)) throw new Error(`Refusing to sandbox a run whose folder (${d}) contains Sentinel's home`);
    out.push(subpath(d));
  }
  return out;
}
const loopbackPort = u => { try { const x = new URL(u); return /^(127\.0\.0\.1|localhost|\[::1\])$/i.test(x.hostname) ? Number(x.port || (x.protocol === 'https:' ? 443 : 80)) : null; } catch { return null; } };

// Profile for the project's test command. loopback: true (a per-project opt-in) lets tests talk to
// servers they start on 127.0.0.1, except HQ's own port.
export function testProfile({ cwd, loopback = false, hqPort = cur('hqPort'), sentinelHome = cur('sentinelHome') } = {}) {
  if (!cwd) throw new Error('testProfile needs the folder the tests run in');
  const sec = secretFilters(sentinelHome);
  return ['(version 1)', '(allow default)',
    `(deny file-read-data file-write*\n  ${sec.join('\n  ')})`,
    '(deny file-write* (subpath "/"))',
    `(allow file-read* file-write*\n  ${workFilters([cwd], sentinelHome).join('\n  ')})`,
    `(allow file-write*\n  ${[...tempDirs().map(d => `(subpath ${sbString(d)})`), ...DEVICES].join('\n  ')})`,
    '(deny network-outbound (remote ip "*:*"))', '(deny network-outbound (remote ip "localhost:*"))', '(deny network-bind (local ip "*:*"))', ...ESCAPES,
    ...(loopback ? ['(allow network-bind (local ip "localhost:*"))', '(allow network-outbound (remote ip "localhost:*"))', ...(hqPort ? [`(deny network-outbound (remote ip "localhost:${Number(hqPort)}"))`] : [])] : []),
  ].join('\n') + '\n';
}

// Profile for a Claude Code session (engineer/tester runs and council runs). readable: files inside
// Sentinel's home the session itself needs (its settings file). Loopback proxies in HTTPS_PROXY and
// friends stay reachable so Claude Code can still get to the model, unless one is HQ's port.
export function agentProfile({ cwd, readable = [], env = process.env, hqPort = cur('hqPort'), sentinelHome = cur('sentinelHome') } = {}) {
  if (!cwd) throw new Error('agentProfile needs the folder the session runs in');
  const h = canonical(homeDir()); const claude = canonical(env.CLAUDE_CONFIG_DIR || ctx.claudeDir || path.join(h, '.claude'));
  const sec = secretFilters(sentinelHome);
  const state = [`(subpath ${sbString(claude)})`, `(regex #"^${reEsc(path.join(h, '.claude.json'))}")`, ...['.cache/claude', '.local/state/claude', 'Library/Caches', 'Library/Logs/Claude'].map(d => `(subpath ${sbString(path.join(h, d))})`)];
  const config = ['settings.json', 'settings.local.json', 'CLAUDE.md'].map(f => `(literal ${sbString(path.join(claude, f))})`).concat(['skills', 'plugins', 'commands', 'agents', 'hooks'].map(d => `(subpath ${sbString(path.join(claude, d))})`));
  const proxies = [...new Set(['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'].map(k => env[k] && loopbackPort(env[k])).filter(p => p && p !== Number(hqPort)))];
  return ['(version 1)', '(allow default)',
    `(deny file-read-data file-write*\n  ${sec.join('\n  ')})`,
    `(allow file-read*\n  ${readable.map(literal).join('\n  ') || '(literal "/dev/null")'})`,
    '(deny file-write* (subpath "/"))',
    `(allow file-read* file-write*\n  ${workFilters([cwd], sentinelHome).join('\n  ')})`,
    `(allow file-write*\n  ${[...tempDirs().map(d => `(subpath ${sbString(d)})`), ...DEVICES, ...state].join('\n  ')})`,
    `(deny file-write*\n  ${config.join('\n  ')})`,
    '(deny network-outbound (remote ip "localhost:*"))', ...ESCAPES,
    ...proxies.map(p => `(allow network-outbound (remote ip "localhost:${p}"))`),
  ].join('\n') + '\n';
}

// [bin, args] to spawn: wrapped in sandbox-exec when sandboxing is on, unchanged otherwise.
export function wrap(bin, args, profile) {
  const s = sandboxStatus();
  return s.on && profile ? { bin: ctx.exec, args: ['-p', profile, bin, ...args], sandboxed: true } : { bin, args, sandboxed: false, reason: s.reason };
}
// Wrap the project's test command (sh -c "<cmd>") in the test profile.
export function wrapTest(cwd, cmd, opts = {}) {
  const s = sandboxStatus(); if (!s.on) return { bin: '/bin/sh', args: ['-c', cmd], sandboxed: false, reason: s.reason };
  return wrap('/bin/sh', ['-c', cmd], testProfile({ cwd, ...opts }));
}

// `sentinel doctor`: prove on this Mac that the profiles really block what they should. Builds a fake
// Sentinel home in a temp folder and runs small probes inside the test profile (and `claude --version`
// inside the agent profile). Returns [{ name, ok, detail }]; empty when sandboxing is off.
export async function selfTest({ claudeBin = null } = {}) {
  if (!sandboxStatus().on) return [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-sbx-')); const fake = path.join(tmp, 'home'); const work = path.join(fake, 'workspaces', 'p', 'M-1');
  fs.mkdirSync(work, { recursive: true }); fs.writeFileSync(path.join(fake, 'token'), 'probe');
  const probe = path.join(homeDir(), `.sentinel-sandbox-probe-${process.pid}`);
  const out = []; let srv = null;
  const run = (profile, bin, args) => spawnSync(ctx.exec, ['-p', profile, bin, ...args], { cwd: work, encoding: 'utf8', timeout: 20e3 });
  const check = (name, fn) => { try { const [ok, detail] = fn(); out.push({ name, ok, detail }); } catch (e) { out.push({ name, ok: false, detail: e.message }); } };
  try {
    const prof = testProfile({ cwd: work, sentinelHome: fake });
    check('test sandbox starts', () => { const r = run(prof, '/bin/sh', ['-c', 'echo ok']); return [r.status === 0 && /ok/.test(r.stdout), r.status === 0 ? 'ok' : (r.stderr || r.error?.message || `exit ${r.status}`).trim().slice(0, 200)]; });
    check("tests can't read Sentinel's token", () => { const r = run(prof, '/bin/cat', [path.join(fake, 'token')]); return [r.status !== 0 && !/probe/.test(r.stdout), r.status !== 0 ? 'denied' : 'READ SUCCEEDED']; });
    check('tests can write in their worktree', () => { const r = run(prof, '/bin/sh', ['-c', 'echo x > probe.txt && cat probe.txt']); return [r.status === 0, r.status === 0 ? 'ok' : (r.stderr || '').trim().slice(0, 200)]; });
    check("tests can't write in your home folder", () => { const r = run(prof, '/usr/bin/touch', [probe]); const wrote = fs.existsSync(probe); if (wrote) fs.rmSync(probe, { force: true }); return [!wrote, wrote ? 'WRITE SUCCEEDED' : 'denied']; });
    srv = net.createServer(c => c.destroy()); await new Promise((ok, no) => srv.once('error', no).listen(0, '127.0.0.1', ok)); const port = srv.address().port;
    check("tests can't reach localhost (HQ)", () => { const r = run(prof, process.execPath, ['-e', `require('net').connect(${port},'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(3))`]); return [r.status !== 0, r.status === 0 ? 'CONNECTED' : 'denied']; });
    if (claudeBin) check('Claude Code starts in the agent sandbox', () => { const r = run(agentProfile({ cwd: work, sentinelHome: fake }), claudeBin, ['--version']); return [r.status === 0, r.status === 0 ? r.stdout.trim().split('\n').pop().slice(0, 80) : (r.stderr || r.error?.message || `exit ${r.status}`).trim().slice(0, 200)]; });
  } finally { try { srv && srv.close(); } catch { } fs.rmSync(tmp, { recursive: true, force: true }); }
  return out;
}
