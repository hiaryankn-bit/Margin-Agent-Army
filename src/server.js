// Headquarters server: a local-only HTTP API with live updates (server-sent events) and the HQ app.
// Bound to 127.0.0.1 and protected by a random token, so nothing else on the network can command it.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { RANKS, RANK_TITLE, PROFILES, rankLevel, subordinates } from './org.js';
import { remember } from './memory.js';
import { isRepo } from './workspace.js';

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

export function token(store) { const f = path.join(store.home, 'token'); try { return fs.readFileSync(f, 'utf8').trim(); } catch { const t = crypto.randomBytes(18).toString('base64url'); fs.writeFileSync(f, t, { mode: 0o600 }); return t; } }

export function serve({ store, engine, cmd, liaison, scheduler, port = 7171 }) {
  const TOKEN = token(store); const clients = new Set();
  store.on(ev => { const data = `data: ${JSON.stringify(ev.type === 'audit' ? { type: 'audit', action: ev.entry.action } : ev)}\n\n`; for (const c of clients) c.write(data); });
  const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(obj)); };
  const body = req => new Promise((ok, no) => { let s = ''; req.on('data', b => { s += b; if (s.length > 1e6) req.destroy(); }); req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch (e) { no(new Error('Invalid JSON')); } }); });
  const authed = req => { const c = Object.fromEntries((req.headers.cookie || '').split(';').map(x => x.trim().split('=')).filter(x => x[0])); return c.st === TOKEN || req.headers['x-sentinel-token'] === TOKEN; };
  const P = id => store.find('personnel', id);
  const summary = p => p && ({ id: p.id, callsign: p.callsign, rank: p.rank, rankTitle: RANK_TITLE[p.rank], dept: p.dept, superior: p.superior, specialization: p.specialization, status: p.status, assignment: p.assignment, model: p.model, profile: p.profile, perf: p.perf });

  const routes = {
    'GET /api/state': () => {
      const ms = store.get('missions'), ppl = store.get('personnel'), pr = store.get('proposals');
      const runs = store.get('runs').filter(r => r.status === 'running');
      return { org: { halted: engine.halted, spentToday: +engine.spentToday().toFixed(4), budget: engine.cfg().dailyBudgetUsd, autonomy: store.get('config').autonomy || 'assisted', autonomous: store.get('config').autonomous !== false, maxAgents: engine.cfg().maxAgents },
        supreme: summary(P('SUPREME')), chief: summary(P('CHIEF')), personnel: { total: ppl.length, active: ppl.filter(p => p.status !== 'inactive').length, deployed: ppl.filter(p => p.status === 'deployed').length },
        departments: store.get('departments').map(d => ({ ...d, history: undefined, active: ms.filter(m => m.dept === d.id && m.status === 'active').length, done: ms.filter(m => m.dept === d.id && m.status === 'complete').length, people: ppl.filter(p => p.dept === d.id && p.status !== 'inactive').length })),
        missions: { active: ms.filter(m => m.status === 'active'), pending: ms.filter(m => m.status === 'active' && m.waiting), recentDone: ms.filter(m => ['complete', 'failed', 'rejected', 'cancelled'].includes(m.status)).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 8), counts: { active: ms.filter(m => m.status === 'active').length, complete: ms.filter(m => m.status === 'complete').length, verified: ms.filter(m => m.verified).length, failed: ms.filter(m => m.status === 'failed').length } },
        critical: pr.filter(p => p.status === 'proposed' && (p.category === 'security' || p.category === 'bug' || p.score >= 3)).sort((a, b) => b.score - a.score).slice(0, 6),
        reports: store.get('reports').slice(-6).reverse(), approvals: store.get('approvals').filter(a => a.status === 'pending'), running: runs.map(r => ({ ...r, callsign: (P(r.agent) || {}).callsign })),
        council: { requests: liaison.requests().slice(-5).reverse(), claims: store.reloadShared('claims') }, projects: cmd.projects() };
    },
    'GET /api/personnel': () => store.get('personnel').map(summary),
    'GET /api/personnel/:id': ({ id }) => { const p = P(id); if (!p) throw404(); return { ...p, rankTitle: RANK_TITLE[p.rank], permissions: PROFILES[p.profile], subordinates: subordinates(store, id).map(summary), superiorInfo: summary(P(p.superior)), memory: store.get('memory').filter(m => m.owner === id).slice(-40).reverse(), missions: store.get('missions').filter(m => m.supervisor === id || m.captain === id || m.agents.includes(id)).slice(-20).reverse().map(m => ({ id: m.id, objective: m.objective, status: m.status, stage: m.stage, verified: m.verified })), messages: store.get('messages').filter(m => m.from === id || m.to === id).slice(-25).reverse(), runs: store.get('runs').filter(r => r.agent === id).slice(-15).reverse() }; },
    'POST /api/personnel': (_, b) => {
      const id = String(b.id || 'AG-' + String(b.callsign || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10)); if (!b.callsign || !b.specialization || !b.instructions) throw400('Callsign, specialization and instructions are required');
      if (P(id) || store.get('personnel').some(p => p.callsign.toLowerCase() === String(b.callsign).toLowerCase())) throw400('That callsign is taken');
      if (!store.find('departments', b.dept)) throw400('Unknown department'); if (!P(b.superior)) throw400('Unknown superior'); if (!PROFILES[b.profile]) throw400('Unknown permission profile');
      const rank = ['SPECIALIST', 'PRIVATE', 'LIEUTENANT'].includes(b.rank) ? b.rank : 'SPECIALIST';
      const p = { id, callsign: String(b.callsign).toUpperCase().slice(0, 20), rank, dept: b.dept, superior: b.superior, specialization: String(b.specialization).slice(0, 80), profile: b.profile, model: ['opus', 'sonnet', 'haiku'].includes(b.model) ? b.model : 'sonnet', skills: (b.skills || []).slice(0, 10), instructions: String(b.instructions).slice(0, 2000), status: 'active', assignment: null, recruitedAt: Date.now(), perf: { missions: 0, verified: 0, failed: 0, rejectedWork: 0, bugsFound: 0, bugsFixed: 0, proposals: 0, proposalsAccepted: 0, costUsd: 0, runs: 0, ms: 0 } };
      store.insert('personnel', p); store.audit('USER', 'personnel.recruit', { id, profile: p.profile }); return summary(p);
    },
    'POST /api/personnel/:id/:act': ({ id, act }, b) => {
      const p = P(id); if (!p) throw404(); const protectedTop = ['SUPREME', 'CHIEF'].includes(p.rank);
      if (act === 'promote') { const i = rankLevel(p.rank); if (i <= rankLevel('CAPTAIN')) throw400('Promotions above Captain change the command structure; recruit a new officer instead'); p.rank = RANKS[i - 1]; }
      else if (act === 'demote') { if (protectedTop) throw400('The top command cannot be demoted'); const i = rankLevel(p.rank); if (i >= RANKS.length - 1) throw400('Already the lowest rank'); p.rank = RANKS[i + 1]; }
      else if (act === 'deactivate') { if (protectedTop || p.rank === 'COLONEL') throw400('Command officers can’t be deactivated; reassign their duties first'); if (p.assignment) throw400(`Busy on ${p.assignment}`); p.status = 'inactive'; }
      else if (act === 'activate') p.status = 'active';
      else if (act === 'reassign') { if (b.dept && !store.find('departments', b.dept)) throw400('Unknown department'); if (b.superior && !P(b.superior)) throw400('Unknown superior'); if (b.superior === id) throw400('Can’t report to itself'); Object.assign(p, b.dept ? { dept: b.dept } : {}, b.superior ? { superior: b.superior } : {}, b.model ? { model: b.model } : {}); }
      else throw404();
      store.touch('personnel'); store.audit('USER', 'personnel.' + act, { id, rank: p.rank, status: p.status }); remember(store, id, 'assignment', `${act} by the user${b.reason ? ': ' + b.reason : ''}. Now ${RANK_TITLE[p.rank]}, ${p.dept}.`); return summary(p);
    },
    'GET /api/departments': () => store.get('departments'),
    'GET /api/missions': () => store.get('missions').slice().reverse().map(m => ({ ...m, history: undefined, results: { review: m.results.review && { verdict: m.results.review.verdict }, tests: m.results.tests && { ran: m.results.tests.ran, ok: m.results.tests.ok } } })),
    'GET /api/missions/:id': ({ id }) => { const m = store.find('missions', id); if (!m) throw404(); return { ...m, messages: store.get('messages').filter(x => x.mission === id), runs: store.get('runs').filter(r => r.mission === id) }; },
    'POST /api/missions/:id/:act': ({ id, act }) => {
      const m = store.find('missions', id); if (!m) throw404();
      if (act === 'cancel') { if (m.status !== 'active') throw400('Not active'); m.status = 'cancelled'; cmd.claim(m, true); cmd.log(m, 'USER', 'Cancelled by the user'); }
      else if (act === 'retry') { if (!['failed', 'cancelled'].includes(m.status)) throw400('Only failed or cancelled missions can be retried'); Object.assign(m, { status: 'active', attempts: 0, faults: 0, waiting: null }); if (m.stage === 'complete') m.stage = 'review'; cmd.log(m, 'USER', 'Retried by the user'); cmd.kick(); }
      else if (act === 'rollback') { if (!m.merge || m.merge.reverted) throw400('Nothing to roll back'); return cmd.requestApproval('rollback', m, `Revert the merge of ${m.id} (${m.merge.after.slice(0, 8)}) in ${m.project}`); }
      else throw404(); store.touch('missions'); return { ok: true };
    },
    'POST /api/order': (_, b) => { const text = String(b.text || '').trim(); if (!text) throw400('Write an order'); const oid = store.nextId('ORD'); cmd.order(text).then(r => store.emit({ type: 'order', id: oid, result: r })).catch(e => { cmd.send('SUPREME', 'USER', 'briefing', 'Order could not be processed', e.message); store.emit({ type: 'order', id: oid, error: e.message }); }); return { accepted: oid }; },
    'GET /api/messages': (_, __, q) => { let m = store.get('messages'); if (q.get('to')) m = m.filter(x => x.to === q.get('to') || x.from === q.get('to')); if (q.get('mission')) m = m.filter(x => x.mission === q.get('mission')); return m.slice(-Number(q.get('limit') || 120)).reverse(); },
    'GET /api/intel': () => ({ proposals: store.get('proposals').slice().sort((a, b) => (a.status === 'proposed' ? 0 : 1) - (b.status === 'proposed' ? 0 : 1) || b.score - a.score), reports: store.get('reports').slice().reverse(), shared: store.reloadShared('intel').slice().reverse(), knowledge: store.get('memory').filter(m => m.scope === 'org' || m.scope === 'shared').slice(-60).reverse() }),
    'POST /api/proposals/:id/:act': ({ id, act }) => { const p = store.find('proposals', id); if (!p) throw404(); if (act === 'accept') { const m = cmd.acceptProposal(p, 'USER'); if (!m) throw400('Not available (already handled, or a duplicate of an existing mission)'); return m; } if (act === 'reject') { p.status = 'rejected'; store.touch('proposals'); store.audit('USER', 'proposal.rejected', { id }); return p; } throw404(); },
    'POST /api/ops/:op': ({ op }, b) => { const run = (f, ...a) => { f.apply(cmd, a).catch(e => cmd.send('SUPREME', 'USER', 'briefing', `${op} failed`, e.message)); return { started: op }; };
      if (op === 'recon') return run(cmd.recon, b.project, 'user'); if (op === 'research') return run(cmd.research, b.project, b.question); if (op === 'briefing') return run(cmd.briefing); if (op === 'review') return run(cmd.strategicReview); if (op === 'tests') return run(cmd.testWatch); throw404(); },
    'GET /api/report': () => cmd.performanceReport(),
    'GET /api/projects': () => cmd.projects(),
    'POST /api/projects': (_, b) => {
      const p = path.resolve(String(b.path || '').replace(/^~(?=\/)/, process.env.HOME || '')); if (!fs.existsSync(p) || !fs.statSync(p).isDirectory()) throw400('That folder doesn’t exist'); if (!isRepo(p)) throw400('Sentinel works on git repositories (it needs worktrees). Run git init there first.');
      const list = store.reloadShared('projects'); const id = String(b.id || path.basename(p)).toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 30);
      if (list.some(x => x.id === id || x.path === p)) throw400('Already registered');
      const pj = { id, name: b.name || path.basename(p), path: p, objective: b.objective || '', testCommand: b.testCommand || '', baseBranch: b.baseBranch || '', watch: b.watch !== false, autonomy: b.autonomy !== false, organizations: ['sentinel'], registeredBy: 'user', registeredAt: Date.now(), status: 'active', architecture: '', weaknesses: [], completed: [] };
      list.push(pj); store.touch('projects'); store.audit('USER', 'project.register', { id, path: p }); return pj;
    },
    'POST /api/projects/:id': ({ id }, b) => { const list = store.reloadShared('projects'); const pj = list.find(x => x.id === id); if (!pj) throw404(); for (const k of ['name', 'objective', 'testCommand', 'baseBranch', 'watch', 'autonomy', 'status']) if (k in b) pj[k] = b[k]; store.touch('projects'); store.audit('USER', 'project.update', { id }); return pj; },
    'GET /api/approvals': () => store.get('approvals').slice().reverse(),
    'POST /api/approvals/:id': ({ id }, b) => cmd.decide(id, !!b.approve, 'USER', b.note || ''),
    'GET /api/liaison': () => ({ requests: liaison.requests().slice().reverse(), claims: store.reloadShared('claims'), inbox: fs.existsSync(path.join(store.shared, 'inbox')) ? fs.readdirSync(path.join(store.shared, 'inbox')).filter(f => f.endsWith('.json')).length : 0, shared: store.shared }),
    'POST /api/liaison/request': async (_, b) => liaison.requestCouncil({ topic: String(b.topic || ''), project: b.project, mode: b.mode || 'quick', reason: 'Requested by the user' }),
    'GET /api/audit': () => ({ entries: store.readAudit(400), integrity: store.verifyAudit() }),
    'POST /api/halt': () => { engine.halt('USER'); return { halted: true }; },
    'POST /api/resume': () => { engine.resume('USER'); cmd.kick(); return { halted: false }; },
    'GET /api/config': () => ({ ...store.get('config'), schedule: scheduler.cfg() }),
    'POST /api/config': (_, b) => { const c = store.get('config'); const allowed = { autonomy: v => ['manual', 'assisted', 'full'].includes(v), autonomous: v => typeof v === 'boolean', dailyBudgetUsd: v => v >= 0 && v <= 500, maxAgents: v => v >= 1 && v <= 8, maxMissions: v => v >= 1 && v <= 6, maxAutoMissionsPerDay: v => v >= 0 && v <= 20, reconHour: v => v >= 0 && v <= 23, briefingHour: v => v >= 0 && v <= 23, jointReview: v => typeof v === 'boolean', agentTimeoutMin: v => v >= 2 && v <= 120 };
      for (const [k, v] of Object.entries(b)) if (allowed[k] && allowed[k](v)) c[k] = v; store.touch('config'); store.audit('USER', 'config.update', b); return c; },
  };
  function throw404() { throw Object.assign(new Error('Not found'), { status: 404 }); }
  function throw400(m) { throw Object.assign(new Error(m), { status: 400 }); }
  const match = (method, url) => { for (const key of Object.keys(routes)) { const [m, pat] = key.split(' '); if (m !== method) continue; const a = pat.split('/'), b = url.split('/'); if (a.length !== b.length) continue; const params = {}; if (a.every((s, i) => s.startsWith(':') ? (params[s.slice(1)] = decodeURIComponent(b[i]), true) : s === b[i])) return [routes[key], params]; } return null; };

  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.searchParams.get('token') === TOKEN) { res.writeHead(302, { 'set-cookie': `st=${TOKEN}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`, location: '/' }); return res.end(); }
    if (u.pathname.startsWith('/api/')) {
      if (!authed(req)) return json(res, 401, { error: 'Open the HQ link printed by `sentinel start` (it contains your access token).' });
      if (req.method === 'POST' && req.headers.origin && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.origin)) return json(res, 403, { error: 'Cross-origin request refused' });
      if (u.pathname === '/api/events') { res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' }); res.write('data: {"type":"hello"}\n\n'); clients.add(res); const ka = setInterval(() => res.write(': keepalive\n\n'), 25e3); req.on('close', () => { clients.delete(res); clearInterval(ka); }); return; }
      const m = match(req.method, u.pathname); if (!m) return json(res, 404, { error: 'Not found' });
      try { const b = req.method === 'POST' ? await body(req) : {}; const out = await m[0](m[1], b, u.searchParams); return json(res, 200, out ?? {}); } catch (e) { return json(res, e.status || 500, { error: e.message }); }
    }
    if (!authed(req)) { res.writeHead(401, { 'content-type': 'text/html; charset=utf-8' }); return res.end('<!doctype html><meta name=viewport content="width=device-width"><body style="font:15px system-ui;background:#0f1218;color:#d7dde5;padding:40px"><h1 style="font-size:18px">Sentinel HQ</h1><p>Open the link that <code>sentinel start</code> printed in your terminal. It includes your access token.</p>'); }
    const f = path.join(UI, u.pathname === '/' ? 'index.html' : path.normalize(u.pathname).replace(/^(\.\.[/\\])+/, ''));
    if (!f.startsWith(UI) || !fs.existsSync(f)) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' }); fs.createReadStream(f).pipe(res);
  });
  srv.listen(port, '127.0.0.1');
  return { server: srv, url: `http://127.0.0.1:${port}/?token=${TOKEN}`, token: TOKEN };
}
