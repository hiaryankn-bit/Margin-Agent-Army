// Headquarters server: a local-only HTTP API with live updates (server-sent events) and the HQ app.
// Bound to 127.0.0.1 and protected by a random token, so nothing else on the network can command it.
// Defences: token auth on every /api route (including the event stream), Host check against DNS
// rebinding, Origin + JSON content-type checks against cross-site requests, body size limits,
// strict input validation, a static-file allowlist inside ui/, and a strict Content-Security-Policy.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { RANKS, RANK_TITLE, PROFILES, rankLevel, subordinates } from './org.js';
import { remember, tokens } from './memory.js';
import { isRepo } from './workspace.js';
import { sandboxStatus, SANDBOX_MODES } from './sandbox.js';

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
const MAX_BODY = 256 * 1024;
const MAX_STREAMS = 32;
const MODELS = ['opus', 'sonnet', 'haiku'];
const COUNCIL_MODES = ['brainstorm', 'quick', 'audit', 'deep'];
const PROJECT_STATUS = ['active', 'archived'];
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const SECURITY_HEADERS = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-resource-policy': 'same-origin' };

export function token(store) { const f = path.join(store.home, 'token'); try { return fs.readFileSync(f, 'utf8').trim(); } catch { const t = crypto.randomBytes(18).toString('base64url'); fs.writeFileSync(f, t, { mode: 0o600 }); return t; } }

// ---------- validation helpers ----------
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = m => { throw new HttpError(400, m); };
const notFound = (m = 'Not found') => { throw new HttpError(404, m); };
const conflict = m => { throw new HttpError(409, m); };
const str = (v, name, { max = 200, min = 0, required = false } = {}) => {
  if (v == null || v === '') { if (required) bad(`${name} is required`); return ''; }
  if (typeof v !== 'string') bad(`${name} must be text`);
  const s = v.trim(); if (required && !s) bad(`${name} is required`);
  if (s.length < min) bad(`${name} must be at least ${min} characters`);
  if (s.length > max) bad(`${name} must be at most ${max} characters`);
  return s;
};
const bool = (v, name) => { if (typeof v !== 'boolean') bad(`${name} must be true or false`); return v; };
const int = (v, name, lo, hi) => { if (typeof v !== 'number' || !Number.isInteger(v) || v < lo || v > hi) bad(`${name} must be a whole number from ${lo} to ${hi}`); return v; };
const num = (v, name, lo, hi) => { if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) bad(`${name} must be a number from ${lo} to ${hi}`); return v; };
const clampInt = (v, lo, hi, def) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def; };
const safeEq = (a, b) => { const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || '')); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const cookies = req => { const out = {}; for (const part of (req.headers.cookie || '').split(';')) { const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim(); } return out; };
// Settings the access token alone may change: only changes that make Sentinel do less, more slowly,
// more carefully or more cheaply (`sentinel settings` uses this). Anything else, including a change
// that only moves a schedule, needs the HQ browser session. Current values use the same defaults as
// the engine, scheduler and app. Returns the names in the patch that do NOT tighten.
const AUTONOMY = ['manual', 'assisted', 'full'];
const TIGHTEN = {
  sandbox: v => v === 'auto',
  autonomy: (v, c) => AUTONOMY.indexOf(v) <= AUTONOMY.indexOf(c.autonomy || 'assisted'),
  autonomous: v => v === false,
  jointReview: v => v === true, // more independent review of finished work
  dailyBudgetUsd: (v, c) => { const cur = c.dailyBudgetUsd ?? 10; return v > 0 && (cur <= 0 || v <= cur); }, // 0 means no limit
  maxAgents: (v, c) => v <= (c.maxAgents || 2),
  maxMissions: (v, c) => v <= (c.maxMissions || 2),
  maxAutoMissionsPerDay: (v, c) => v <= (c.maxAutoMissionsPerDay ?? 2),
  agentTimeoutMin: (v, c) => v <= (c.agentTimeoutMin || 25),
};
export const loosening = (patch, config) => Object.keys(patch).filter(k => !(TIGHTEN[k] && TIGHTEN[k](patch[k], config || {})));
// keyword search with a recency tie-break, used for memory and knowledge search
function search(items, q, text = m => m.text) {
  const qs = String(q || '').trim().toLowerCase(); if (!qs) return items.slice().sort((a, b) => (b.at || 0) - (a.at || 0));
  const qt = new Set(tokens(qs));
  return items.map(m => { const t = String(text(m) || '').toLowerCase(); let s = t.includes(qs) ? 3 : 0; for (const w of tokens(t)) if (qt.has(w)) s++; return { m, s }; })
    .filter(x => x.s > 0).sort((a, b) => b.s - a.s || (b.m.at || 0) - (a.m.at || 0)).map(x => x.m);
}

