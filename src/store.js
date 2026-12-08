// Persistent state. Each collection is a JSON file written atomically (temp file + rename),
// so a crash never leaves a half-written file. The audit log is append-only JSONL with a
// hash chain plus a head file, so tampering or truncation is detectable.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

export const HOME = process.env.SENTINEL_HOME || path.join(os.homedir(), '.sentinel');
// The shared registry belongs to neither organization: both Sentinel and the Agent Council read it.
export const SHARED = process.env.ECOSYSTEM_HOME || path.join(os.homedir(), '.agent-ecosystem');

const COLLECTIONS = ['personnel', 'departments', 'missions', 'messages', 'memory', 'proposals', 'reports', 'approvals', 'runs', 'orders', 'config', 'meta'];
const SHARED_COLLECTIONS = ['projects', 'requests', 'claims', 'intel'];
// What Sentinel may write in each shared file. Everything else on disk belongs to the other organization
// (or is written by the liaison under its own lock) and is always taken from disk, never overwritten.
const OWN = { claims: r => r && r.org === 'sentinel', intel: r => r && r.org === 'sentinel', projects: () => true, requests: () => false };
const LOCK_STALE_MS = 30e3, LOCK_WAIT_MS = 10e3;
const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// The ecosystem's lock protocol (see skills/council-envoy): `mkdir <file>.lock` succeeds for exactly one writer.
export function withLock(file, fn) {
  const lock = file + '.lock'; const t0 = Date.now();
  for (;;) {
    try { fs.mkdirSync(lock); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) { const gone = `${lock}.stale-${process.pid}-${crypto.randomBytes(3).toString('hex')}`; fs.renameSync(lock, gone); fs.rmdirSync(gone); continue; } } catch { continue; }
      if (Date.now() - t0 > LOCK_WAIT_MS) throw new Error(`${path.basename(file)} is locked by another writer`);
      pause(5 + Math.random() * 20);
    }
  }
  try { return fn(); } finally { try { fs.rmdirSync(lock); } catch { } }
}
// {ok, value}: a missing or empty file is ok (empty); a file that doesn't parse is NOT ok and must never be overwritten
function readShared(f) { let t; try { t = fs.readFileSync(f, 'utf8'); } catch (e) { return { ok: e.code === 'ENOENT', value: [] }; } if (!t.trim()) return { ok: true, value: [] }; try { const v = JSON.parse(t); return Array.isArray(v) ? { ok: true, value: v } : { ok: false, value: [] }; } catch { return { ok: false, value: [] }; } }
const key = r => r && typeof r === 'object' ? (r.id != null ? 'id:' + r.id : `k:${r.org}|${r.mission}|${r.project}`) : null;
const hashOf = e => crypto.createHash('sha256').update(JSON.stringify(e)).digest('hex').slice(0, 24);

function writeAtomic(f, v) { const tmp = `${f}.${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`; try { fs.writeFileSync(tmp, JSON.stringify(v, null, 1), { mode: 0o600 }); fs.renameSync(tmp, f); } catch (e) { try { fs.unlinkSync(tmp); } catch { } throw e; } }

// The audit log can be read and checked without a Store (and without HQ running): `sentinel audit` does.
// Newest first.
export function readAuditFile(file, limit = 300) { try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-limit).flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } }).reverse(); } catch { return []; } }
// Every line must parse and chain to the previous one; the head file catches truncation of the tail.
// The head is read before the log: HQ appends an entry and then moves the head, so a log read after
// the head always reaches it, even while HQ is writing.
export function verifyAuditFile(file, headFile) {
  let head = null; try { head = JSON.parse(fs.readFileSync(headFile, 'utf8')); } catch { }
  let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch { }
  let prev = 'genesis', n = 0, atHead = null;
  for (const l of text.split('\n').filter(Boolean)) {
    let e; try { e = JSON.parse(l); } catch { return { ok: false, at: n, reason: 'unreadable entry' }; }
    const { hash, ...rest } = e; if (rest.prev !== prev) return { ok: false, at: n, reason: 'broken chain' };
    if (hashOf(rest) !== hash) return { ok: false, at: n, reason: 'entry altered' }; prev = hash; n++;
    if (head && n === head.n) atHead = hash;
  }
  if (head && head.n > 0 && atHead !== head.hash) return { ok: false, at: n, reason: 'log truncated or rewritten' };
  return { ok: true, entries: n };
}

