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
export function recall(store, owner, query, k = 6) {
  const p = store.find('personnel', owner); const q = new Set(tokens(query)); const now = Date.now();
  const pool = store.get('memory').filter(m => m.owner === owner || m.scope === 'org' || m.scope === 'shared' || (m.scope === 'dept' && p && m.dept === p.dept));
  return pool.map(m => { const t = tokens(m.text + ' ' + m.tags.join(' ')); let s = 0; for (const w of t) if (q.has(w)) s++; s = s / Math.sqrt(t.length + 1); if (m.owner === owner) s *= 1.4; if (m.kind === 'lesson') s *= 1.3; s += Math.max(0, 1 - (now - m.at) / (30 * 864e5)) * .15; return { m, s }; })
    .filter(x => x.s > .12).sort((a, b) => b.s - a.s).slice(0, k).map(x => x.m);
}
// Shared intelligence lives outside both organizations so either can read it; each file says who wrote it.
export function publishIntel(store, id, title, body, meta = {}) {
  const dir = path.join(store.shared, 'intel'); fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `sentinel-${id}.md`);
  fs.writeFileSync(f, `---\nfrom: sentinel\nauthor: ${meta.from || 'sentinel'}\nproject: ${meta.project || ''}\nmission: ${meta.mission || ''}\nat: ${new Date().toISOString()}\n---\n# ${title}\n\n${body}\n`);
  const intel = store.reloadShared('intel'); intel.push({ id: `sentinel-${id}`, org: 'sentinel', title, file: f, project: meta.project || null, at: Date.now() }); store.touch('intel');
  return f;
}
// dedupe key for findings, proposals and missions so the same issue is not investigated twice
export function fingerprint(...parts) { const t = [...new Set(tokens(parts.join(' ')))].sort(); return t.slice(0, 14).join('|'); }
export function similar(a, b) { const A = new Set(a.split('|')), B = new Set(b.split('|')); let i = 0; for (const x of A) if (B.has(x)) i++; return i / Math.max(1, Math.min(A.size, B.size)); }
