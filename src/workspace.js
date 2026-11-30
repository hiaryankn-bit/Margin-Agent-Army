// Development workspaces: every mission gets its own git worktree on its own branch, so agents
// never touch the user's checkout. Tests run with the project's own registered command.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { wrapTest } from './sandbox.js';

export const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64e6 }).trim();
export const tryGit = (cwd, ...a) => { try { return git(cwd, ...a); } catch (e) { return null; } };
export function isRepo(dir) { return tryGit(dir, 'rev-parse', '--is-inside-work-tree') === 'true'; }
// the branch checked out in dir, or null when HEAD is detached
export function currentBranch(dir) { return tryGit(dir, 'symbolic-ref', '-q', '--short', 'HEAD'); }
// the branch work should start from: the checked-out branch, else the remote's default, else main/master
export function baseBranch(dir) {
  const cur = currentBranch(dir); if (cur) return cur;
  const remote = tryGit(dir, 'symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD'); if (remote) return remote.replace(/^origin\//, '');
  for (const b of ['main', 'master', 'trunk', 'develop']) if (tryGit(dir, 'rev-parse', '-q', '--verify', `refs/heads/${b}`)) return b;
  return 'main';
}
export function head(dir, ref = 'HEAD') { return tryGit(dir, 'rev-parse', '-q', '--verify', ref + '^{commit}'); }
export function isClean(dir) { return (tryGit(dir, 'status', '--porcelain', '--untracked-files=no') || '') === ''; }
const isWorktree = dir => fs.existsSync(path.join(dir, '.git')) && isRepo(dir);

// Creates (or, after a restart, reopens) the mission's worktree. Handles a leftover folder that is no
// longer a worktree, a branch left by an earlier Sentinel home, and a branch checked out elsewhere.
// baseSha is where the branch forked from the base, so diffs stay correct even if the base moved on.
// council-* folders under workspaces/ are the council's read-only copies (they hold its session records):
// Sentinel's mission workspace code never creates, sets aside or removes them.
export const isCouncilDir = p => /^council-/i.test(path.basename(String(p || '')));
export function createWorktree(store, project, missionId) {
  if (isCouncilDir(missionId)) throw new Error('council-* workspaces belong to the Agent Council');
  const root = path.join(store.home, 'workspaces', project.id); fs.mkdirSync(root, { recursive: true });
  const wt = path.join(root, missionId); let branch = `sentinel/${missionId.toLowerCase()}`;
  const base = project.baseBranch || baseBranch(project.path);
  const baseSha = head(project.path, base); if (!baseSha) throw new Error(`Base branch "${base}" has no commits in ${project.path}. Commit something first (or set the project's base branch).`);
  const forkPoint = br => tryGit(project.path, 'merge-base', base, br) || baseSha;
  tryGit(project.path, 'worktree', 'prune');
  if (fs.existsSync(wt)) {
    if (isWorktree(wt)) { const br = currentBranch(wt) || branch; return { path: wt, branch: br, base, baseSha: forkPoint(br), reused: true }; }
    fs.renameSync(wt, `${wt}.stale-${Date.now()}`); // not a worktree any more: set it aside, never delete
  }
  // a branch with this name but no worktree here came from an earlier run (or is checked out
  // somewhere else): never build on its old commits, take a fresh name
  if (tryGit(project.path, 'rev-parse', '-q', '--verify', `refs/heads/${branch}`)) { let i = 2; while (tryGit(project.path, 'rev-parse', '-q', '--verify', `refs/heads/${branch}-${i}`)) i++; branch = `${branch}-${i}`; }
  git(project.path, 'worktree', 'add', '-q', '-b', branch, wt, baseSha);
  return { path: wt, branch, base, baseSha };
}
// dependency folders and OS litter an agent may create while running tests never belong in a mission commit
const NEVER_COMMIT_RE = /(^|\/)(node_modules|__pycache__)\/|(^|\/)\.DS_Store$/;
const NEVER_COMMIT = [':(exclude,glob)**/node_modules/**', ':(exclude,glob)**/.DS_Store', ':(exclude,glob)**/__pycache__/**'];
export function diffStat(wt, baseSha) { const stat = tryGit(wt, 'diff', '--stat', baseSha) || ''; const files = (tryGit(wt, 'diff', '--name-only', baseSha) || '').split('\n').filter(Boolean); const untracked = (tryGit(wt, 'ls-files', '--others', '--exclude-standard') || '').split('\n').filter(f => f && !NEVER_COMMIT_RE.test(f)); return { stat, files: [...new Set([...files, ...untracked])] }; }
export function diffText(wt, baseSha, max = 60000) { tryGit(wt, 'add', '-A', '--', '.', ...NEVER_COMMIT); const d = tryGit(wt, 'diff', '--cached', baseSha) || ''; return d.length > max ? d.slice(0, max) + `\n… (diff truncated, ${d.length} chars total)` : d; }
export function commitAll(wt, msg) { tryGit(wt, 'add', '-A', '--', '.', ...NEVER_COMMIT); if ((tryGit(wt, 'diff', '--cached', '--name-only') || '') === '') return null; git(wt, '-c', 'user.name=Sentinel Command', '-c', 'user.email=sentinel@localhost', 'commit', '-q', '-m', msg); return head(wt); }
export function removeWorktree(project, wt) { if (isCouncilDir(wt)) return; if (wt) tryGit(project.path, 'worktree', 'remove', '--force', wt); tryGit(project.path, 'worktree', 'prune'); }

// every running test command (its process group), so an emergency halt can stop them too
const running = new Set();
export function killAll() { let n = 0; for (const k of running) { k('SIGTERM'); setTimeout(() => k('SIGKILL'), 3000).unref(); n++; } return n; }
// Run the project's registered test command (the only shell command Sentinel itself runs in a project).
// It runs in its own process group so a timeout kills the whole tree (npm → node → ...), and the
// result never waits on a grandchild that keeps the output pipe open. On macOS it runs under
// sandbox-exec (src/sandbox.js): no network, no reads of Sentinel's home or credentials, writes only
// in cwd and temp folders. opts.loopback lets tests reach their own servers on 127.0.0.1 (not HQ).
export function runCommand(cwd, cmd, timeoutMs = 15 * 60e3, maxTail = 4000, opts = {}) {
  return new Promise(resolve => {
    const t0 = Date.now(); let out = '', timedOut = false, done = false, grace = null, sandboxed = false;
    const finish = (code, extra = '') => { if (done) return; done = true; running.delete(kill); clearTimeout(t); clearTimeout(grace); out += extra; resolve({ code, ok: code === 0 && !timedOut, ms: Date.now() - t0, timedOut, sandboxed, tail: out.slice(-maxTail) }); };
    let w; try { w = wrapTest(cwd, cmd, { loopback: !!opts.loopback }); } catch (e) { return resolve({ code: -1, ok: false, ms: 0, timedOut, sandboxed, tail: `[sentinel] could not build the sandbox: ${e.message}` }); }
    sandboxed = w.sandboxed;
    // inside the sandbox home is read-only, so package managers get caches in the temp folder
    const caches = sandboxed ? { npm_config_cache: path.join(os.tmpdir(), 'sentinel-npm-cache'), XDG_CACHE_HOME: path.join(os.tmpdir(), 'sentinel-cache') } : {};
    let ch; try { ch = spawn(w.bin, w.args, { cwd, detached: true, env: { ...process.env, CI: '1', FORCE_COLOR: '0', ...caches } }); } catch (e) { return resolve({ code: -1, ok: false, ms: 0, timedOut, sandboxed, tail: String(e.message) }); }
    const kill = s => { try { process.kill(-ch.pid, s); } catch { try { ch.kill(s); } catch { } } }; running.add(kill);
    const t = setTimeout(() => { timedOut = true; out += `\n[sentinel] killed after ${Math.round(timeoutMs / 60e3 * 10) / 10} min`; kill('SIGTERM'); setTimeout(() => kill('SIGKILL'), 3000).unref(); }, timeoutMs);
    const add = b => { out += b; if (out.length > 2e6) out = out.slice(-1e6); };
    ch.stdout.setEncoding('utf8'); ch.stderr.setEncoding('utf8'); ch.stdout.on('data', add); ch.stderr.on('data', add);
    ch.on('exit', code => { grace = setTimeout(() => { kill('SIGKILL'); finish(code); }, 2000); });
    ch.on('close', code => finish(code));
    ch.on('error', e => finish(-1, String(e.message)));
  });
}
// Merge a verified mission branch into the base branch of the user's checkout. Only called after approval.
// A conflicting merge is aborted, so the user's checkout is never left half-merged.
export function mergeBranch(project, branch, message) {
  const p = project.path; const base = project.baseBranch || baseBranch(p); const cur = currentBranch(p);
  if (cur !== base) throw new Error(cur ? `Your checkout is on ${cur}, not ${base}. Switch to ${base} first.` : `Your checkout has a detached HEAD. Check out ${base} first.`);
  if (!isClean(p)) throw new Error('Your checkout has uncommitted changes. Commit or stash them first, then approve again.');
  const conflicts = mergeConflicts(p, 'HEAD', branch); if (conflicts) throw new Error(`${branch} conflicts with ${base} in: ${conflicts.join(', ') || 'unknown files'}. Nothing was changed; the branch needs rework.`);
  const before = head(p);
  try { git(p, '-c', 'user.name=Sentinel Command', '-c', 'user.email=sentinel@localhost', 'merge', '--no-ff', '-m', message, branch); }
  catch (e) { tryGit(p, 'merge', '--abort'); throw new Error(`Merging ${branch} into ${base} failed (${(e.stderr || e.message).toString().split('\n').find(l => /conflict|error|fatal/i.test(l)) || 'git error'}). Nothing was changed; the branch needs rework.`); }
  return { before, after: head(p) };
}
// Dry-run a merge without touching the checkout (git merge-tree, git >= 2.38; --merge-base needs 2.40).
// Returns null when it merges cleanly, the conflicting files otherwise; null too if git can't tell (the real
// merge still aborts cleanly on a conflict).
export function mergeConflicts(dir, ours, theirs, base = null) {
  try { execFileSync('git', ['merge-tree', '--write-tree', '--name-only', ...(base ? [`--merge-base=${base}`] : []), ours, theirs], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); return null; }
  catch (e) { if (e.status !== 1) return null; const lines = String(e.stdout || '').split('\n').slice(1); const files = []; for (const l of lines) { if (!l.trim()) break; files.push(l.trim()); } return [...new Set(files)]; }
}
// Put paths matching a prefix back to how they were at baseSha (used for paths agents must never change).
// Returns the files restored; commits the restoration so the mission branch never carries those changes.
export function restorePaths(wt, baseSha, prefixes) {
  const changed = [...new Set([...(tryGit(wt, 'diff', '--name-only', baseSha) || '').split('\n'), ...(tryGit(wt, 'ls-files', '--others', '--exclude-standard') || '').split('\n')])].filter(f => f && prefixes.some(p => f === p.replace(/\/$/, '') || f.startsWith(p)));
  for (const f of changed) { if (tryGit(wt, 'cat-file', '-e', `${baseSha}:${f}`) !== null) git(wt, 'checkout', baseSha, '--', f); else { tryGit(wt, 'rm', '-q', '-f', '--cached', '--', f); try { fs.rmSync(path.join(wt, f), { force: true }); } catch { } } }
  if (changed.length) commitAll(wt, `Sentinel: undo changes to protected paths (${changed.slice(0, 5).join(', ')})`);
  return changed;
}
export function revertMerge(project, mergeSha) {
  const p = project.path; if (!isClean(p)) throw new Error('Your checkout has uncommitted changes.');
  // reverting merge M (mainline 1) is the 3-way merge of HEAD and M^1 with M as the base
  const conflicts = mergeConflicts(p, 'HEAD', `${mergeSha}^1`, mergeSha); if (conflicts) throw new Error(`Reverting ${mergeSha.slice(0, 8)} conflicts with later changes in: ${conflicts.join(', ') || 'unknown files'}. Nothing was changed; revert it by hand.`);
  try { git(p, '-c', 'user.name=Sentinel Command', '-c', 'user.email=sentinel@localhost', 'revert', '--no-edit', '-m', '1', mergeSha); }
  catch (e) { tryGit(p, 'revert', '--abort'); throw new Error(`Reverting ${mergeSha.slice(0, 8)} conflicts with later changes. Nothing was changed; revert it by hand.`); }
  return head(p);
}
// Light, deterministic reconnaissance facts: no model needed.
export function projectFacts(project) {
  const p = project.path; const f = { branch: currentBranch(p) || '(detached)', head: (head(p) || '').slice(0, 10), dirty: !isClean(p) };
  f.recentCommits = (tryGit(p, 'log', '-15', '--pretty=%h %ad %s', '--date=short') || '').split('\n').filter(Boolean);
  const files = (tryGit(p, 'ls-files') || '').split('\n').filter(Boolean); f.fileCount = files.length;
  const sizes = []; for (const x of files) { try { const s = fs.statSync(path.join(p, x)).size; if (/\.(js|ts|tsx|jsx|py|go|rs|java|css|html|vue|svelte|swift|kt|rb|php|c|cc|cpp|h)$/i.test(x)) sizes.push([x, s]); } catch { } }
  f.largest = sizes.sort((a, b) => b[1] - a[1]).slice(0, 8).map(([x, s]) => `${x} (${Math.round(s / 1024)} KB)`);
  const markers = tryGit(p, 'grep', '-n', '-I', '-E', '\\b(TODO|FIXME|HACK|XXX)\\b', '--', '.') || ''; const ml = markers.split('\n').filter(Boolean); f.markerCount = ml.length; f.markers = ml.slice(0, 25).map(l => l.slice(0, 200));
  try { const pkg = JSON.parse(fs.readFileSync(path.join(p, 'package.json'), 'utf8')); f.scripts = pkg.scripts || {}; f.deps = Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) }); } catch { }
  f.readme = ['README.md', 'readme.md', 'CLAUDE.md'].map(n => path.join(p, n)).filter(x => fs.existsSync(x)).map(x => path.basename(x));
  return f;
}