export class Store {
  constructor(home = HOME, shared = SHARED) {
    this.home = home; this.shared = shared;
    this.dataDir = path.join(home, 'data');
    for (const d of [home, this.dataDir, path.join(home, 'workspaces'), path.join(home, 'logs')]) { fs.mkdirSync(d, { recursive: true, mode: 0o700 }); try { fs.chmodSync(d, 0o700); } catch { } }
    for (const d of [shared, path.join(shared, 'inbox'), path.join(shared, 'intel')]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
    this.c = {}; this.dirty = new Set(); this.timer = null; this.listeners = new Set(); this.snap = {}; this.retryMs = 0;
    for (const n of COLLECTIONS) this.c[n] = this.#read(path.join(this.dataDir, n + '.json'), n === 'config' || n === 'meta' ? {} : []);
    for (const n of SHARED_COLLECTIONS) { const r = readShared(this.#file(n)); if (!r.ok) this.#quarantine(this.#file(n)); this.c[n] = r.value; this.#snapshot(n); }
    this.auditFile = path.join(home, 'logs', 'audit.jsonl'); this.headFile = path.join(home, 'logs', 'audit.head');
    const torn = this.#repairTornTail(); const last = this.#lastAudit(); this.lastHash = last.hash; this.auditN = last.n;
    this.#migrateOrders(); this.#reconcileSeq();
    if (torn) this.audit('system', 'audit.recovered', { tornBytes: torn });
  }
  // a crash mid-append leaves a partial last line that never became an entry: set it aside, keep the chain
  #repairTornTail() { try { const t = fs.readFileSync(this.auditFile, 'utf8'); if (!t || t.endsWith('\n')) return 0; const i = t.lastIndexOf('\n') + 1; fs.writeFileSync(this.auditFile + '.torn-' + Date.now(), t.slice(i)); fs.truncateSync(this.auditFile, Buffer.byteLength(t.slice(0, i))); return t.length - i; } catch { return 0; } }
  #quarantine(f) { try { fs.copyFileSync(f, f + '.corrupt-' + Date.now()); } catch { } this.emit({ type: 'error', file: f, error: 'unreadable shared file; Sentinel will not write it until it parses again' }); }
  #snapshot(n) { this.snap[n] = { arr: this.c[n], recs: new Map(this.c[n].map(r => [key(r), JSON.stringify(r)])) }; }
  #read(f, def) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { if (fs.existsSync(f)) { fs.copyFileSync(f, f + '.corrupt-' + Date.now()); } return structuredClone(def); } }
  #file(n) { return SHARED_COLLECTIONS.includes(n) ? path.join(this.shared, n + '.json') : path.join(this.dataDir, n + '.json'); }
  // Orders used to live in meta.orders. Move them into the orders collection: orders.json is written
  // before meta.json, and records are matched by id, so a crash between the two writes just repeats
  // the move on the next start instead of losing or duplicating an order.
  #migrateOrders() {
    if (!Array.isArray(this.c.orders)) this.c.orders = [];
    const m = this.c.meta; if (!m || !('orders' in m)) return;
    const have = new Set(this.c.orders.map(o => o && o.id));
    const moved = (Array.isArray(m.orders) ? m.orders : []).filter(o => o && typeof o === 'object' && o.id && !have.has(o.id));
    this.c.orders.push(...moved); delete m.orders;
    try { if (moved.length) writeAtomic(this.#file('orders'), this.c.orders); writeAtomic(this.#file('meta'), m); }
    catch { if (moved.length) this.touch('orders'); this.touch('meta'); }
  }
  // ids must never be reused, even if meta.json was lost or lagged behind the other files in a crash
  #reconcileSeq() { const m = this.c.meta; m.seq = m.seq || {}; for (const n of COLLECTIONS) if (Array.isArray(this.c[n])) for (const r of this.c[n]) { const x = /^([A-Z]+)-(\d+)$/.exec(r && r.id || ''); if (x && +x[2] > (m.seq[x[1]] || 0)) m.seq[x[1]] = +x[2]; } }
  get(n) { return this.c[n]; }
  // debounced, but never starved: a steady stream of touches still flushes within 120 ms of the first
  touch(n) { this.dirty.add(n); if (!this.timer) this.timer = setTimeout(() => { this.timer = null; this.flush(); }, 120); this.emit({ type: 'change', collection: n }); }
  flush() {
    clearTimeout(this.timer); this.timer = null; let failed = false;
    for (const n of [...this.dirty]) {
      const f = this.#file(n);
      try { if (SHARED_COLLECTIONS.includes(n)) this.#flushShared(n, f); else writeAtomic(f, this.c[n]); this.dirty.delete(n); }
      catch (e) { failed = true; this.emit({ type: 'error', collection: n, error: e.message }); }
    }
    // a shared file that was locked or unreadable is retried with backoff (never overwritten blindly)
    if (failed) { this.retryMs = Math.min(30e3, (this.retryMs || 500) * 2); if (!this.timer) this.timer = setTimeout(() => { this.timer = null; this.flush(); }, this.retryMs); if (this.timer.unref) this.timer.unref(); } else this.retryMs = 0;
  }
  // Locked read-merge-write. claims/intel: Sentinel's own records come from memory, everyone else's from disk.
  // projects (anyone may write): only records Sentinel changed, added or removed since it last read are applied.
  #flushShared(n, f) {
    if (n === 'requests') return; // the liaison owns requests.json and writes it under the lock itself
    withLock(f, () => {
      const disk = readShared(f); if (!disk.ok) throw new Error(`${path.basename(f)} doesn't parse; not overwriting it`);
      const mem = this.c[n]; let out;
      if (n === 'projects') {
        const snap = this.snap[n] && this.snap[n].arr === mem ? this.snap[n].recs : new Map(); const memKeys = new Set(mem.map(key));
        const edits = new Map(mem.filter(r => snap.get(key(r)) !== JSON.stringify(r)).map(r => [key(r), r]));
        out = disk.value.filter(r => !(snap.has(key(r)) && !memKeys.has(key(r)))).map(r => { const e = edits.get(key(r)); if (e) edits.delete(key(r)); return e || r; });
        out.push(...edits.values());
      } else out = [...disk.value.filter(r => !OWN[n](r)), ...mem.filter(r => OWN[n](r))];
      writeAtomic(f, out);
      // keep object identity (as reloadShared does): a record held across an await must stay the live copy
      const byKey = new Map(mem.map(r => [key(r), r]));
      const live = out.map(r => { const old = byKey.get(key(r)); if (!old || old === r) return r; for (const k of Object.keys(old)) if (!(k in r)) delete old[k]; return Object.assign(old, r); });
      mem.length = 0; mem.push(...live); this.#snapshot(n);
    });
  }
  // The locked API for shared files: under `<file>.lock` (the envoy's mkdir lock, 30 s stale), re-read the
  // file, let fn change the array in place, write it atomically, then refresh this.c[name] (same objects).
  // A file that doesn't parse is never written: the call throws instead. Returns fn's return value.
  mutateShared(name, fn) {
    if (!SHARED_COLLECTIONS.includes(name)) throw new Error(`${name} is not a shared collection`);
    if (this.dirty.has(name)) { this.flush(); if (this.dirty.has(name)) throw new Error(`${name}.json could not be saved; not changing it now`); }
    const f = this.#file(name); let out;
    withLock(f, () => { const r = readShared(f); if (!r.ok) throw new Error(`${path.basename(f)} doesn't parse; not overwriting it`); const arr = r.value; out = fn(arr); writeAtomic(f, arr); });
    this.reloadShared(name); return out;
  }
  // Shared files can be changed by the other organization: re-read before using them. Records keep
  // their object identity (matched by id), so code holding a record across an await still writes
  // to the live copy instead of an orphan that is never saved.
  reloadShared(n) {
    if (this.dirty.size) this.flush();
    const r = readShared(this.#file(n)); if (!r.ok) { this.#quarantine(this.#file(n)); return this.c[n]; } // keep what we had
    const fresh = r.value; const cur = this.c[n] || []; const byKey = new Map(cur.map(r => [key(r), r]));
    const merged = fresh.map(r => { const old = byKey.get(key(r)); if (!old || old === r) return r; for (const k of Object.keys(old)) if (!(k in r)) delete old[k]; return Object.assign(old, r); });
    cur.length = 0; cur.push(...merged); this.c[n] = cur; this.#snapshot(n); return cur;
  }
  nextId(prefix) { const m = this.c.meta; m.seq = m.seq || {}; m.seq[prefix] = (m.seq[prefix] || 0) + 1; this.touch('meta'); return `${prefix}-${String(m.seq[prefix]).padStart(4, '0')}`; }
  find(n, id) { return this.c[n].find(x => x.id === id); }
  insert(n, rec) { this.c[n].push(rec); this.touch(n); return rec; }
  update(n, id, patch) { const r = this.find(n, id); if (!r) return null; Object.assign(r, patch, { updatedAt: Date.now() }); this.touch(n); return r; }
  // last intact entry (a crash can leave a torn last line; the chain continues from the last good one)
  #lastAudit() { let lines = []; try { lines = fs.readFileSync(this.auditFile, 'utf8').split('\n').filter(Boolean); } catch { } for (let i = lines.length - 1; i >= 0; i--) { try { const e = JSON.parse(lines[i]); if (e.hash) return { hash: e.hash, n: i + 1 }; } catch { } } return { hash: 'genesis', n: 0 }; }
  audit(actor, action, detail = {}) {
    const e = { at: new Date().toISOString(), actor, action, detail, prev: this.lastHash };
    e.hash = hashOf(e);
    fs.appendFileSync(this.auditFile, JSON.stringify(e) + '\n', { mode: 0o600 }); this.lastHash = e.hash; this.auditN++;
    try { writeAtomic(this.headFile, { hash: e.hash, n: this.auditN }); } catch { }
    this.emit({ type: 'audit', entry: e }); return e;
  }
  readAudit(limit = 300) { return readAuditFile(this.auditFile, limit); }
  verifyAudit() { return verifyAuditFile(this.auditFile, this.headFile); }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(ev) { for (const fn of this.listeners) { try { fn(ev); } catch { } } }
}