export function serve({ store, engine, cmd, liaison, scheduler, port = 7171 }) {
  const TOKEN = token(store); const clients = new Set();
  // Browser sessions. The token (in ~/.sentinel/token) is enough to look around and to give orders,
  // but anything that lets work reach your code without you (approving, changing settings, turning a
  // project's autonomy or test loopback on) also needs a browser session. Sessions are opened only by
  // the sign-in key in the link `sentinel start` prints. The key and the sessions live only in this
  // process's memory: they are never written to disk, so code that reads the token file can't get them.
  const LOGIN_KEY = crypto.randomBytes(18).toString('base64url');
  const sessions = new Map(); const MAX_SESSIONS = 16;
  const newSession = () => { const sid = crypto.randomBytes(24).toString('base64url'); sessions.set(sid, Date.now()); while (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value); return sid; };
  const signedIn = req => { const c = cookies(req).ss; let hit = false; if (c) for (const sid of sessions.keys()) if (safeEq(c, sid)) hit = true; return hit; };
  const needSession = (req, what) => { if (!signedIn(req)) throw new HttpError(403, `${what} needs the HQ app opened from the link \`sentinel start\` printed this time (it has a sign-in key that changes every start). The access token alone can't do this.`); };
  const meta = store.get('meta');
  // Orders are kept in meta so the Command Terminal can follow them across reloads and restarts.
  meta.orders = Array.isArray(meta.orders) ? meta.orders : [];
  for (const o of meta.orders) if (o.status === 'interpreting') { o.status = 'interrupted'; o.error = 'HQ restarted before the order was interpreted'; }
  store.touch('meta');

  // ---------- live events: coalesced so a burst of writes becomes one message ----------
  let pending = { collections: new Set(), audit: [] }, flushT = null;
  const send = obj => { const data = `data: ${JSON.stringify(obj)}\n\n`; for (const c of clients) { try { c.write(data); } catch { } } };
  const flushEvents = () => { flushT = null; if (!pending.collections.size && !pending.audit.length) return; send({ type: 'change', collections: [...pending.collections], audit: pending.audit.slice(-20) }); pending = { collections: new Set(), audit: [] }; };
  store.on(ev => {
    if (ev.type === 'change') pending.collections.add(ev.collection);
    else if (ev.type === 'audit') { pending.audit.push(ev.entry.action); pending.collections.add('audit'); }
    else if (ev.type === 'order') return send(ev);
    else return;
    if (!flushT) flushT = setTimeout(flushEvents, 150);
  });

  const json = (res, code, obj, extra = {}) => { if (res.headersSent) return res.end(); res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS, ...extra }); res.end(JSON.stringify(obj)); };
  const body = req => new Promise((ok, no) => {
    const len = Number(req.headers['content-length'] || 0); if (len > MAX_BODY) return no(new HttpError(413, 'Request too large'));
    const chunks = []; let size = 0, done = false;
    req.on('data', b => { if (done) return; size += b.length; if (size > MAX_BODY) { done = true; no(new HttpError(413, 'Request too large')); req.resume(); return; } chunks.push(b); });
    req.on('end', () => { if (done) return; done = true; const s = Buffer.concat(chunks).toString('utf8'); if (!s.trim()) return ok({}); try { const v = JSON.parse(s); if (!v || typeof v !== 'object' || Array.isArray(v)) return no(new HttpError(400, 'Expected a JSON object')); ok(v); } catch { no(new HttpError(400, 'Invalid JSON')); } });
    req.on('error', e => { if (!done) { done = true; no(e); } });
  });
  const authed = req => safeEq(cookies(req).st, TOKEN) || safeEq(req.headers['x-sentinel-token'], TOKEN);
  const headerAuthed = req => safeEq(req.headers['x-sentinel-token'], TOKEN);
  const actualPort = () => (srv.address() || {}).port || port;
  // DNS rebinding: only answer to our own loopback host names on our own port
  const hostOk = req => { const m = /^(127\.0\.0\.1|localhost|\[::1\])(?::(\d+))?$/i.exec(req.headers.host || ''); return !!m && Number(m[2] || 80) === actualPort(); };
  const P = id => store.find('personnel', id);
  const summary = p => p && ({ id: p.id, callsign: p.callsign, rank: p.rank, rankTitle: RANK_TITLE[p.rank], dept: p.dept, superior: p.superior, specialization: p.specialization, status: p.status, assignment: p.assignment, model: p.model, profile: p.profile, skills: p.skills || [], perf: p.perf });
  const projectOf = id => { const pj = cmd.project(id); if (!pj) bad('Unknown project'); return pj; };
  const outranks = (a, b) => rankLevel(a) < rankLevel(b); // lower index = higher rank
  const commands = id => store.get('departments').filter(d => d.commander === id || d.colonel === id);
  const wouldCycle = (id, superior) => { let s = P(superior), n = 0; while (s && n++ < 100) { if (s.id === id) return true; s = s.superior ? P(s.superior) : null; } return false; };
  const missionLite = m => ({ ...m, history: undefined, results: { review: m.results?.review && { verdict: m.results.review.verdict }, tests: m.results?.tests && { ran: m.results.tests.ran, ok: m.results.tests.ok } } });
  const orderView = o => ({ ...o, missions: (o.result?.missions || []).map(id => { const m = store.find('missions', id); return m ? { id: m.id, objective: m.objective, status: m.status, stage: m.stage, progress: m.progress || 0, waiting: m.waiting || null, verified: !!m.verified, project: m.project } : { id, missing: true }; }) });

  const routes = {
    // The HQ app runs same-origin with the HttpOnly cookie; it fetches the token here to send it on POSTs.
    // Cross-site pages can't read this response (no CORS), so they can't forge the header.
    'GET /api/session': (_, __, ___, req) => ({ token: TOKEN, port: actualPort(), signedIn: signedIn(req), sandbox: sandboxStatus() }),
    'GET /api/state': () => {
      const ms = store.get('missions'), ppl = store.get('personnel'), pr = store.get('proposals');
      const runs = store.get('runs').filter(r => r.status === 'running');
      const cfg = store.get('config');
      return {
        now: Date.now(),
        org: { halted: engine.halted, spentToday: +engine.spentToday().toFixed(4), budget: engine.cfg().dailyBudgetUsd, autonomy: cfg.autonomy || 'assisted', autonomous: cfg.autonomous !== false, maxAgents: engine.cfg().maxAgents },
        supreme: summary(P('SUPREME')), chief: summary(P('CHIEF')),
        personnel: { total: ppl.length, active: ppl.filter(p => p.status !== 'inactive').length, deployed: ppl.filter(p => p.status === 'deployed').length, officers: ppl.filter(p => rankLevel(p.rank) <= rankLevel('CAPTAIN')).length },
        departments: store.get('departments').map(d => ({ ...d, history: undefined, active: ms.filter(m => m.dept === d.id && m.status === 'active').length, done: ms.filter(m => m.dept === d.id && m.status === 'complete').length, people: ppl.filter(p => p.dept === d.id && p.status !== 'inactive').length })),
        missions: { active: ms.filter(m => m.status === 'active').map(missionLite), pending: ms.filter(m => m.status === 'active' && m.waiting).map(missionLite), recentDone: ms.filter(m => ['complete', 'failed', 'rejected', 'cancelled'].includes(m.status)).sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0)).slice(0, 8).map(missionLite), counts: { total: ms.length, active: ms.filter(m => m.status === 'active').length, complete: ms.filter(m => m.status === 'complete').length, verified: ms.filter(m => m.verified).length, failed: ms.filter(m => m.status === 'failed').length } },
        critical: pr.filter(p => p.status === 'proposed' && (p.category === 'security' || p.category === 'bug' || p.score >= 3)).sort((a, b) => b.score - a.score).slice(0, 6),
        proposalsOpen: pr.filter(p => p.status === 'proposed').length,
        reports: store.get('reports').slice(-6).reverse(), approvals: store.get('approvals').filter(a => a.status === 'pending'),
        running: runs.map(r => ({ ...r, callsign: (P(r.agent) || {}).callsign })),
        council: { requests: liaison.requests().slice(-5).reverse(), claims: store.reloadShared('claims') }, projects: cmd.projects(),
        orders: meta.orders.filter(o => o.status === 'interpreting').length,
      };
    },

    // ---------- personnel ----------
    'GET /api/personnel': () => store.get('personnel').map(summary),
    'GET /api/personnel/:id': ({ id }) => {
      const p = P(id); if (!p) notFound('No such member');
      const mem = store.get('memory').filter(m => m.owner === id);
      return { ...p, rankTitle: RANK_TITLE[p.rank], permissions: PROFILES[p.profile] || { desc: 'Unknown profile', tools: [] }, subordinates: subordinates(store, id).map(summary), superiorInfo: summary(P(p.superior)), commands: commands(id).map(d => ({ id: d.id, name: d.name })),
        memoryCount: mem.length, memory: mem.slice(-40).reverse(),
        missions: store.get('missions').filter(m => m.supervisor === id || m.captain === id || (m.agents || []).includes(id)).slice(-20).reverse().map(m => ({ id: m.id, objective: m.objective, status: m.status, stage: m.stage, waiting: m.waiting || null, verified: m.verified, progress: m.progress || 0 })),
        reports: store.get('reports').filter(r => (r.by || []).includes(id)).slice(-10).reverse().map(r => ({ id: r.id, title: r.title, kind: r.kind, at: r.at })),
        messages: store.get('messages').filter(m => m.from === id || m.to === id).slice(-25).reverse(), runs: store.get('runs').filter(r => r.agent === id).slice(-15).reverse() };
    },
    'GET /api/personnel/:id/memory': ({ id }, _, q) => {
      if (!P(id)) notFound('No such member');
      let pool = store.get('memory').filter(m => m.owner === id);
      const kind = q.get('kind'); if (kind) pool = pool.filter(m => m.kind === kind);
      const all = search(pool, String(q.get('q') || '').slice(0, 200), m => `${m.text} ${(m.tags || []).join(' ')} ${m.kind} ${m.project || ''} ${m.mission || ''}`);
      return { total: pool.length, matches: all.length, items: all.slice(0, clampInt(q.get('limit'), 1, 200, 60)) };
    },
    'POST /api/personnel': (_, b) => {
      const callsign = str(b.callsign, 'Callsign', { required: true, max: 20, min: 2 }).toUpperCase();
      if (!/^[A-Z0-9][A-Z0-9-]*$/.test(callsign)) bad('Callsign may use letters, digits and hyphens only');
      const id = b.id != null ? str(b.id, 'Id', { max: 24 }).toUpperCase() : 'AG-' + callsign.replace(/[^A-Z0-9]/g, '').slice(0, 10);
      if (!/^[A-Z0-9][A-Z0-9-]{1,23}$/.test(id)) bad('Id may use letters, digits and hyphens only');
      const specialization = str(b.specialization, 'Specialization', { required: true, max: 80 });
      const instructions = str(b.instructions, 'Instructions', { required: true, max: 2000, min: 10 });
      if (P(id) || store.get('personnel').some(p => p.callsign.toLowerCase() === callsign.toLowerCase())) conflict('That callsign is taken');
      if (!store.find('departments', b.dept)) bad('Unknown department');
      if (!PROFILES[b.profile]) bad('Unknown permission profile');
      const rank = b.rank == null ? 'SPECIALIST' : ['SPECIALIST', 'PRIVATE', 'LIEUTENANT'].includes(b.rank) ? b.rank : bad('New recruits join as Lieutenant, Specialist or Junior Agent');
      const sup = P(b.superior); if (!sup) bad('Unknown superior'); if (sup.status === 'inactive') bad(`${sup.callsign} is inactive`); if (!outranks(sup.rank, rank)) bad(`${sup.callsign} must outrank the recruit`);
      const model = b.model == null ? 'sonnet' : MODELS.includes(b.model) ? b.model : bad('Unknown model');
      const rawSkills = Array.isArray(b.skills) ? b.skills : typeof b.skills === 'string' ? b.skills.split(',') : b.skills == null ? [] : bad('Skills must be a list');
      const skills = rawSkills.map(s => typeof s === 'string' ? s.trim().slice(0, 40) : '').filter(Boolean).slice(0, 10);
      const p = { id, callsign, rank, dept: b.dept, superior: sup.id, specialization, profile: b.profile, model, skills, instructions, status: 'active', assignment: null, recruitedAt: Date.now(), perf: { missions: 0, verified: 0, failed: 0, rejectedWork: 0, bugsFound: 0, bugsFixed: 0, proposals: 0, proposalsAccepted: 0, costUsd: 0, runs: 0, ms: 0 } };
      store.insert('personnel', p); store.audit('USER', 'personnel.recruit', { id, profile: p.profile, dept: p.dept }); return summary(p);
    },
    'POST /api/personnel/:id/:act': ({ id, act }, b) => {
      const p = P(id); if (!p) notFound('No such member'); const protectedTop = ['SUPREME', 'CHIEF'].includes(p.rank);
      const reason = str(b.reason, 'Reason', { max: 300 });
      if (act === 'promote') {
        const i = rankLevel(p.rank); if (i <= rankLevel('CAPTAIN')) bad('Promotions above Captain change the command structure; recruit a new officer instead');
        const next = RANKS[i - 1]; const sup = P(p.superior); if (sup && !outranks(sup.rank, next)) bad(`${p.callsign} would equal its superior ${sup.callsign}; reassign it to a higher-ranking superior first`);
        p.rank = next;
      } else if (act === 'demote') {
        if (protectedTop) bad('The top command cannot be demoted'); const i = rankLevel(p.rank); if (i >= RANKS.length - 1) bad('Already the lowest rank');
        const next = RANKS[i + 1]; const clash = subordinates(store, id).find(s => s.status !== 'inactive' && !outranks(next, s.rank)); if (clash) bad(`${clash.callsign} would no longer be outranked; reassign it first`);
        p.rank = next;
      } else if (act === 'deactivate') {
        if (protectedTop || p.rank === 'COLONEL') bad('Command officers can’t be deactivated; reassign their duties first');
        if (p.status === 'inactive') bad('Already inactive'); if (p.assignment) bad(`Busy on ${p.assignment}`);
        const cmdOf = commands(id); if (cmdOf.length) bad(`${p.callsign} commands ${cmdOf.map(d => d.name).join(', ')}`);
        const subs = subordinates(store, id).filter(s => s.status !== 'inactive'); if (subs.length) bad(`Reassign ${subs.map(s => s.callsign).join(', ')} first`);
        p.status = 'inactive';
      } else if (act === 'activate') { if (p.status !== 'inactive') bad('Already active'); p.status = 'active'; }
      else if (act === 'reassign') {
        const patch = {};
        if (b.dept != null && b.dept !== '' && b.dept !== p.dept) { if (!store.find('departments', b.dept)) bad('Unknown department'); patch.dept = b.dept; }
        if (b.superior != null && b.superior !== '' && b.superior !== p.superior) {
          if (p.rank === 'SUPREME') bad('The Supreme Commander reports only to you');
          const s = P(b.superior); if (!s) bad('Unknown superior'); if (s.id === id) bad('Can’t report to itself'); if (s.status === 'inactive') bad(`${s.callsign} is inactive`);
          if (!outranks(s.rank, p.rank)) bad(`${s.callsign} must outrank ${p.callsign}`); if (wouldCycle(id, s.id)) bad(`${s.callsign} already reports to ${p.callsign}`);
          patch.superior = s.id;
        }
        if (b.model != null && b.model !== '' && b.model !== p.model) { if (!MODELS.includes(b.model)) bad('Unknown model'); patch.model = b.model; }
        if (!Object.keys(patch).length) bad('Nothing to change');
        Object.assign(p, patch);
      } else notFound();
      store.touch('personnel'); store.audit('USER', 'personnel.' + act, { id, rank: p.rank, status: p.status, dept: p.dept, superior: p.superior, model: p.model });
      remember(store, id, 'assignment', `${act} by the user${reason ? ': ' + reason : ''}. Now ${RANK_TITLE[p.rank]}, ${p.dept}, reporting to ${p.superior || 'the user'}.`);
      return summary(p);
    },
    'GET /api/departments': () => store.get('departments'),

    // ---------- missions ----------
    'GET /api/missions': (_, __, q) => { let ms = store.get('missions'); const st = q.get('status'); if (st) ms = ms.filter(m => st.split(',').includes(m.status)); const pj = q.get('project'); if (pj) ms = ms.filter(m => m.project === pj); return ms.slice().reverse().map(missionLite); },
    'GET /api/missions/:id': ({ id }) => {
      const m = store.find('missions', id); if (!m) notFound('No such mission');
      return { ...m, messages: store.get('messages').filter(x => x.mission === id).sort((a, b) => a.at - b.at), runs: store.get('runs').filter(r => r.mission === id),
        approvals: store.get('approvals').filter(a => a.mission === id).slice().reverse(), council: liaison.requests().filter(r => r.mission === id).map(r => ({ id: r.id, status: r.status, topic: r.topic, from: r.from })),
        proposalInfo: m.proposal ? store.find('proposals', m.proposal) || null : null };
    },
    'GET /api/missions/:id/thread': ({ id }) => { if (!store.find('missions', id)) notFound('No such mission'); return store.get('messages').filter(x => x.mission === id).sort((a, b) => a.at - b.at); },
    'POST /api/missions/:id/:act': ({ id, act }, b) => {
      const m = store.find('missions', id); if (!m) notFound('No such mission');
      if (act === 'cancel') { if (m.status !== 'active') conflict('Only active missions can be cancelled'); cmd.cancel(m, 'USER', 'Cancelled by the user' + (b.reason ? `: ${str(b.reason, 'Reason', { max: 300 })}` : '')); }
      else if (act === 'retry') { if (!['failed', 'cancelled'].includes(m.status)) conflict('Only failed or cancelled missions can be retried'); cmd.retry(m, 'USER'); }
      else if (act === 'rollback') { if (!m.merge || m.merge.reverted) conflict('Nothing to roll back'); return cmd.requestApproval('rollback', m, `Revert the merge of ${m.id} (${String(m.merge.after).slice(0, 8)}) in ${m.project}`); }
      else notFound();
      store.touch('missions'); return { ok: true, mission: missionLite(m) };
    },

    // ---------- orders (Command Terminal) ----------
    'POST /api/order': (_, b) => {
      if (engine.halted) conflict('Operations are halted. Resume operations before giving orders.');
      const text = str(b.text, 'Order', { required: true, max: 4000 });
      const oid = store.nextId('ORD'); const o = { id: oid, text, at: Date.now(), status: 'interpreting', messageId: null, result: null, error: null };
      meta.orders.push(o); if (meta.orders.length > 60) meta.orders.splice(0, meta.orders.length - 60); store.touch('meta');
      const before = store.get('messages').length;
      const done = patch => { Object.assign(o, patch, { doneAt: Date.now() }); store.touch('meta'); store.emit({ type: 'order', order: orderView(o) }); };
      cmd.order(text).then(r => done({ status: 'done', result: { reply: r.reply, intent: r.intent, missions: r.missions || [], recon: r.recon || null, request: r.request ? r.request.id : null, report: !!r.report } }))
        .catch(e => { cmd.send('SUPREME', 'USER', 'briefing', 'Order could not be processed', e.message); done({ status: 'failed', error: e.message }); });
      // cmd.order files the order message synchronously before its first await; link it to the order
      const msg = store.get('messages').slice(before).find(x => x.from === 'USER' && x.kind === 'order'); if (msg) o.messageId = msg.id;
      store.emit({ type: 'order', order: orderView(o) });
      return { accepted: oid, order: orderView(o) };
    },
    'GET /api/orders': (_, __, q) => meta.orders.slice(-clampInt(q.get('limit'), 1, 60, 30)).reverse().map(orderView),
    'GET /api/orders/:id': ({ id }) => { const o = meta.orders.find(x => x.id === id); if (!o) notFound('No such order'); return orderView(o); },
    'GET /api/messages': (_, __, q) => { let m = store.get('messages'); if (q.get('to')) m = m.filter(x => x.to === q.get('to') || x.from === q.get('to')); if (q.get('mission')) m = m.filter(x => x.mission === q.get('mission')); return m.slice(-clampInt(q.get('limit'), 1, 500, 120)).reverse(); },

    // ---------- intelligence ----------
    'GET /api/intel': () => ({ proposals: store.get('proposals').slice().sort((a, b) => (a.status === 'proposed' ? 0 : 1) - (b.status === 'proposed' ? 0 : 1) || b.score - a.score), reports: store.get('reports').slice().reverse(), shared: store.reloadShared('intel').slice().reverse(), knowledge: store.get('memory').filter(m => m.scope === 'org' || m.scope === 'shared').slice(-60).reverse() }),
    'GET /api/knowledge': (_, __, q) => { const pool = store.get('memory').filter(m => m.scope === 'org' || m.scope === 'shared'); const all = search(pool, String(q.get('q') || '').slice(0, 200), m => `${m.text} ${(m.tags || []).join(' ')} ${m.kind}`); return { total: pool.length, matches: all.length, items: all.slice(0, clampInt(q.get('limit'), 1, 200, 60)) }; },
    'GET /api/reports/:id': ({ id }) => store.find('reports', id) || notFound('No such report'),
    'POST /api/proposals/:id/:act': ({ id, act }) => {
      const p = store.find('proposals', id); if (!p) notFound('No such proposal');
      if (act === 'accept') { if (p.status !== 'proposed') conflict(`Already ${p.status}`); const m = cmd.acceptProposal(p, 'USER'); if (!m) conflict('Not available (already handled, or a duplicate of an existing mission)'); return m; }
      if (act === 'reject') { if (p.status !== 'proposed') conflict(`Already ${p.status}`); p.status = 'rejected'; p.decidedBy = 'USER'; store.touch('proposals'); store.audit('USER', 'proposal.rejected', { id }); return p; }
      notFound();
    },
    'POST /api/ops/:op': ({ op }, b) => {
      const ops = { recon: 1, research: 1, briefing: 1, review: 1, tests: 1 }; if (!ops[op]) notFound('Unknown operation');
      if (engine.halted) conflict('Operations are halted. Resume operations first.');
      const run = (f, ...a) => { Promise.resolve().then(() => f.apply(cmd, a)).catch(e => cmd.send('SUPREME', 'USER', 'briefing', `${op} failed`, e.message)); store.audit('USER', 'ops.' + op, { project: a[0] || null }); return { started: op }; };
      if (op === 'recon') return run(cmd.recon, projectOf(b.project).id, 'user');
      if (op === 'research') return run(cmd.research, projectOf(b.project).id, str(b.question, 'Research question', { max: 500 }) || undefined);
      if (op === 'briefing') return run(cmd.briefing);
      if (op === 'review') return run(cmd.strategicReview);
      return run(cmd.testWatch);
    },
    'GET /api/report': () => cmd.performanceReport(),

    // ---------- projects (shared registry) ----------
    'GET /api/projects': () => cmd.projects(),
    'POST /api/projects': (_, b, __, req) => {
      const raw = str(b.path, 'Folder', { required: true, max: 1024 });
      const p = path.resolve(raw.replace(/^~(?=\/|$)/, process.env.HOME || ''));
      if (!fs.existsSync(p) || !fs.statSync(p).isDirectory()) bad('That folder doesn’t exist'); if (!isRepo(p)) bad('Sentinel works on git repositories (it needs worktrees). Run git init there first.');
      const list = store.reloadShared('projects');
      const id = (str(b.id, 'Id', { max: 30 }) || path.basename(p)).toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'project';
      if (list.some(x => x.id === id || x.path === p)) conflict('Already registered');
      const baseBranch = str(b.baseBranch, 'Base branch', { max: 100 }); if (baseBranch && !/^[\w./-]+$/.test(baseBranch)) bad('Base branch name is not valid');
      const pj = { id, name: str(b.name, 'Name', { max: 60 }) || path.basename(p), path: p, objective: str(b.objective, 'Objective', { max: 500 }), testCommand: str(b.testCommand, 'Test command', { max: 300 }), baseBranch, watch: b.watch == null ? true : bool(b.watch, 'Watch'), autonomy: b.autonomy == null ? true : bool(b.autonomy, 'Autonomy'), testLoopback: b.testLoopback == null ? false : bool(b.testLoopback, 'Test loopback'), organizations: ['sentinel'], registeredBy: 'user', registeredAt: Date.now(), status: 'active', architecture: '', weaknesses: [], completed: [] };
      if (pj.testLoopback) needSession(req, 'Letting tests use localhost');
      list.push(pj); store.touch('projects'); store.audit('USER', 'project.register', { id, path: p }); return pj;
    },
    'POST /api/projects/:id': ({ id }, b, _, req) => {
      const list = store.reloadShared('projects'); const pj = list.find(x => x.id === id); if (!pj) notFound('No such project');
      const patch = {};
      if ('name' in b) patch.name = str(b.name, 'Name', { required: true, max: 60 });
      if ('objective' in b) patch.objective = str(b.objective, 'Objective', { max: 500 });
      if ('testCommand' in b) patch.testCommand = str(b.testCommand, 'Test command', { max: 300 });
      if ('baseBranch' in b) { patch.baseBranch = str(b.baseBranch, 'Base branch', { max: 100 }); if (patch.baseBranch && !/^[\w./-]+$/.test(patch.baseBranch)) bad('Base branch name is not valid'); }
      if ('watch' in b) patch.watch = bool(b.watch, 'Watch');
      if ('autonomy' in b) { patch.autonomy = bool(b.autonomy, 'Autonomy'); if (patch.autonomy && pj.autonomy === false) needSession(req, 'Turning autonomy on'); }
      if ('testLoopback' in b) { patch.testLoopback = bool(b.testLoopback, 'Test loopback'); if (patch.testLoopback && !pj.testLoopback) needSession(req, 'Letting tests use localhost'); }
      if ('status' in b) { if (!PROJECT_STATUS.includes(b.status)) bad('Status must be active or archived'); patch.status = b.status; }
      if (!Object.keys(patch).length) bad('Nothing to change');
      Object.assign(pj, patch); store.touch('projects'); store.audit('USER', 'project.update', { id, fields: Object.keys(patch) }); return pj;
    },

    // ---------- approvals: the user is the final authority ----------
    'GET /api/approvals': () => store.get('approvals').slice().reverse(),
    'POST /api/approvals/:id': ({ id }, b, _, req) => {
      const a = store.find('approvals', id); if (!a) notFound('No such approval'); if (a.status !== 'pending') conflict(`Already ${a.status}`);
      const yes = bool(b.approve, 'approve'); if (yes) needSession(req, 'Approving'); // denying is always safe
      return cmd.decide(id, yes, 'USER', str(b.note, 'Note', { max: 500 }));
    },

    // ---------- Agent Council liaison ----------
    'GET /api/liaison': () => {
      const reqs = liaison.requests(); const inboxDir = path.join(store.shared, 'inbox');
      const L = P('LIAISON');
      return { officer: summary(L), requests: reqs.slice().reverse(), claims: store.reloadShared('claims'), inbox: fs.existsSync(inboxDir) ? fs.readdirSync(inboxDir).filter(f => f.endsWith('.json')).length : 0, shared: store.shared,
        counts: { outbound: reqs.filter(r => r.from === 'sentinel').length, inbound: reqs.filter(r => r.from === 'council').length, open: reqs.filter(r => ['sent', 'running'].includes(r.status)).length, joint: reqs.filter(r => r.joint).length },
        sharedIntel: store.reloadShared('intel').slice(-20).reverse(), messages: store.get('messages').filter(m => m.from === 'LIAISON' || m.to === 'LIAISON').slice(-20).reverse() };
    },
    'POST /api/liaison/request': async (_, b) => {
      if (engine.halted) conflict('Operations are halted. Resume operations first.');
      const topic = str(b.topic, 'Topic', { required: true, min: 5, max: 1000 }); const pj = projectOf(b.project);
      const mode = b.mode == null || b.mode === '' ? 'quick' : COUNCIL_MODES.includes(b.mode) ? b.mode : bad('Unknown council mode');
      return liaison.requestCouncil({ topic, project: pj.id, mode, reason: 'Requested by the user' });
    },

    // ---------- audit, emergency stop, settings ----------
    'GET /api/audit': (_, __, q) => ({ entries: store.readAudit(clampInt(q.get('limit'), 1, 2000, 400)), integrity: store.verifyAudit() }),
    'POST /api/halt': () => { if (!engine.halted) engine.halt('USER'); return { halted: true }; },
    'POST /api/resume': () => { if (engine.halted) { engine.resume('USER'); cmd.kick(); } return { halted: false }; },
    'GET /api/config': () => ({ ...store.get('config'), schedule: scheduler.cfg() }),
    'POST /api/config': (_, b, __, req) => {
      const allowed = { sandbox: v => SANDBOX_MODES.includes(v) ? v : bad(`Sandbox must be ${SANDBOX_MODES.join(' or ')}`), autonomy: v => ['manual', 'assisted', 'full'].includes(v) ? v : bad('Autonomy must be manual, assisted or full'), autonomous: v => bool(v, 'Scheduled operations'), jointReview: v => bool(v, 'Joint review'),
        dailyBudgetUsd: v => num(v, 'Daily budget', 0, 500), maxAgents: v => int(v, 'Agents at once', 1, 8), maxMissions: v => int(v, 'Missions at once', 1, 6), maxAutoMissionsPerDay: v => int(v, 'Automatic missions per day', 0, 20),
        reconHour: v => int(v, 'Reconnaissance hour', 0, 23), briefingHour: v => int(v, 'Briefing hour', 0, 23), agentTimeoutMin: v => int(v, 'Engineer time limit', 2, 120) };
      const unknown = Object.keys(b).filter(k => !allowed[k]); if (unknown.length) bad(`Unknown setting: ${unknown.join(', ')}`);
      const patch = {}; for (const [k, v] of Object.entries(b)) patch[k] = allowed[k](v); // validate everything before changing anything
      if (!Object.keys(patch).length) bad('Nothing to change');
      const c = store.get('config'); const session = signedIn(req);
      if (!session) { const loose = loosening(patch, c); if (loose.length) needSession(req, `Changing ${loose.join(', ')} this way`); }
      Object.assign(c, patch); store.touch('config'); store.audit('USER', 'config.update', session ? patch : { ...patch, via: 'token, tightening only' }); return { ...c, schedule: scheduler.cfg() };
    },
  };

  const compiled = Object.keys(routes).map(key => { const [method, pat] = key.split(' '); return { method, parts: pat.split('/'), fn: routes[key] }; });
  const match = (method, url) => {
    const b = url.split('/'); const allow = new Set(); let badEncoding = false;
    for (const r of compiled) {
      if (r.parts.length !== b.length) continue; const params = {};
      const ok = r.parts.every((s, i) => { if (!s.startsWith(':')) return s === b[i]; let v; try { v = decodeURIComponent(b[i]); } catch { badEncoding = true; return false; } if (!v || v.length > 64) return false; params[s.slice(1)] = v; return true; });
      if (!ok) continue; if (r.method === method) return { fn: r.fn, params }; allow.add(r.method);
    }
    return badEncoding ? { badEncoding } : allow.size ? { allow: [...allow] } : null;
  };

  function events(req, res) {
    if (clients.size >= MAX_STREAMS) return json(res, 503, { error: 'Too many open HQ windows' });
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no', ...SECURITY_HEADERS });
    res.write(`retry: 3000\ndata: ${JSON.stringify({ type: 'hello', halted: engine.halted, at: Date.now() })}\n\n`); clients.add(res);
    const ka = setInterval(() => { try { res.write(': keepalive\n\n'); } catch { } }, 25e3);
    const bye = () => { clients.delete(res); clearInterval(ka); }; req.on('close', bye); res.on('error', bye);
  }

  async function handleApi(req, res, u) {
    if (!authed(req)) return json(res, 401, { error: 'Open the HQ link printed by `sentinel start` (it contains your access token).' });
    if (req.method === 'POST') {
      // Browsers always send Origin on cross-site POSTs; with cookie auth it must be our own origin.
      // Every POST must carry the token header (the HQ app reads it from /api/session; a cross-site page
      // can't). A browser Origin, when present, must be exactly our own loopback origin.
      if (!headerAuthed(req)) return json(res, 403, { error: 'Missing x-sentinel-token header' });
      const origin = req.headers.origin, p = actualPort();
      if (origin != null && origin !== `http://127.0.0.1:${p}` && origin !== `http://localhost:${p}`) return json(res, 403, { error: 'Cross-origin request refused' });
      if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return json(res, 415, { error: 'Send JSON (content-type: application/json)' });
    }
    if (u.pathname === '/api/events') { if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' }, { allow: 'GET' }); return events(req, res); }
    const m = match(req.method, u.pathname);
    if (m && m.badEncoding) return json(res, 400, { error: 'Malformed URL encoding' });
    if (!m) return json(res, 404, { error: 'Not found' });
    if (!m.fn) return json(res, 405, { error: 'Method not allowed' }, { allow: m.allow.join(', ') });
    try { const b = req.method === 'POST' ? await body(req) : {}; const out = await m.fn(m.params, b, u.searchParams, req); return json(res, 200, out ?? {}); }
    catch (e) { const status = e.status || (/^(Unknown project|No pending approval)/.test(e.message) ? 400 : 500); if (status === 500) store.audit('system', 'hq.error', { path: u.pathname, error: String(e.message).slice(0, 200) }); return json(res, status, { error: e.message || 'Internal error' }); }
  }

  function handleStatic(req, res, u) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { allow: 'GET, HEAD', ...SECURITY_HEADERS }); return res.end(); }
    if (!authed(req)) { res.writeHead(401, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", ...SECURITY_HEADERS }); return res.end('<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width"><title>Sentinel HQ</title><body style="font:15px system-ui;background:#0c0f14;color:#e3e7ee;padding:40px;max-width:560px"><h1 style="font-size:18px">Sentinel HQ</h1><p>Open the link that <code>sentinel start</code> printed in your terminal. It includes your access token.</p>'); }
    let rel; try { rel = decodeURIComponent(u.pathname); } catch { res.writeHead(400, SECURITY_HEADERS); return res.end('Bad request'); }
    if (rel === '/' || rel === '/index.html') rel = '/index.html';
    const f = path.resolve(UI, '.' + path.posix.normalize(rel));
    let st = null; try { st = f.startsWith(UI + path.sep) && !rel.includes('\0') && MIME[path.extname(f)] ? fs.statSync(f) : null; } catch { }
    if (!st || !st.isFile()) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS }); return res.end('Not found'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(f)], 'content-length': st.size, 'cache-control': 'no-store', 'content-security-policy': CSP, ...SECURITY_HEADERS });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(f).on('error', () => res.destroy()).pipe(res);
  }

  const srv = http.createServer(async (req, res) => {
    try {
      if (!hostOk(req)) return json(res, 403, { error: 'Sentinel HQ only answers on 127.0.0.1 or localhost' });
      let u; try { u = new URL(req.url, 'http://127.0.0.1'); } catch { return json(res, 400, { error: 'Bad request' }); }
      if (req.method === 'GET' && u.searchParams.has('token')) {
        const deny = msg => { res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS }); return res.end(msg); };
        if (!safeEq(u.searchParams.get('token'), TOKEN)) return deny('That access link is not valid. Use the one `sentinel start` printed.');
        const set = [`st=${TOKEN}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`];
        if (u.searchParams.has('key')) {
          if (!safeEq(u.searchParams.get('key'), LOGIN_KEY)) return deny('That sign-in link is from an earlier start of HQ. Use the link `sentinel start` printed this time.');
          set.push(`ss=${newSession()}; HttpOnly; SameSite=Strict; Path=/`); // a browser-session cookie: gone when HQ restarts
          store.audit('USER', 'hq.signin', { sessions: sessions.size });
        }
        res.writeHead(302, { 'set-cookie': set, location: '/', 'cache-control': 'no-store', ...SECURITY_HEADERS }); return res.end();
      }
      if (u.pathname.startsWith('/api/')) return await handleApi(req, res, u);
      return handleStatic(req, res, u);
    } catch (e) { try { json(res, 500, { error: 'Internal error' }); } catch { } }
  });
  srv.headersTimeout = 20e3; srv.requestTimeout = 60e3;
  srv.listen(port, '127.0.0.1');
  // the sign-in link is only ever printed (by `sentinel start`), never stored
  return { server: srv, url: `http://127.0.0.1:${port}/?token=${TOKEN}&key=${LOGIN_KEY}`, token: TOKEN };
}
