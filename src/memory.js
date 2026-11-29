// Persistent memory. Each member has private memory; departments and the whole organization
// have shared knowledge; "shared" entries are also published to the ecosystem intel folder
// that the Agent Council can read. Retrieval is keyword-scored with a recency boost.
import fs from 'node:fs';
import path from 'node:path';

const STOP = new Set('the a an and or of to in on for with is are was be by it this that as at from not no but if then than into over under via per its your their our we you they'.split(' '));
export const tokens = s => String(s || '').toLowerCase().replace(/[^a-z0-9_\s.-]/g, ' ').split(/\s+/).filter(w => w.length > 2 && !STOP.has(w));

export function remember(store, owner, kind, text, o = {}) {
  const mem = store.get('memory'); text = String(text).trim().slice(0, 1200); if (!text) return null;
  if (mem.some(m => m.owner === owner && m.text === text)) return null;
  const p = store.find('personnel', owner);
  const e = { id: store.nextId('MEM'), owner, dept: o.dept || (p && p.dept) || null, kind, text, tags: o.tags || [], project: o.project || null, mission: o.mission || null, scope: o.scope || 'private', at: Date.now() };
  mem.push(e); if (mem.length > 6000) mem.splice(0, mem.length - 6000); store.touch('memory');
  if (e.scope === 'shared') publishIntel(store, `${e.id}`, `${kind}: ${text.slice(0, 60)}`, text, { from: owner, project: e.project, mission: e.mission });
  return e;
}
// Keyword relevance (rarer words count more), boosted for the member's own memories and for lessons,
// plus a small recency bonus. A memory must share at least one meaningful word with the query: recency
// alone never makes an unrelated memory "relevant".
export function recall(store, owner, query, k = 6) {
  const p = store.find('personnel', owner); const q = new Set(tokens(query)); if (!q.size) return []; const now = Date.now();
  const pool = store.get('memory').filter(m => m.owner === owner || m.scope === 'org' || m.scope === 'shared' || (m.scope === 'dept' && p && m.dept === p.dept));
  const docs = pool.map(m => ({ m, t: new Set(tokens(m.text + ' ' + (m.tags || []).join(' '))) }));
  const df = new Map(); for (const { t } of docs) for (const w of t) if (q.has(w)) df.set(w, (df.get(w) || 0) + 1);
  return docs.map(({ m, t }) => { let s = 0, hits = 0; for (const w of t) if (q.has(w)) { hits++; s += Math.log(1 + docs.length / df.get(w)); } if (!hits) return null; s = s / Math.sqrt(t.size + 1); if (m.owner === owner) s *= 1.4; if (m.kind === 'lesson') s *= 1.3; s *= 1 + Math.max(0, 1 - (now - m.at) / (30 * 864e5)) * .25; return { m, s, hits }; })
    .filter(x => x && (x.hits >= 2 || x.s > .25)).sort((a, b) => b.s - a.s || b.m.at - a.m.at).slice(0, k).map(x => x.m);
}
// Shared intelligence lives outside both organizations so either can read it; each file says who wrote it.
export function publishIntel(store, id, title, body, meta = {}) {
  const dir = path.join(store.shared, 'intel'); fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `sentinel-${id}.md`);
  fs.writeFileSync(f, `---\nfrom: sentinel\nauthor: ${meta.from || 'sentinel'}\nproject: ${meta.project || ''}\nmission: ${meta.mission || ''}\nat: ${new Date().toISOString()}\n---\n# ${title}\n\n${body}\n`, { mode: 0o600 });
  const rec = { id: `sentinel-${id}`, org: 'sentinel', title, file: f, project: meta.project || null, at: Date.now() };
  const upsert = intel => { const i = intel.findIndex(x => x.id === rec.id); if (i >= 0) Object.assign(intel[i], rec); else intel.push(rec); };
  if (store.mutateShared) store.mutateShared('intel', upsert); else { upsert(store.reloadShared('intel')); store.touch('intel'); }
  return f;
}
// Dedupe key for findings, proposals and missions so the same issue is not investigated twice.
// All distinct words, sorted; commit hashes, numbers and the project id (pass it as the last part
// only to strip it: comparisons are always within one project anyway) carry no meaning and are dropped.
const NOISE = w => /^\d+$/.test(w) || (/^[0-9a-f]{7,40}$/.test(w) && /\d/.test(w));
export function fingerprint(text, ...strip) { const drop = new Set(strip.flatMap(x => tokens(x))); return [...new Set(tokens(text))].filter(w => !NOISE(w) && !drop.has(w)).sort().slice(0, 64).join('|'); }
// Jaccard similarity over all tokens. Texts with fewer than 3 meaningful words are only "similar" when identical.
export function similar(a, b) { const A = new Set(String(a || '').split('|').filter(Boolean)), B = new Set(String(b || '').split('|').filter(Boolean)); if (!A.size || !B.size) return 0; let i = 0; for (const x of A) if (B.has(x)) i++; if (Math.min(A.size, B.size) < 3) return i === A.size && i === B.size ? 1 : 0; return i / (A.size + B.size - i); }
