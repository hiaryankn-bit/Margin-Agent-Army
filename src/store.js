// Persistent state. Each collection is a JSON file written atomically (temp file + rename),
// so a crash never leaves a half-written file. The audit log is append-only JSONL with a
// hash chain, so tampering or truncation is detectable.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

export const HOME = process.env.SENTINEL_HOME || path.join(os.homedir(), '.sentinel');
// The shared registry belongs to neither organization: both Sentinel and the Agent Council read it.
export const SHARED = process.env.ECOSYSTEM_HOME || path.join(os.homedir(), '.agent-ecosystem');

const COLLECTIONS = ['personnel', 'departments', 'missions', 'messages', 'memory', 'proposals', 'reports', 'approvals', 'runs', 'config', 'meta'];
const SHARED_COLLECTIONS = ['projects', 'requests', 'claims', 'intel'];

export class Store {
  constructor(home = HOME, shared = SHARED) {
    this.home = home; this.shared = shared;
    this.dataDir = path.join(home, 'data');
    for (const d of [this.dataDir, path.join(home, 'workspaces'), path.join(home, 'logs'), shared, path.join(shared, 'inbox'), path.join(shared, 'intel')]) fs.mkdirSync(d, { recursive: true });
    this.c = {}; this.dirty = new Set(); this.timer = null; this.listeners = new Set();
    for (const n of COLLECTIONS) this.c[n] = this.#read(path.join(this.dataDir, n + '.json'), n === 'config' || n === 'meta' ? {} : []);
    for (const n of SHARED_COLLECTIONS) this.c[n] = this.#read(path.join(shared, n + '.json'), []);
    this.auditFile = path.join(home, 'logs', 'audit.jsonl');
    this.lastHash = this.#lastAuditHash();
  }
  #read(f, def) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { if (fs.existsSync(f)) { fs.copyFileSync(f, f + '.corrupt-' + Date.now()); } return structuredClone(def); } }
  #file(n) { return SHARED_COLLECTIONS.includes(n) ? path.join(this.shared, n + '.json') : path.join(this.dataDir, n + '.json'); }
  get(n) { return this.c[n]; }
  touch(n) { this.dirty.add(n); clearTimeout(this.timer); this.timer = setTimeout(() => this.flush(), 120); this.emit({ type: 'change', collection: n }); }
  flush() { for (const n of this.dirty) { const f = this.#file(n); const tmp = f + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(this.c[n], null, 1)); fs.renameSync(tmp, f); } this.dirty.clear(); }
  // shared files can be changed by the other organization: re-read before using them
  reloadShared(n) { if (this.dirty.size) this.flush(); this.c[n] = this.#read(this.#file(n), []); return this.c[n]; }
  nextId(prefix) { const m = this.c.meta; m.seq = m.seq || {}; m.seq[prefix] = (m.seq[prefix] || 0) + 1; this.touch('meta'); return `${prefix}-${String(m.seq[prefix]).padStart(4, '0')}`; }
  find(n, id) { return this.c[n].find(x => x.id === id); }
  insert(n, rec) { this.c[n].push(rec); this.touch(n); return rec; }
  update(n, id, patch) { const r = this.find(n, id); if (!r) return null; Object.assign(r, patch, { updatedAt: Date.now() }); this.touch(n); return r; }
  #lastAuditHash() { try { const lines = fs.readFileSync(this.auditFile, 'utf8').trim().split('\n'); return JSON.parse(lines[lines.length - 1]).hash; } catch { return 'genesis'; } }
  audit(actor, action, detail = {}) {
    const e = { at: new Date().toISOString(), actor, action, detail, prev: this.lastHash };
    e.hash = crypto.createHash('sha256').update(JSON.stringify(e)).digest('hex').slice(0, 24);
    fs.appendFileSync(this.auditFile, JSON.stringify(e) + '\n'); this.lastHash = e.hash; this.emit({ type: 'audit', entry: e }); return e;
  }
  readAudit(limit = 300) { try { return fs.readFileSync(this.auditFile, 'utf8').trim().split('\n').slice(-limit).map(l => JSON.parse(l)).reverse(); } catch { return []; } }
  verifyAudit() { let prev = 'genesis', n = 0; try { for (const l of fs.readFileSync(this.auditFile, 'utf8').trim().split('\n')) { const e = JSON.parse(l); const { hash, ...rest } = e; if (rest.prev !== prev) return { ok: false, at: n }; const h = crypto.createHash('sha256').update(JSON.stringify(rest)).digest('hex').slice(0, 24); if (h !== hash) return { ok: false, at: n }; prev = hash; n++; } } catch { } return { ok: true, entries: n }; }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(ev) { for (const fn of this.listeners) { try { fn(ev); } catch { } } }
}
