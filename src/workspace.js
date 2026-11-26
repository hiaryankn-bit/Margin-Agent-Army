// Development workspaces: every mission gets its own git worktree on its own branch, so agents
// never touch the user's checkout. Tests run with the project's own registered command.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64e6 }).trim();
export const tryGit = (cwd, ...a) => { try { return git(cwd, ...a); } catch (e) { return null; } };
export function isRepo(dir) { return tryGit(dir, 'rev-parse', '--is-inside-work-tree') === 'true'; }
export function baseBranch(dir) { return tryGit(dir, 'symbolic-ref', '--short', 'HEAD') || 'main'; }
export function head(dir, ref = 'HEAD') { return tryGit(dir, 'rev-parse', ref); }
export function isClean(dir) { return (tryGit(dir, 'status', '--porcelain') || '') === ''; }

export function createWorktree(store, project, missionId) {
  const root = path.join(store.home, 'workspaces', project.id); fs.mkdirSync(root, { recursive: true });
  const wt = path.join(root, missionId), branch = `sentinel/${missionId.toLowerCase()}`;
  const base = project.baseBranch || baseBranch(project.path);
  if (fs.existsSync(wt)) return { path: wt, branch, base, baseSha: head(project.path, base) };
  const exists = tryGit(project.path, 'rev-parse', '--verify', branch);
  if (exists) git(project.path, 'worktree', 'add', wt, branch); else git(project.path, 'worktree', 'add', '-b', branch, wt, base);
  return { path: wt, branch, base, baseSha: head(project.path, base) };
}
export function diffStat(wt, baseSha) { const stat = tryGit(wt, 'diff', '--stat', baseSha) || ''; const files = (tryGit(wt, 'diff', '--name-only', baseSha) || '').split('\n').filter(Boolean); const untracked = (tryGit(wt, 'ls-files', '--others', '--exclude-standard') || '').split('\n').filter(Boolean); return { stat, files: [...new Set([...files, ...untracked])] }; }
export function diffText(wt, baseSha, max = 60000) { tryGit(wt, 'add', '-A'); const d = tryGit(wt, 'diff', '--cached', baseSha) || ''; return d.length > max ? d.slice(0, max) + `\n… (diff truncated, ${d.length} chars total)` : d; }
export function commitAll(wt, msg) { tryGit(wt, 'add', '-A'); if ((tryGit(wt, 'diff', '--cached', '--name-only') || '') === '') return null; git(wt, '-c', 'user.name=Sentinel Command', '-c', 'user.email=sentinel@localhost', 'commit', '-q', '-m', msg); return head(wt); }
export function removeWorktree(project, wt) { tryGit(project.path, 'worktree', 'remove', '--force', wt); }

// Run the project's registered test command (the only shell command Sentinel itself runs in a project).
export function runCommand(cwd, cmd, timeoutMs = 15 * 60e3) {
  return new Promise(resolve => {
    const t0 = Date.now(); let out = '';
    const ch = spawn('/bin/sh', ['-c', cmd], { cwd, env: { ...process.env, CI: '1', FORCE_COLOR: '0' } });
    const t = setTimeout(() => { try { ch.kill('SIGKILL'); } catch { } out += `\n[sentinel] killed after ${Math.round(timeoutMs / 60e3)} min`; }, timeoutMs);
    ch.stdout.on('data', b => { out += b; if (out.length > 2e6) out = out.slice(-1e6); }); ch.stderr.on('data', b => { out += b; if (out.length > 2e6) out = out.slice(-1e6); });
    ch.on('close', code => { clearTimeout(t); resolve({ code, ok: code === 0, ms: Date.now() - t0, tail: out.slice(-4000) }); });
    ch.on('error', e => { clearTimeout(t); resolve({ code: -1, ok: false, ms: Date.now() - t0, tail: String(e.message) }); });
  });
}
// Merge a verified mission branch into the base branch of the user's checkout. Only called after approval.
export function mergeBranch(project, branch, message) {
  const p = project.path; const base = project.baseBranch || baseBranch(p);
  if (baseBranch(p) !== base) throw new Error(`Your checkout is on ${baseBranch(p)}, not ${base}. Switch to ${base} first.`);
  if (!isClean(p)) throw new Error('Your checkout has uncommitted changes. Commit or stash them first, then approve again.');
  const before = head(p);
  git(p, '-c', 'user.name=Sentinel Command', '-c', 'user.email=sentinel@localhost', 'merge', '--no-ff', '-m', message, branch);
  return { before, after: head(p) };
}
export function revertMerge(project, mergeSha) { const p = project.path; if (!isClean(p)) throw new Error('Your checkout has uncommitted changes.'); git(p, '-c', 'user.name=Sentinel Command', '-c', 'user.email=sentinel@localhost', 'revert', '--no-edit', '-m', '1', mergeSha); return head(p); }
// Light, deterministic reconnaissance facts: no model needed.
export function projectFacts(project) {
  const p = project.path; const f = { branch: baseBranch(p), head: (head(p) || '').slice(0, 10), dirty: !isClean(p) };
  f.recentCommits = (tryGit(p, 'log', '-15', '--pretty=%h %ad %s', '--date=short') || '').split('\n').filter(Boolean);
  const files = (tryGit(p, 'ls-files') || '').split('\n').filter(Boolean); f.fileCount = files.length;
  const sizes = []; for (const x of files) { try { const s = fs.statSync(path.join(p, x)).size; if (/\.(js|ts|tsx|jsx|py|go|rs|java|css|html|vue|svelte|swift|kt|rb|php|c|cc|cpp|h)$/i.test(x)) sizes.push([x, s]); } catch { } }
  f.largest = sizes.sort((a, b) => b[1] - a[1]).slice(0, 8).map(([x, s]) => `${x} (${Math.round(s / 1024)} KB)`);
  const markers = tryGit(p, 'grep', '-n', '-I', '-E', '\\b(TODO|FIXME|HACK|XXX)\\b', '--', '.') || ''; const ml = markers.split('\n').filter(Boolean); f.markerCount = ml.length; f.markers = ml.slice(0, 25).map(l => l.slice(0, 200));
  try { const pkg = JSON.parse(fs.readFileSync(path.join(p, 'package.json'), 'utf8')); f.scripts = pkg.scripts || {}; f.deps = Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) }); } catch { }
  f.readme = ['README.md', 'readme.md', 'CLAUDE.md'].map(n => path.join(p, n)).filter(x => fs.existsSync(x)).map(x => path.basename(x));
  return f;
}
