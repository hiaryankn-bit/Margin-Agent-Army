// Sentinel HQ. Every view is rendered from the server's real state; nothing here is simulated.
// All markup is built with the html`` tag, which escapes every interpolated value unless it is
// explicitly marked raw (only for markup this file builds itself). Server data, including text
// written by agents and by the Agent Council, is therefore always inert.

// ---------- safe templating ----------
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
const raw = s => new Raw(String(s));
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };
const esc = s => String(s ?? '').replace(/[&<>"'`]/g, c => ESC[c]);
const fmt = v => v instanceof Raw ? v.s : Array.isArray(v) ? v.map(fmt).join('') : v == null || v === false ? '' : esc(v);
const html = (strings, ...vals) => raw(strings.reduce((out, s, i) => out + s + (i < vals.length ? fmt(vals[i]) : ''), ''));
const join = (list, sep = '') => raw(list.map(fmt).join(fmt(sep)));

// ---------- helpers ----------
const $ = s => document.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const ago = t => { if (!t) return '–'; const s = (Date.now() - (typeof t === 'string' ? Date.parse(t) : t)) / 1000; return s < 45 ? 'just now' : s < 3600 ? `${Math.max(1, Math.round(s / 60))} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86400)} d ago`; };
const stamp = t => t ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '–';
const when = t => t ? html`<time datetime="${new Date(t).toISOString()}" data-t="${typeof t === 'string' ? Date.parse(t) : t}" title="${stamp(t)}">${ago(t)}</time>` : '–';
const elapsed = t => { const s = Math.max(0, Math.round((Date.now() - t) / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`; };
const dur = ms => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`; };
const money = v => '$' + (+v || 0).toFixed(2);
const plural = (n, w, p = w + 's') => `${n} ${n === 1 ? w : p}`;
const short = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const sha = s => String(s || '').slice(0, 8);
const cap = s => String(s || '').charAt(0).toUpperCase() + String(s || '').slice(1);
const debounce = (f, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => f(...a), ms); }; };

let TOKEN = null, SIGNED = null;
// signedIn: this browser opened the link `sentinel start` printed this time (needed to approve or change settings)
async function session() { if (TOKEN) return TOKEN; const r = await fetch('/api/session', { headers: { accept: 'application/json' } }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `Error ${r.status}`); TOKEN = j.token; SIGNED = !!j.signedIn; return TOKEN; }
async function api(method, url, body) {
  const headers = { accept: 'application/json' };
  if (method !== 'GET') { headers['content-type'] = 'application/json'; headers['x-sentinel-token'] = await session(); }
  let r; try { r = await fetch(url, { method, headers, body: method !== 'GET' ? JSON.stringify(body || {}) : undefined }); } catch { throw new Error('HQ is not reachable. Is `sentinel start` still running?'); }
  const j = await r.json().catch(() => ({}));
  if (r.status === 403 && method !== 'GET' && /token/i.test(j.error || '')) TOKEN = null;
  if (!r.ok) throw new Error(j.error || `Error ${r.status}`);
  return j;
}
function toast(t, bad) {
  const d = document.createElement('div'); d.className = 'toast' + (bad ? ' bad' : ''); d.textContent = t; $('#toasts').append(d);
  if (bad) { $('#alerts').textContent = ''; setTimeout(() => { $('#alerts').textContent = t; }, 30); }
  setTimeout(() => d.remove(), bad ? 7000 : 4200);
}

const STAGES = ['reconnaissance', 'investigation', 'evaluation', 'planning', 'delegation', 'execution', 'testing', 'review', 'complete'];
const NAV = [
  ['Command', [['hq', 'Headquarters'], ['command', 'Command terminal'], ['ops', 'Operations center'], ['approvals', 'Approvals']]],
  ['Organization', [['org', 'Organization chart'], ['officers', "Officers' quarters"], ['barracks', 'Agent barracks']]],
  ['Intelligence', [['intel', 'Intelligence archive'], ['liaison', 'Council liaison'], ['projects', 'Projects']]],
  ['System', [['audit', 'Audit log'], ['settings', 'Settings']]],
];
const TITLES = Object.fromEntries(NAV.flatMap(([, v]) => v));
const TABS = [['hq', 'HQ'], ['command', 'Terminal'], ['ops', 'Ops'], ['approvals', 'Approvals']];
const RANK_ORDER = ['SUPREME', 'CHIEF', 'COLONEL', 'MAJOR', 'CAPTAIN', 'LIEUTENANT', 'SPECIALIST', 'PRIVATE'];
const RANK_NAME = { SUPREME: 'Supreme Commander', CHIEF: 'Chief of Staff', COLONEL: 'Colonel', MAJOR: 'Major', CAPTAIN: 'Captain', LIEUTENANT: 'Lieutenant', SPECIALIST: 'Specialist', PRIVATE: 'Junior agent' };
const OFFICER = r => RANK_ORDER.indexOf(r) <= RANK_ORDER.indexOf('CAPTAIN');
const outranks = (a, b) => RANK_ORDER.indexOf(a) < RANK_ORDER.indexOf(b);
const PROFILE_NAME = { command: 'Command (read, decide)', intel: 'Read-only inspection', research: 'Read-only + web research', engineer: 'Engineer: edit and test in a worktree', tester: 'Tester: write and run tests' };

const viewFromHash = () => { const v = decodeURIComponent(location.hash.slice(1)); return TITLES[v] ? v : 'hq'; };
let view = viewFromHash(), S = null, PPL = [], loaded = false, live = 'connecting';
const UI = { orgMode: 'chain', orgOpen: null, orgQuery: '', opsTab: 'active', barracksQ: '', barracksDept: '', barracksStatus: '', auditQ: '', knowQ: '', drawer: null };
const pName = id => { const p = PPL.find(x => x.id === id); return p ? p.callsign : id === 'USER' ? 'You' : id === 'system' ? 'System' : id || '–'; };
const dName = id => (S?.departments.find(d => d.id === id) || {}).name || id || '–';
const pill = (t, cls = '') => html`<span class="pill ${cls}">${t}</span>`;
const statusPill = m => m.status === 'complete' ? pill(m.verified ? 'verified' : 'done, unverified', m.verified ? 'good' : 'warn') : m.status === 'active' ? pill(m.waiting ? 'waiting: ' + m.waiting : m.stage, m.waiting ? 'warn' : 'info') : pill(m.status, m.status === 'failed' ? 'bad' : '');
const who = id => id && id !== 'USER' && id !== 'system' && PPL.some(p => p.id === id) ? html`<button type="button" class="who" data-act="person" data-id="${id}">${pName(id)}</button>` : html`<span>${pName(id)}</span>`;
const mlink = id => id ? html`<button type="button" class="link mono" data-act="mission" data-id="${id}">${id}</button>` : '–';
const prog = (v, label) => html`<progress class="prog" max="100" value="${Math.max(0, Math.min(100, +v || 0))}" aria-label="${label || 'Progress'}">${+v || 0}%</progress>`;
const empty = (t, extra = '') => html`<p class="empty">${t}${extra}</p>`;
const section = (title, body, { count, actions, id, cls = '' } = {}) => html`<section class="panel ${cls}" ${id ? raw(`aria-labelledby="${esc(id)}"`) : ''}><div class="panel-head"><h2 ${id ? raw(`id="${esc(id)}"`) : ''}>${title}${count != null ? html` <span class="count-muted">${count}</span>` : ''}</h2>${actions || ''}</div>${body}</section>`;
const head = (title, lede, actions = '') => html`<header class="top"><div class="top-text"><p class="eyebrow">${groupOf(view)}</p><h1 id="viewTitle" tabindex="-1">${title}</h1>${lede ? html`<p class="lede">${lede}</p>` : ''}</div>${actions ? html`<div class="top-actions">${actions}</div>` : ''}</header>`;
const groupOf = v => (NAV.find(([, l]) => l.some(([k]) => k === v)) || ['Command'])[0];
const options = (list, sel) => join(list.map(([v, l]) => html`<option value="${v}" ${v === sel ? raw('selected') : ''}>${l}</option>`));

// Minimal, safe Markdown: the text is escaped first, then a few patterns become markup.
function md(t) {
  const h = esc(t || '').replace(/\r/g, '');
  const inline = s => s.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>').replace(/`([^`\n]+)`/g, '<code>$1</code>');
  return raw(h.split(/\n{2,}/).map(block => {
    const lines = block.split('\n');
    if (/^```/.test(block)) return `<pre>${block.replace(/^```[^\n]*\n?/, '').replace(/\n?```$/, '')}</pre>`;
    if (lines.every(l => /^\s*[-*] /.test(l))) return `<ul>${lines.map(l => `<li>${inline(l.replace(/^\s*[-*] /, ''))}</li>`).join('')}</ul>`;
    if (lines.every(l => /^\s*\d+\. /.test(l))) return `<ol>${lines.map(l => `<li>${inline(l.replace(/^\s*\d+\. /, ''))}</li>`).join('')}</ol>`;
    return lines.map(l => { const m = /^(#{1,4}) (.*)$/.exec(l); return m ? `<h${m[1].length < 3 ? 3 : 4}>${inline(m[2])}</h${m[1].length < 3 ? 3 : 4}>` : null; }).every(Boolean)
      ? lines.map(l => { const m = /^(#{1,4}) (.*)$/.exec(l); return `<h${m[1].length < 3 ? 3 : 4}>${inline(m[2])}</h${m[1].length < 3 ? 3 : 4}>`; }).join('')
      : `<p>${lines.map(l => { const m = /^(#{1,4}) (.*)$/.exec(l); return m ? `<b>${inline(m[2])}</b>` : /^\s*[-*] /.test(l) ? '• ' + inline(l.replace(/^\s*[-*] /, '')) : inline(l); }).join('<br>')}</p>`;
  }).join(''));
}

// ---------- shell: navigation, status ----------
function nav() {
  const n = S ? S.approvals.length : 0;
  const link = ([k, l]) => html`<a href="#${k}" class="navlink ${view === k ? 'on' : ''}" ${view === k ? raw('aria-current="page"') : ''}><span>${l}</span>${k === 'approvals' && n ? html`<span class="badge" aria-label="${plural(n, 'approval')} waiting">${n}</span>` : ''}</a>`;
  const groups = join(NAV.map(([g, items]) => html`<div class="navgroup"><p class="navgroup-title">${g}</p>${join(items.map(link))}</div>`));
  $('#navlinks').innerHTML = fmt(groups);
  $('#navfoot').innerHTML = fmt(S ? statusBlock() : '');
  $('#topstatus').innerHTML = fmt(S ? html`<span class="dot ${S.org.halted ? 'halted' : live === 'live' ? 'ok' : 'warn'}" aria-hidden="true"></span><span class="topstatus-text">${S.org.halted ? 'Halted' : live === 'live' ? 'Operational' : 'Reconnecting'}</span>${S.org.halted ? html`<button type="button" class="btn small" data-act="resume">Resume</button>` : html`<button type="button" class="btn small danger" data-act="halt">Stop</button>`}` : '');
  $('#tabbar').innerHTML = fmt(join([...TABS.map(([k, l]) => html`<a href="#${k}" class="tab ${view === k ? 'on' : ''}" ${view === k ? raw('aria-current="page"') : ''}><span>${l}</span>${k === 'approvals' && n ? html`<span class="badge">${n}</span>` : ''}</a>`), html`<button type="button" class="tab" data-act="menu" aria-haspopup="dialog" aria-controls="navsheet"><span>More</span></button>`]));
  const sb = $('#sheetBox'); if ($('#navsheet').open) sb.innerHTML = fmt(sheet());
  document.title = `${n ? `(${n}) ` : ''}${TITLES[view]} · Sentinel HQ`;
}
function statusBlock() {
  const pct = S.org.budget > 0 ? Math.min(100, S.org.spentToday / S.org.budget * 100) : 0;
  return html`<div class="status ${S.org.halted ? 'halted' : ''}"><span class="dot ${S.org.halted ? 'halted' : live === 'live' ? 'ok' : 'warn'}" aria-hidden="true"></span><div><b>${S.org.halted ? 'All operations halted' : 'Operational'}</b><small>${live === 'live' ? 'Live updates on' : live === 'connecting' ? 'Connecting…' : 'Live updates lost, reconnecting'}</small></div></div>
    <div class="spend"><div class="spend-row"><span>Spend today</span><b class="mono">${money(S.org.spentToday)}</b></div>${S.org.budget > 0 ? html`${prog(pct, 'Share of daily budget used')}<small>of ${money(S.org.budget)} daily budget</small>` : html`<small>No daily budget limit</small>`}</div>
    ${S.org.halted ? html`<button type="button" class="btn block" data-act="resume">Resume operations</button>` : html`<button type="button" class="btn block danger" data-act="halt">Emergency stop</button>`}`;
}
function sheet() {
  return html`<div class="sheet-head"><h2>Sections</h2><button type="button" class="btn icon" data-act="close-sheet" aria-label="Close navigation">✕</button></div>${raw($('#navlinks').innerHTML)}<div class="sheet-foot">${S ? statusBlock() : ''}</div>`;
}

// ---------- render with state preservation ----------
// Re-rendering must never eat what the user is typing, collapse what they opened or lose focus.
function snapshot() {
  const s = { fields: [], open: new Set($$('#main details[data-key][open]').map(d => d.dataset.key)), focus: null, sel: null };
  for (const el of $$('#main [data-dirty]')) s.fields.push([el.form ? el.form.id : '', el.name || el.id, el.type === 'checkbox' ? el.checked : el.value]);
  const a = document.activeElement;
  if (a && $('#main').contains(a)) { s.focus = a.id ? '#' + a.id : a.name && a.form?.id ? `#${a.form.id} [name="${a.name}"]` : a.dataset.focus ? `[data-focus="${a.dataset.focus}"]` : null; if ('selectionStart' in a) try { s.sel = [a.selectionStart, a.selectionEnd]; } catch { } }
  return s;
}
function restore(s) {
  for (const [form, name, v] of s.fields) { const el = form ? $(`#${CSS.escape(form)} [name="${CSS.escape(name)}"]`) : $('#' + CSS.escape(name)); if (!el) continue; if (el.type === 'checkbox') el.checked = v; else el.value = v; el.dataset.dirty = '1'; }
  for (const d of $$('#main details[data-key]')) if (s.open.has(d.dataset.key)) d.open = true;
  if (s.focus) { const el = $(s.focus); if (el) { el.focus({ preventScroll: true }); if (s.sel && 'setSelectionRange' in el) try { el.setSelectionRange(...s.sel); } catch { } } }
}
const VIEWS = { hq, command, ops, org, officers, barracks, intel, liaison, projects, approvals, audit, settings };
let rendering = false, again = false;
async function render({ focus = false } = {}) {
  if (rendering) { again = true; return; } rendering = true;
  const main = $('#main');
  try {
    if (!loaded) main.innerHTML = fmt(html`<div class="loading" role="status" aria-busy="true"><span class="spinner" aria-hidden="true"></span>Loading headquarters…</div>`);
    [S, PPL] = await Promise.all([api('GET', '/api/state'), api('GET', '/api/personnel')]);
    nav();
    if (view === 'command' && $('#termlog') && !focus) { await updateTerminal(); }
    else {
      const out = await VIEWS[view]();
      const snap = focus ? null : snapshot(); const y = scrollY;
      main.innerHTML = fmt(out);
      if (snap) { restore(snap); scrollTo(0, y); }
      afterRender();
    }
    loaded = true;
    if (focus) { const h = $('#viewTitle'); if (h) h.focus({ preventScroll: true }); scrollTo(0, 0); }
    if (UI.drawer && $('#drawer').open && !UI.drawer.form) refreshDrawer();
  } catch (e) {
    main.innerHTML = fmt(html`<div class="error-state" role="alert"><h1>HQ couldn’t load this view</h1><p>${e.message}</p><button type="button" class="btn primary" data-act="rerender">Try again</button></div>`);
  } finally { rendering = false; if (again) { again = false; render(); } }
}
function afterRender() {
  if (view === 'command') { const log = $('#termlog'); if (log) log.scrollTop = log.scrollHeight; if (UI.autoReport) { UI.autoReport = false; showReport().catch(e => toast(e.message, true)); } }
}

// ---------- Headquarters ----------
function hq() {
  const c = S.missions.counts;
  const leader = p => p ? html`<button type="button" class="leader" data-act="person" data-id="${p.id}"><span class="eyebrow">${p.rankTitle}</span><b class="callsign">${p.callsign}</b><span class="leader-sub">${p.specialization}</span><span class="leader-meta mono">${p.model} · ${plural(p.perf.runs, 'run')} · ${p.status}</span></button>` : html`<div class="leader missing">Position vacant</div>`;
  const stat = (v, l, sub, href) => html`<a class="stat" href="${href}"><b class="mono">${v}</b><span>${l}</span><small>${sub}</small></a>`;
  return html`${head('Headquarters', html`${S.org.halted ? html`<b class="badtext">All operations halted.</b> ` : ''}Autonomy <b>${S.org.autonomy}</b>, scheduled operations ${S.org.autonomous ? 'on' : 'off'}. ${plural(S.projects.length, 'project')} under command.`, html`<a class="btn primary" href="#command">Issue an order</a>`)}
  ${S.org.halted ? html`<div class="callout bad" role="status"><b>Emergency stop is in effect.</b> No agent can run until you resume operations. <button type="button" class="btn small" data-act="resume">Resume operations</button></div>` : ''}
  ${!S.projects.length ? html`<div class="callout">No projects yet. <a href="#projects">Register a project</a> so the organization has something to work on.</div>` : ''}
  <section class="leaders" aria-label="Command">${leader(S.supreme)}${leader(S.chief)}
    <div class="stats">${stat(S.personnel.active, 'personnel active', `${S.personnel.deployed} deployed now · ${S.personnel.officers} officers`, '#barracks')}${stat(c.active, 'active operations', `${S.missions.pending.length} waiting`, '#ops')}${stat(c.verified, 'verified improvements', `${c.complete} complete · ${c.failed} failed`, '#ops')}${stat(S.approvals.length, 'need your decision', S.approvals.length ? 'open the approvals queue' : 'nothing waiting', '#approvals')}</div></section>
  <div class="cols">${section('Active operations', S.missions.active.length ? join(S.missions.active.map(missionRow)) : empty('No operations running.'), { count: S.missions.active.length, id: 'h-active' })}
  ${section('Waiting for your approval', S.approvals.length ? join(S.approvals.map(approvalRow)) : empty('Nothing needs you right now.'), { count: S.approvals.length, id: 'h-appr' })}</div>
  <div class="cols">${section('Running agents', S.running.length ? html`<ul class="rows">${join(S.running.map(r => html`<li class="row"><span class="row-main">${who(r.agent)} <span class="muted">${r.purpose}</span></span>${r.mission ? mlink(r.mission) : ''}<span class="muted mono" data-since="${r.startedAt}">${elapsed(r.startedAt)}</span></li>`))}</ul>` : empty('No agents are running. They start only when there is work.'), { count: S.running.length, id: 'h-run' })}
  ${section('Critical intelligence', S.critical.length ? join(S.critical.map(proposalRow)) : empty('No open high-value findings.'), { count: S.critical.length, id: 'h-crit', actions: html`<a class="btn small ghost" href="#intel">Archive</a>` })}</div>
  <div class="cols">${section('Departments', html`<div class="table-wrap"><table class="t"><caption class="sr-only">Departments</caption><thead><tr><th scope="col">Department</th><th scope="col">Commander</th><th scope="col" class="num">People</th><th scope="col" class="num">Active</th><th scope="col" class="num">Done</th></tr></thead><tbody>${join(S.departments.map(d => html`<tr><th scope="row">${d.name}</th><td>${who(d.commander)}</td><td class="num">${d.people}</td><td class="num">${d.active}</td><td class="num">${d.done}</td></tr>`))}</tbody></table></div>`, { id: 'h-dept' })}
  <div class="stack">${section('Recent reports', S.reports.length ? join(S.reports.map(reportRow)) : empty('No reports yet.'), { id: 'h-rep' })}
  ${section('Resource consumption', resources(), { id: 'h-res' })}
  ${section('Agent Council', S.council.requests.length ? html`<ul class="rows">${join(S.council.requests.map(reqRow))}</ul>` : empty('No exchanges with the council yet.'), { id: 'h-council', actions: html`<a class="btn small ghost" href="#liaison">Liaison</a>` })}</div></div>`;
}
function resources() {
  const o = S.org; const pct = o.budget > 0 ? o.spentToday / o.budget * 100 : 0;
  return html`<dl class="kv"><dt>Spend today</dt><dd class="mono">${money(o.spentToday)}${o.budget > 0 ? html` of ${money(o.budget)} (${Math.round(pct)}%)` : ' · no limit'}</dd><dt>Agents at once</dt><dd class="mono">${S.running.length} running · limit ${o.maxAgents}</dd><dt>Personnel</dt><dd class="mono">${S.personnel.active} active of ${S.personnel.total}</dd></dl>${o.budget > 0 ? prog(pct, 'Daily budget used') : ''}<p class="muted small">Spend is the cost Claude Code reports for each run. <button type="button" class="link" data-act="goto-report">Full performance report</button></p>`;
}
const missionRow = m => html`<button type="button" class="mrow" data-act="mission" data-id="${m.id}"><span class="mid mono">${m.id}</span><span class="mobj"><span class="mobj-title">${m.objective}</span><small>${m.project} · ${dName(m.dept)} · ${pName(m.supervisor)}${m.joint ? ' · joint ' + m.joint.id : ''}</small></span><span class="mst">${statusPill(m)}${m.status === 'active' ? prog(m.progress, `${m.id} progress`) : ''}</span></button>`;
const approvalRow = a => html`<div class="appr"><div class="appr-text"><p class="appr-title"><b>${cap(a.action)}</b>${a.mission ? html` · ${mlink(a.mission)}` : ''}</p><p>${a.detail}</p><small class="muted mono">${a.id} · requested by ${pName(a.requestedBy)} ${when(a.at)}</small></div><div class="btns"><button type="button" class="btn" data-act="deny" data-id="${a.id}">Deny</button><button type="button" class="btn primary" data-act="approve" data-id="${a.id}">Approve</button></div></div>`;
const proposalRow = p => html`<article class="prop"><div class="prop-text"><h3 class="prop-title">${p.problem}</h3><p class="meta mono">${p.id} · ${p.project} · ${p.category} · difficulty ${p.difficulty}/5 · risk ${p.risk} · score ${p.score ?? '–'}${p.evaluation ? ` · engineering: ${p.evaluation.verdict}` : ''}</p>
  <details data-key="prop-${p.id}"><summary>Evidence and plan</summary><dl class="kv tight"><dt>Evidence</dt><dd>${p.evidence || '–'}</dd><dt>Solution</dt><dd>${p.solution || '–'}</dd><dt>Benefit</dt><dd>${p.benefit || '–'}</dd>${p.dependencies ? html`<dt>Dependencies</dt><dd>${p.dependencies}</dd>` : ''}${p.resources ? html`<dt>Resources</dt><dd>${p.resources}</dd>` : ''}${p.evaluation ? html`<dt>${pName(p.evaluation.by)}</dt><dd>${p.evaluation.note}</dd>` : ''}</dl></details></div>
  ${p.status === 'proposed' ? html`<div class="btns"><button type="button" class="btn" data-act="prej" data-id="${p.id}">Reject</button><button type="button" class="btn primary" data-act="pacc" data-id="${p.id}">Make it a mission</button></div>` : html`<div class="btns">${pill(p.status, p.status === 'rejected' ? 'bad' : p.status === 'accepted' ? 'good' : '')}${p.mission ? mlink(p.mission) : ''}</div>`}</article>`;
const reportRow = r => html`<details class="rep" data-key="rep-${r.id}"><summary><span class="rep-title">${r.title}</span><small class="muted">${r.kind} · ${when(r.at)}</small></summary><div class="md">${md(r.body)}</div></details>`;
const reqPill = r => pill(r.status, r.status === 'failed' || r.status === 'declined' ? 'bad' : r.status === 'answered' || r.status === 'accepted' ? 'good' : 'info');
const reqRow = r => html`<li class="row"><span class="mono muted">${r.id}</span><span class="row-main">${r.from === 'sentinel' ? 'Sentinel → Council' : 'Council → Sentinel'}: ${short(r.topic, 90)}</span>${reqPill(r)}</li>`;

// ---------- Command terminal ----------
async function terminalData() {
  const [msgs, orders] = await Promise.all([api('GET', '/api/messages?to=USER&limit=120'), api('GET', '/api/orders?limit=30')]);
  return { msgs: msgs.slice().reverse(), orders };
}
function terminalItems({ msgs, orders }) {
  const byMsg = new Map(orders.filter(o => o.messageId).map(o => [o.messageId, o]));
  const items = [];
  for (const m of msgs) {
    const mine = m.from === 'USER';
    items.push({ key: m.id, html: html`<li class="tm ${mine ? 'me' : ''} k-${m.kind}"><p class="tm-meta"><b>${mine ? 'You' : pName(m.from)}</b> <span>${m.kind}</span> ${when(m.at)}</p>${m.subject && !mine && m.subject !== 'Response to your order' ? html`<p class="tm-subject">${m.subject}</p>` : ''}<div class="md">${md(m.body)}</div></li>` });
    const o = byMsg.get(m.id); if (o) items.push({ key: 'o-' + o.id, html: orderCard(o) });
  }
  for (const o of orders.filter(o => !o.messageId || !msgs.some(m => m.id === o.messageId)).filter(o => o.status === 'interpreting')) items.push({ key: 'o-' + o.id, html: orderCard(o) });
  return items;
}
function orderCard(o) {
  const run = S.running.find(r => r.agent === 'SUPREME' && /order/i.test(r.purpose || ''));
  const status = o.status === 'interpreting' ? html`<p class="order-status"><span class="spinner" aria-hidden="true"></span><span>${pName('SUPREME')} is interpreting the order${run ? html` · <span class="mono" data-since="${run.startedAt}">${elapsed(run.startedAt)}</span>` : html` · queued <span class="mono" data-since="${o.at}">${elapsed(o.at)}</span>`}</span></p>`
    : o.status === 'failed' || o.status === 'interrupted' ? html`<p class="order-status badtext">${o.status === 'failed' ? 'Could not be processed' : 'Interrupted'}: ${o.error || ''}</p>`
    : html`<p class="order-status"><span class="pill good">interpreted</span> as <b>${o.result?.intent || 'reply'}</b>${o.doneAt ? html` in <span class="mono">${dur(o.doneAt - o.at)}</span>` : ''}</p>`;
  const ms = o.missions || [];
  return html`<li class="order-card" aria-label="Progress of order ${o.id}"><p class="tm-meta"><b class="mono">${o.id}</b> <span>progress</span></p>${status}
    ${ms.length ? html`<ol class="order-missions">${join(ms.map(m => m.missing ? html`<li class="muted mono">${m.id} (removed)</li>` : html`<li><button type="button" class="order-mission" data-act="mission" data-id="${m.id}"><span class="mono">${m.id}</span><span class="om-obj">${m.objective}</span><span class="om-st">${statusPill(m)}${m.status === 'active' ? prog(m.progress, `${m.id} progress`) : ''}</span></button></li>`))}</ol>` : ''}
    ${o.result?.recon ? html`<p class="small">Reconnaissance ordered on ${o.result.recon.join(', ')}. Findings land in the <a href="#intel">Intelligence archive</a>.</p>` : ''}
    ${o.result?.request ? html`<p class="small">Request ${o.result.request} sent to the Agent Council. Follow it in <a href="#liaison">Council liaison</a>.</p>` : ''}
    ${o.result?.report ? html`<p class="small"><button type="button" class="link" data-act="report">Show the performance report</button></p>` : ''}</li>`;
}
async function command() {
  const d = await terminalData();
  const ex = ['Investigate how to improve my software projects.', 'Deploy the engineering division to fix the most important open bug.', 'Have intelligence identify the biggest weaknesses in my current architecture.', 'Order research to investigate the latest advances in AI tutoring.', 'Give me a complete organizational performance report.'];
  const items = terminalItems(d);
  return html`${head('Command terminal', `Speak to the Supreme Commander, ${pName('SUPREME')}. Orders are interpreted, then delegated down the chain of command. Replies, briefings and each order’s progress appear here live.`)}
  <section class="term" aria-label="Conversation with the Supreme Commander">
    <ol class="termlog" id="termlog" role="log" aria-live="polite" aria-relevant="additions" tabindex="0" aria-label="Messages">${items.length ? join(items.map(i => raw(fmt(i.html).replace(/^<li /, `<li data-key="${esc(i.key)}" `)))) : html`<li class="empty-log" data-key="empty"><p class="empty">No orders yet. Write one below or start from an example.</p></li>`}</ol>
    <form class="termin" id="orderform"><label class="sr-only" for="orderin">Order to the Supreme Commander</label><textarea id="orderin" name="text" rows="2" maxlength="4000" placeholder="Give an order…" aria-describedby="orderhint" ${S.org.halted ? raw('disabled') : ''}></textarea><button class="btn primary" type="submit" ${S.org.halted ? raw('disabled') : ''}>Send order</button><p class="hint" id="orderhint">${S.org.halted ? 'Operations are halted. Resume operations to give orders.' : 'Ctrl+Enter or ⌘+Enter sends.'}</p></form>
    <div class="chips" role="group" aria-label="Example orders">${join(ex.map(x => html`<button type="button" class="chip" data-act="ex">${x}</button>`))}</div>
  </section>
  ${section('Performance report', html`<p class="muted small">Built from live mission, run and spend records.</p><button type="button" class="btn" data-act="report">Generate from live data</button><div id="reportout" aria-live="polite"></div>`, { id: 'h-perf' })}`;
}
// Patch the log in place so the textarea, focus and screen-reader position are never disturbed.
async function updateTerminal() {
  const log = $('#termlog'); if (!log) return;
  const items = terminalItems(await terminalData()); if (!items.length) return;
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
  log.querySelector('[data-key="empty"]')?.remove();
  const tpl = document.createElement('template');
  let prev = null;
  for (const it of items) {
    const markup = fmt(it.html); let el = log.querySelector(`[data-key="${CSS.escape(it.key)}"]`);
    if (!el || el.dataset.sig !== String(markup.length) + markup.slice(-80)) {
      tpl.innerHTML = markup; const n = tpl.content.firstElementChild; n.dataset.key = it.key; n.dataset.sig = String(markup.length) + markup.slice(-80);
      if (el) el.replaceWith(n); else if (prev) prev.after(n); else log.prepend(n); el = n;
    }
    prev = el;
  }
  const order = $('#orderin'); if (order) order.disabled = S.org.halted; const sendBtn = $('#orderform button[type=submit]'); if (sendBtn) sendBtn.disabled = S.org.halted;
  if (atBottom) log.scrollTop = log.scrollHeight;
}
async function sendOrder() {
  const t = $('#orderin'); const text = t.value.trim(); if (!text) { toast('Write an order first', true); t.focus(); return; }
  const btn = $('#orderform button[type=submit]'); btn.disabled = true;
  try { const r = await api('POST', '/api/order', { text }); t.value = ''; delete t.dataset.dirty; toast(`Order ${r.accepted} received by ${pName('SUPREME')}`); await updateTerminal(); const log = $('#termlog'); if (log) log.scrollTop = log.scrollHeight; }
  catch (e) { toast(e.message, true); } finally { btn.disabled = S.org.halted; t.focus(); }
}
async function showReport() {
  const out = $('#reportout') || (UI.drawer && $('#drawerBox')); const r = await api('GET', '/api/report');
  const body = html`<p>${plural(r.totals.missions, 'mission')}: ${r.totals.complete} complete (${r.totals.verified} verified), ${r.totals.failed} failed, ${r.totals.rejected} rejected by officers. ${plural(r.totals.proposals, 'proposal')}. Spend ${money(r.totals.spendUsd)}${r.totals.costPerVerified != null ? `, ${money(r.totals.costPerVerified)} per verified improvement` : ''}.</p>
  <div class="table-wrap"><table class="t"><caption class="sr-only">Agent performance</caption><thead><tr><th scope="col">Agent</th><th scope="col">Rank</th><th scope="col" class="num">Verified</th><th scope="col" class="num">Failed</th><th scope="col" class="num">Bugs fixed</th><th scope="col" class="num">Runs</th><th scope="col" class="num">Cost</th><th scope="col" class="num">Score</th></tr></thead><tbody>${r.agents.filter(a => a.runs).length ? join(r.agents.filter(a => a.runs).map(a => html`<tr><th scope="row">${who(a.id)}</th><td>${RANK_NAME[a.rank] || a.rank}</td><td class="num">${a.verified}</td><td class="num">${a.failed}</td><td class="num">${a.bugsFixed}</td><td class="num">${a.runs}</td><td class="num">${money(a.costUsd)}</td><td class="num">${a.score}</td></tr>`)) : html`<tr><td colspan="8" class="muted">No agent has run yet.</td></tr>`}</tbody></table></div>
  <h3>Departments</h3><div class="table-wrap"><table class="t"><thead><tr><th scope="col">Department</th><th scope="col" class="num">Missions</th><th scope="col" class="num">Verified</th><th scope="col" class="num">Failed</th><th scope="col" class="num">Active</th></tr></thead><tbody>${join(r.depts.filter(d => d.missions).map(d => html`<tr><th scope="row">${d.name}</th><td class="num">${d.missions}</td><td class="num">${d.verified}</td><td class="num">${d.failed}</td><td class="num">${d.active}</td></tr>`))}${r.depts.some(d => d.missions) ? '' : html`<tr><td colspan="5" class="muted">No missions yet.</td></tr>`}</tbody></table></div>
  ${r.recommendations.length ? html`<h3>Recommendations</h3><ul>${join(r.recommendations.map(x => html`<li>${x}</li>`))}</ul>` : html`<p class="muted">No restructuring recommended from the current record.</p>`}<p class="muted small">Score rewards verified work: +10 per verified mission, +4 per bug fixed, +3 per accepted proposal, −6 per failure, −2 per rejected attempt. Reports and runs earn nothing.</p>`;
  if (out && out.id === 'reportout') out.innerHTML = fmt(body); else openDrawer({ kind: 'report' }, html`${drawerHead('Performance report', 'Generated from live data')}${body}`);
}

// ---------- Operations ----------
async function ops() {
  const ms = await api('GET', '/api/missions'); const g = s => ms.filter(m => s.includes(m.status));
  const tabs = [['active', 'Active', ['active']], ['complete', 'Completed', ['complete']], ['closed', 'Failed, rejected, cancelled', ['failed', 'rejected', 'cancelled']], ['all', 'All', ['active', 'complete', 'failed', 'rejected', 'cancelled', 'blocked']]];
  const cur = tabs.find(t => t[0] === UI.opsTab) || tabs[0]; const list = g(cur[2]);
  return html`${head('Operations center', 'Every mission moves through nine stages. It is complete only with a real diff, the project’s own tests passing, and an acceptance review of every criterion.')}
  ${section('Pipeline', html`<ol class="pipe">${join(STAGES.map((st, i) => { const n = ms.filter(m => m.status === 'active' && m.stage === st).length; return html`<li class="pst ${n ? 'on' : ''}"><span class="pst-n mono">${i + 1}</span><b class="mono">${n}</b><span class="pst-l">${st}</span></li>`; }))}</ol><p class="muted small">Active missions by current stage.</p>`, { id: 'h-pipe' })}
  <section class="panel" aria-labelledby="h-missions"><div class="panel-head"><h2 id="h-missions">Missions</h2><div class="seg" role="group" aria-label="Filter missions">${join(tabs.map(([k, l, s]) => html`<button type="button" class="seg-btn" data-act="opstab" data-id="${k}" aria-pressed="${k === cur[0]}">${l} <span class="mono">${g(s).length}</span></button>`))}</div></div>
  ${list.length ? join(list.map(missionRow)) : empty(cur[0] === 'active' ? 'No missions are running. Issue an order or accept a finding to start one.' : 'None.')}</section>`;
}
const drawerHead = (title, sub = '', pre = '', cls = '') => html`<header class="dh"><div class="dh-text">${pre}<h2 id="drawerTitle" class="${cls}" tabindex="-1">${title}</h2>${sub ? html`<p class="muted">${sub}</p>` : ''}</div><button type="button" class="btn icon" data-act="close" aria-label="Close panel">✕</button></header>`;
async function missionDrawer(id) {
  const m = await api('GET', '/api/missions/' + encodeURIComponent(id)); const r = m.results || {};
  const si = STAGES.indexOf(m.stage);
  return html`${drawerHead(m.objective, '', html`<p class="dh-pre"><span class="mono">${m.id}</span> ${statusPill(m)} ${m.status === 'active' ? prog(m.progress, 'Mission progress') : ''}</p>`)}
  <ol class="stages" aria-label="Mission stages">${join(STAGES.map((s, i) => { const st = m.status === 'complete' || i < si ? 'done' : i === si ? 'now' : ''; return html`<li class="${st}" ${i === si ? raw('aria-current="step"') : ''}>${s}<span class="sr-only">${st === 'done' ? ' (done)' : st === 'now' ? ' (current)' : ''}</span></li>`; }))}</ol>
  <dl class="kv"><dt>Project</dt><dd>${m.project}</dd><dt>Department</dt><dd>${dName(m.dept)}</dd><dt>Supervisor</dt><dd>${who(m.supervisor)}</dd><dt>Commander</dt><dd>${who(m.captain)}</dd><dt>Agents</dt><dd>${(m.agents || []).length ? join(m.agents.map(who), ', ') : '–'}</dd><dt>Priority / risk</dt><dd>${m.priority} / ${m.risk}</dd><dt>Origin</dt><dd>${m.origin}${m.joint ? html` · joint mission ${m.joint.id} with the Agent Council (${m.joint.councilSupervisor || 'council'})` : ''}</dd>${m.deps?.length ? html`<dt>Depends on</dt><dd>${join(m.deps.map(mlink), ', ')}</dd>` : ''}${m.branch ? html`<dt>Branch</dt><dd><code>${m.branch}</code> from ${m.base} @ <code>${sha(m.baseSha)}</code></dd>` : ''}<dt>Attempts</dt><dd>${m.attempts}</dd>${m.waiting ? html`<dt>Waiting for</dt><dd class="warntext">${m.waiting}</dd>` : ''}</dl>
  ${m.description ? html`<div class="md">${md(m.description)}</div>` : ''}
  <h3>Acceptance criteria</h3>${(m.acceptance || []).length ? html`<ol class="criteria">${join(m.acceptance.map((a, i) => { const c = r.review?.criteria?.[i]; return html`<li>${a}${c ? html` ${pill(c.met ? 'met' : 'not met', c.met ? 'good' : 'bad')}<small class="muted"> ${c.evidence}</small>` : ''}</li>`; }))}</ol>` : empty('None recorded.')}
  ${r.investigation ? html`<h3>Investigation · ${who(r.investigation.by)}</h3><div class="md">${md(r.investigation.findings)}</div>${r.investigation.files?.length ? html`<p class="muted small mono">${r.investigation.files.join(', ')}</p>` : ''}` : ''}
  ${r.evaluation ? html`<h3>Evaluation · ${who(r.evaluation.by)}: ${r.evaluation.decision}</h3><p>${r.evaluation.reasoning}</p>` : ''}
  ${m.tasks ? html`<h3>Tasks</h3><ol>${join(m.tasks.map(t => html`<li>${who(t.agent)}: ${t.instructions}</li>`))}</ol>${r.testPlan ? html`<p class="muted">Verification plan: ${r.testPlan}</p>` : ''}` : ''}
  ${r.work ? html`<h3>Work done</h3>${join(r.work.map(w => html`<div class="work"><b>${pName(w.agent)}</b>: ${w.summary}${w.commit ? html` <code>${sha(w.commit)}</code>` : ''}${w.blockers ? html`<p class="warntext">Blockers: ${w.blockers}</p>` : ''}${w.denials ? html`<p class="muted small">${plural(w.denials, 'tool request')} refused by permissions</p>` : ''}</div>`))}` : ''}
  ${r.diff ? html`<h3>Changes</h3><pre>${r.diff.stat}</pre>` : ''}
  ${r.tests ? html`<h3>Tests</h3>${r.tests.ran ? html`<p>${pill(r.tests.ok ? 'pass' : 'fail', r.tests.ok ? 'good' : 'bad')} exit ${r.tests.code}${r.baseline ? `, before the change: exit ${r.baseline.code}` : ''}</p><details data-key="tests-${m.id}"><summary>Output</summary><pre>${r.tests.tail}</pre></details>` : html`<p class="warntext">${r.tests.note}</p>`}` : ''}
  ${r.report ? html`<h3>Research report</h3><div class="md">${md(r.report)}</div>` : ''}
  ${r.review ? html`<h3>Acceptance review · ${who(r.review.by)}: ${r.review.verdict}</h3>${(r.review.issues || []).length ? html`<ul>${join(r.review.issues.map(i => html`<li>${i}</li>`))}</ul>` : ''}` : ''}
  ${r.councilAnswer ? html`<h3>Agent Council input</h3><div class="md">${md(String(r.councilAnswer).slice(0, 4000))}</div>` : ''}
  ${m.merge ? html`<h3>Merged</h3><p><code>${sha(m.merge.before)}</code> → <code>${sha(m.merge.after)}</code>${m.merge.reverted ? html` · reverted by <code>${sha(m.merge.reverted)}</code>` : ''}</p>` : ''}
  ${(m.approvals || []).length ? html`<h3>Approvals</h3><ul class="rows">${join(m.approvals.map(a => html`<li class="row"><span class="mono muted">${a.id}</span><span class="row-main">${a.action}: ${short(a.detail, 140)}</span>${pill(a.status, a.status === 'approved' ? 'good' : a.status === 'denied' ? 'bad' : 'warn')}</li>`))}</ul>` : ''}
  <h3>Message thread <span class="count-muted">${(m.messages || []).length}</span></h3>${(m.messages || []).length ? html`<ol class="thread">${join(m.messages.map(x => html`<li class="msg k-${x.kind}"><p class="msg-meta"><b>${pName(x.from)}</b> → ${pName(x.to)} · ${x.kind} · ${when(x.at)}</p><p class="msg-subject">${x.subject}</p><details data-key="msg-${x.id}"><summary>Message</summary><div class="md">${md(x.body)}</div></details></li>`))}</ol>` : empty('No messages about this mission yet.')}
  <h3>History</h3><ol class="hist">${join((m.history || []).slice().reverse().map(h => html`<li><small class="muted">${stamp(h.at)} · ${h.stage} · ${pName(h.actor)}</small><span>${h.note}</span></li>`))}</ol>
  <h3>Agent runs</h3>${(m.runs || []).length ? html`<div class="table-wrap"><table class="t"><thead><tr><th scope="col">Agent</th><th scope="col">Purpose</th><th scope="col">Result</th><th scope="col" class="num">Time</th><th scope="col" class="num">Cost</th></tr></thead><tbody>${join(m.runs.map(x => html`<tr><td>${who(x.agent)}</td><td>${x.purpose}</td><td>${pill(x.status, x.status === 'done' ? 'good' : x.status === 'failed' ? 'bad' : 'info')}${x.error ? html`<small class="muted"> ${short(x.error, 120)}</small>` : ''}</td><td class="num">${x.ms ? Math.round(x.ms / 1000) + ' s' : '–'}</td><td class="num">${money(x.costUsd)}</td></tr>`))}</tbody></table></div>` : empty('No agent has run on this mission yet.')}
  <div class="btns sticky-actions">${m.status === 'active' ? html`<button type="button" class="btn danger" data-act="mcancel" data-id="${m.id}">Cancel mission</button>` : ''}${['failed', 'cancelled'].includes(m.status) ? html`<button type="button" class="btn" data-act="mretry" data-id="${m.id}">Retry</button>` : ''}${m.merge && !m.merge.reverted ? html`<button type="button" class="btn" data-act="mrollback" data-id="${m.id}">Roll back the merge</button>` : ''}</div>`;
}

// ---------- Organization chart ----------
function org() {
  const kids = id => PPL.filter(p => p.superior === id).sort((a, b) => RANK_ORDER.indexOf(a.rank) - RANK_ORDER.indexOf(b.rank) || a.callsign.localeCompare(b.callsign));
  if (!UI.orgOpen) UI.orgOpen = new Set(PPL.filter(p => ['SUPREME', 'CHIEF'].includes(p.rank) || (p.rank === 'COLONEL' && innerWidth > 760)).map(p => p.id));
  const q = UI.orgQuery.trim().toLowerCase();
  const hit = p => !q || `${p.callsign} ${p.specialization} ${p.rank} ${dName(p.dept)} ${(p.skills || []).join(' ')}`.toLowerCase().includes(q);
  const sub = id => kids(id).some(k => hit(k) || sub(k.id));
  const seen = new Set();
  const node = (p, depth) => {
    if (seen.has(p.id) || depth > 12) return ''; seen.add(p.id);
    const k = kids(p.id); const open = q ? sub(p.id) : UI.orgOpen.has(p.id);
    if (q && !hit(p) && !sub(p.id)) return '';
    return html`<li class="onode-li"><div class="onode r-${p.rank.toLowerCase()} st-${p.status} ${q && hit(p) ? 'match' : ''}">
      ${k.length ? html`<button type="button" class="otoggle" data-act="otoggle" data-id="${p.id}" aria-expanded="${open}" aria-label="${open ? 'Collapse' : 'Expand'} ${p.callsign}’s ${plural(k.length, 'direct report')}"><span aria-hidden="true">${open ? '−' : '+'}</span><span class="mono">${k.length}</span></button>` : html`<span class="otoggle none" aria-hidden="true"></span>`}
      <button type="button" class="operson" data-act="person" data-id="${p.id}"><span class="orank">${RANK_NAME[p.rank]} · ${dName(p.dept)}</span><b class="callsign">${p.callsign}</b><span class="ospec">${p.specialization}</span></button>
      <span class="ostate">${p.status === 'deployed' ? pill('deployed', 'info') : p.status === 'inactive' ? pill('inactive', 'bad') : ''}${p.assignment ? html`<span class="mono small">${p.assignment}</span>` : ''}</span></div>
      ${k.length && open ? html`<ul class="tree-children">${join(k.map(c => node(c, depth + 1)))}</ul>` : ''}</li>`;
  };
  const top = PPL.find(p => p.id === 'SUPREME') || PPL.find(p => !p.superior);
  const orphans = PPL.filter(p => p.superior && !PPL.some(x => x.id === p.superior));
  const chain = html`<ul class="tree" aria-label="Chain of command">${top ? node(top, 0) : ''}${join(orphans.map(o => node(o, 0)))}</ul>${q && !PPL.some(hit) ? empty('No member matches that search.') : ''}`;
  const byDept = html`<div class="dept-grid">${join(S.departments.map(d => { const members = PPL.filter(p => p.dept === d.id && hit(p)).sort((a, b) => RANK_ORDER.indexOf(a.rank) - RANK_ORDER.indexOf(b.rank)); if (q && !members.length) return ''; return html`<section class="dept-card" aria-labelledby="dept-${d.id}"><h3 id="dept-${d.id}">${d.name}</h3><p class="muted small">${d.objective}</p><p class="small">Colonel ${who(d.colonel)} · commander ${who(d.commander)} · ${d.active} active, ${d.done} done</p><ul class="dept-members">${join(members.map(p => html`<li><button type="button" class="dm" data-act="person" data-id="${p.id}"><span class="orank">${RANK_NAME[p.rank]}</span><b class="callsign">${p.callsign}</b><span class="ospec">${p.specialization}</span>${p.status !== 'active' ? pill(p.status, p.status === 'inactive' ? 'bad' : 'info') : ''}</button></li>`))}</ul></section>`; }))}</div>`;
  return html`${head('Organization chart', `${plural(PPL.length, 'member')} across ${S.departments.length} departments, ${PPL.filter(p => p.status === 'deployed').length} deployed right now. Open anyone to see their profile, memory and record.`)}
  <section class="panel" aria-labelledby="h-orgctl"><h2 id="h-orgctl" class="sr-only">Chart controls</h2><div class="toolbar"><div class="seg" role="group" aria-label="Chart layout"><button type="button" class="seg-btn" data-act="orgmode" data-id="chain" aria-pressed="${UI.orgMode === 'chain'}">Chain of command</button><button type="button" class="seg-btn" data-act="orgmode" data-id="dept" aria-pressed="${UI.orgMode === 'dept'}">By department</button></div>
  <label class="search"><span class="sr-only">Find a member</span><input type="search" id="orgq" data-focus="orgq" placeholder="Find a member, skill or department" value="${UI.orgQuery}" autocomplete="off"></label>
  ${UI.orgMode === 'chain' ? html`<div class="btns"><button type="button" class="btn small ghost" data-act="oexpand">Expand all</button><button type="button" class="btn small ghost" data-act="ocollapse">Collapse all</button></div>` : ''}</div>
  <p class="legend small muted"><span class="lg lg-cmd"></span>Command <span class="lg lg-col"></span>Colonels and majors <span class="lg lg-cpt"></span>Captains and lieutenants <span class="lg lg-ag"></span>Agents</p></section>
  <section class="panel orgtree" aria-label="${UI.orgMode === 'chain' ? 'Chain of command' : 'Departments'}">${UI.orgMode === 'chain' ? chain : byDept}</section>`;
}
function officers() {
  const offs = PPL.filter(p => OFFICER(p.rank)).sort((a, b) => RANK_ORDER.indexOf(a.rank) - RANK_ORDER.indexOf(b.rank));
  const subs = id => PPL.filter(p => p.superior === id).length;
  const opsOf = id => S.missions.active.filter(m => m.supervisor === id || m.captain === id || (m.agents || []).includes(id)).length;
  return html`${head("Officers' quarters", 'The command staff. Each has its own authority, expertise, model and memory. Open a profile for responsibilities, subordinates, current operations, reports, performance and memory.')}
  <div class="cards">${join(offs.map(p => html`<button type="button" class="card r-${p.rank.toLowerCase()}" data-act="person" data-id="${p.id}"><span class="orank">${RANK_NAME[p.rank]} · ${dName(p.dept)}</span><b class="callsign">${p.callsign}</b><span class="card-spec">${p.specialization}</span><span class="card-stats mono"><span>${plural(subs(p.id), 'report')}</span><span>${opsOf(p.id)} active ops</span><span>${p.perf.verified} verified</span><span>${p.model}</span></span>${p.status !== 'active' ? pill(p.status, p.status === 'inactive' ? 'bad' : 'info') : ''}</button>`))}</div>`;
}
function barracks() {
  const q = UI.barracksQ.trim().toLowerCase();
  const ag = PPL.filter(p => !OFFICER(p.rank)).filter(p => (!UI.barracksDept || p.dept === UI.barracksDept) && (!UI.barracksStatus || p.status === UI.barracksStatus) && (!q || `${p.callsign} ${p.specialization} ${(p.skills || []).join(' ')}`.toLowerCase().includes(q)));
  const total = PPL.filter(p => !OFFICER(p.rank)).length;
  return html`${head('Agent barracks', 'The people who do the work. Recruit specialists for new kinds of work; promote on verified results.', html`<button type="button" class="btn primary" data-act="recruit">Recruit an agent</button>`)}
  <section class="panel" aria-labelledby="h-roster"><div class="panel-head"><h2 id="h-roster">Roster <span class="count-muted">${ag.length === total ? total : `${ag.length} of ${total}`}</span></h2></div>
  <form class="toolbar" id="barfilter" role="search"><label class="search"><span class="sr-only">Search agents</span><input type="search" name="q" data-focus="barq" placeholder="Search callsign, specialization, skill" value="${UI.barracksQ}" autocomplete="off"></label>
  <label><span class="sr-only">Department</span><select name="dept" data-focus="bardept"><option value="">All departments</option>${options(S.departments.map(d => [d.id, d.name]), UI.barracksDept)}</select></label>
  <label><span class="sr-only">Status</span><select name="status" data-focus="barst"><option value="">Any status</option>${options([['active', 'Active'], ['deployed', 'Deployed'], ['inactive', 'Inactive']], UI.barracksStatus)}</select></label></form>
  ${ag.length ? html`<div class="table-wrap"><table class="t roster"><caption class="sr-only">Agents</caption><thead><tr><th scope="col">Callsign</th><th scope="col">Rank</th><th scope="col">Specialization</th><th scope="col">Department</th><th scope="col">Reports to</th><th scope="col">Permissions</th><th scope="col">Status</th><th scope="col" class="num">Verified</th><th scope="col" class="num">Failed</th></tr></thead><tbody>${join(ag.map(p => html`<tr><th scope="row" data-label="Callsign">${who(p.id)}</th><td data-label="Rank">${RANK_NAME[p.rank]}</td><td data-label="Specialization">${p.specialization}</td><td data-label="Department">${dName(p.dept)}</td><td data-label="Reports to">${who(p.superior)}</td><td data-label="Permissions">${p.profile}</td><td data-label="Status">${pill(p.assignment ? 'on ' + p.assignment : p.status, p.status === 'inactive' ? 'bad' : p.assignment || p.status === 'deployed' ? 'info' : '')}</td><td class="num" data-label="Verified">${p.perf.verified}</td><td class="num" data-label="Failed">${p.perf.failed}</td></tr>`))}</tbody></table></div>` : empty('No agents match these filters.')}</section>`;
}
async function personDrawer(id) {
  const p = await api('GET', '/api/personnel/' + encodeURIComponent(id));
  const top = ['SUPREME', 'CHIEF'].includes(p.rank);
  const perf = [['Missions', p.perf.missions], ['Verified', p.perf.verified], ['Failed', p.perf.failed], ['Rejected work', p.perf.rejectedWork], ['Bugs found', p.perf.bugsFound], ['Bugs fixed', p.perf.bugsFixed], ['Proposals accepted', `${p.perf.proposalsAccepted}/${p.perf.proposals}`], ['Runs', p.perf.runs], ['Cost', money(p.perf.costUsd)]];
  return html`${drawerHead(p.callsign, p.specialization, html`<p class="dh-pre"><span class="orank">${p.rankTitle} · ${dName(p.dept)}</span> ${pill(p.status, p.status === 'inactive' ? 'bad' : p.status === 'deployed' ? 'info' : 'good')}</p>`, 'callsign')}
  <dl class="kv"><dt>Assignment</dt><dd>${p.assignment ? mlink(p.assignment) : 'none'}</dd><dt>Reports to</dt><dd>${p.superiorInfo ? who(p.superiorInfo.id) : 'You (the user)'}</dd><dt>Subordinates</dt><dd>${p.subordinates.length ? join(p.subordinates.map(s => who(s.id)), ', ') : '–'}</dd>${p.commands?.length ? html`<dt>Commands</dt><dd>${p.commands.map(d => d.name).join(', ')}</dd>` : ''}<dt>Model</dt><dd>${p.model}</dd><dt>Expertise</dt><dd>${(p.skills || []).join(', ') || '–'}</dd><dt>Permissions</dt><dd>${p.permissions.desc}<br><small class="muted mono">${(p.permissions.tools || []).join(' · ')}</small></dd></dl>
  <h3>Responsibilities and instructions</h3><p class="instructions">${p.instructions}</p>
  <h3>Performance</h3><div class="perf">${join(perf.map(([k, v]) => html`<div><b class="mono">${v}</b><span>${k}</span></div>`))}</div>
  <h3>Current and past operations</h3>${p.missions.length ? html`<ul class="rows">${join(p.missions.map(m => html`<li class="row">${mlink(m.id)}<span class="row-main">${m.objective}</span>${statusPill(m)}</li>`))}</ul>` : empty('None yet.')}
  ${(p.reports || []).length ? html`<h3>Reports</h3><ul class="rows">${join(p.reports.map(r => html`<li class="row"><span class="row-main">${r.title}</span><span class="muted small">${r.kind} · ${when(r.at)}</span></li>`))}</ul>` : ''}
  <h3>Memory <span class="count-muted">${p.memoryCount ?? p.memory.length}</span></h3>
  <form class="memsearch" id="memsearch" data-id="${p.id}" role="search"><label class="search"><span class="sr-only">Search ${p.callsign}’s memory</span><input type="search" name="q" placeholder="Search memory" autocomplete="off"></label></form>
  <div id="memout" aria-live="polite">${memList(p.memory, p.memoryCount ?? p.memory.length)}</div>
  <h3>Messages</h3>${p.messages.length ? html`<ol class="thread">${join(p.messages.slice(0, 15).map(m => html`<li class="msg"><p class="msg-meta"><b>${pName(m.from)}</b> → ${pName(m.to)} · ${m.kind} · ${when(m.at)}${m.mission ? html` · ${mlink(m.mission)}` : ''}</p><p class="msg-subject">${m.subject}</p><p class="msg-body">${short(m.body, 400)}</p></li>`))}</ol>` : empty('None.')}
  <div class="btns sticky-actions">${!top ? html`${OFFICER(p.rank) ? '' : html`<button type="button" class="btn" data-act="pp" data-id="${p.id}" data-op="promote">Promote</button>`}<button type="button" class="btn" data-act="pp" data-id="${p.id}" data-op="demote">Demote</button>` : ''}${!['SUPREME', 'CHIEF', 'COLONEL'].includes(p.rank) ? (p.status === 'inactive' ? html`<button type="button" class="btn" data-act="pp" data-id="${p.id}" data-op="activate">Reactivate</button>` : html`<button type="button" class="btn danger" data-act="pp" data-id="${p.id}" data-op="deactivate">Deactivate</button>`) : ''}<button type="button" class="btn" data-act="reassign" data-id="${p.id}">Reassign</button></div>`;
}
const memList = (items, total) => items.length ? html`<ul class="mem">${join(items.map(m => html`<li><p class="mem-meta mono">${m.kind} · ${m.scope}${m.mission ? ' · ' + m.mission : ''} · ${when(m.at)}</p><p>${m.text}</p></li>`))}</ul>${total > items.length ? html`<p class="muted small">Showing ${items.length} of ${total}. Search to find older entries.</p>` : ''}` : empty('No memories match. They build up as this member works.');
function reassignDrawer(p) {
  const sups = PPL.filter(s => s.id !== p.id && s.status !== 'inactive' && outranks(s.rank, p.rank) && !chainHas(s.id, p.id));
  return html`${drawerHead(`Reassign ${p.callsign}`, `${RANK_NAME[p.rank]} · currently ${dName(p.dept)}, reporting to ${pName(p.superior)}`)}
  <form id="reassign" class="form" data-id="${p.id}"><label>Department<select name="dept">${options(S.departments.map(d => [d.id, d.name]), p.dept)}</select></label>
  ${p.rank === 'SUPREME' ? '' : html`<label>Reports to<select name="superior">${options(sups.map(s => [s.id, `${s.callsign} (${RANK_NAME[s.rank]}, ${dName(s.dept)})`]), p.superior)}</select><small class="hint">Only members who outrank ${p.callsign} and are not in its own chain are listed.</small></label>`}
  <label>Model<select name="model">${options([['opus', 'opus'], ['sonnet', 'sonnet'], ['haiku', 'haiku']], p.model)}</select></label>
  <label>Reason (kept in its memory)<input name="reason" maxlength="300" placeholder="Optional"></label>
  <div class="btns"><button type="button" class="btn" data-act="person" data-id="${p.id}">Back</button><button class="btn primary" type="submit">Save changes</button></div></form>`;
}
const chainHas = (from, target) => { let s = PPL.find(x => x.id === from), n = 0; while (s && n++ < 50) { if (s.id === target) return true; s = PPL.find(x => x.id === s.superior); } return false; };
function recruitDrawer() {
  const sups = PPL.filter(p => ['COLONEL', 'MAJOR', 'CAPTAIN', 'LIEUTENANT'].includes(p.rank) && p.status !== 'inactive');
  return html`${drawerHead('Recruit an agent', 'New members join with their own instructions, permissions and memory.')}
  <form id="recruit" class="form"><label>Callsign<input name="callsign" required minlength="2" maxlength="20" pattern="[A-Za-z0-9\\-]+" placeholder="e.g. MERIDIAN" autocomplete="off"><small class="hint">Letters, digits and hyphens.</small></label>
  <label>Specialization<input name="specialization" required maxlength="80" placeholder="e.g. Accessibility engineering"></label>
  <div class="form-row"><label>Rank<select name="rank">${options([['SPECIALIST', 'Specialist'], ['PRIVATE', 'Junior agent'], ['LIEUTENANT', 'Lieutenant']], 'SPECIALIST')}</select></label><label>Department<select name="dept">${options(S.departments.map(d => [d.id, d.name]))}</select></label></div>
  <label>Reports to<select name="superior">${options(sups.map(p => [p.id, `${p.callsign} (${RANK_NAME[p.rank]}, ${dName(p.dept)})`]))}</select><small class="hint">A lieutenant must report to a captain or above.</small></label>
  <div class="form-row"><label>Permissions<select name="profile">${options(['intel', 'research', 'engineer', 'tester'].map(k => [k, PROFILE_NAME[k]]), 'intel')}</select></label><label>Model<select name="model">${options([['sonnet', 'sonnet'], ['haiku', 'haiku'], ['opus', 'opus']], 'sonnet')}</select></label></div>
  <label>Skills (comma separated)<input name="skills" maxlength="400" placeholder="WCAG, screen readers, focus management"></label>
  <label>Instructions<textarea name="instructions" rows="5" required minlength="10" maxlength="2000" placeholder="How this agent should work, what it must never do, what good output looks like."></textarea></label>
  <div class="btns"><button type="button" class="btn" data-act="close">Cancel</button><button class="btn primary" type="submit">Recruit</button></div></form>`;
}

// ---------- Intelligence ----------
async function intel() {
  const d = await api('GET', '/api/intel'); const open_ = d.proposals.filter(p => p.status === 'proposed');
  const know = UI.knowQ ? await api('GET', '/api/knowledge?q=' + encodeURIComponent(UI.knowQ)) : { items: d.knowledge, total: d.knowledge.length, matches: d.knowledge.length };
  const projOpts = options(S.projects.map(p => [p.id, p.name]));
  return html`${head('Intelligence archive', 'Findings need evidence. Engineering scores each one by value per effort, and the best become missions.')}
  ${section('Order an operation', html`<form id="opsform" class="form ops-form">${S.projects.length ? html`<label>Project<select name="project">${projOpts}</select></label><label class="grow">Research question (optional)<input name="question" maxlength="500" placeholder="e.g. How could the tutor ground its answers in uploaded notes?"></label>` : html`<p class="muted">Register a project to run reconnaissance or research on it.</p>`}
   <div class="btns">${S.projects.length ? html`<button type="submit" class="btn" data-op="recon" ${S.org.halted ? raw('disabled') : ''}>Reconnaissance now</button><button type="submit" class="btn" data-op="research" ${S.org.halted ? raw('disabled') : ''}>Research now</button>` : ''}<button type="submit" class="btn" data-op="briefing" ${S.org.halted ? raw('disabled') : ''}>Daily briefing</button><button type="submit" class="btn" data-op="review" ${S.org.halted ? raw('disabled') : ''}>Strategic review</button><button type="submit" class="btn" data-op="tests" ${S.org.halted ? raw('disabled') : ''}>Check project tests</button></div></form><p class="muted small">Operations run in the background; results arrive as reports, proposals and briefings in the terminal.</p>`, { id: 'h-opsf' })}
  ${section('Improvement backlog', open_.length ? join(open_.map(proposalRow)) : empty('Empty. Reconnaissance fills it.'), { count: `${open_.length} open`, id: 'h-backlog' })}
  ${section('Reports', d.reports.length ? join(d.reports.slice(0, 30).map(reportRow)) : empty('None yet.'), { count: d.reports.length, id: 'h-reports' })}
  <div class="cols">${section('Shared intelligence', d.shared.length ? html`<ul class="rows">${join(d.shared.slice(0, 40).map(i => html`<li class="row">${pill(i.org, i.org === 'council' ? 'info' : '')}<span class="row-main">${i.title}</span><span class="muted small">${when(i.at)}</span></li>`))}</ul>` : empty('Nothing shared yet.'), { id: 'h-shared', count: d.shared.length })}
  ${section('Organizational knowledge', html`<form id="knowform" role="search" class="memsearch"><label class="search"><span class="sr-only">Search organizational knowledge</span><input type="search" name="q" data-focus="knowq" value="${UI.knowQ}" placeholder="Search knowledge" autocomplete="off"></label></form>${know.items.length ? html`<ul class="mem">${join(know.items.map(m => html`<li><p class="mem-meta mono">${pName(m.owner)} · ${m.kind} · ${when(m.at)}</p><p>${m.text}</p></li>`))}</ul>` : empty(UI.knowQ ? 'Nothing matches.' : 'Builds up as the organization works.')}`, { id: 'h-know', count: UI.knowQ ? `${know.matches} match` : know.total })}</div>
  ${section('Resolved and rejected', d.proposals.filter(p => p.status !== 'proposed').length ? join(d.proposals.filter(p => p.status !== 'proposed').slice(0, 30).map(proposalRow)) : empty('None.'), { id: 'h-resolved' })}`;
}
// ---------- Liaison ----------
async function liaison() {
  const d = await api('GET', '/api/liaison');
  return html`${head('Council liaison', html`Sentinel and the Agent Council are independent. Liaison officer ${who('LIAISON')} exchanges structured requests; neither side can order the other or edit its records.`)}
  <div class="stats compact">${join([[d.counts.outbound, 'requests to the council'], [d.counts.inbound, 'from the council'], [d.counts.open, 'in progress'], [d.counts.joint, 'joint missions'], [d.inbox, 'unprocessed inbox']].map(([v, l]) => html`<div class="stat"><b class="mono">${v}</b><span>${l}</span></div>`))}</div>
  ${section('Ask the Agent Council', html`<form id="creq" class="form row3"><label class="grow">Topic<input name="topic" required minlength="5" maxlength="1000" placeholder="e.g. How should Margin’s tutor ground answers in uploaded notes?"></label><label>Project<select name="project" ${S.projects.length ? '' : raw('disabled')}>${options(S.projects.map(p => [p.id, p.name]))}</select></label><label>Mode<select name="mode">${options([['brainstorm', 'Brainstorm (3 agents, fast)'], ['quick', 'Quick plan'], ['audit', 'Audit (adversarial review)'], ['deep', 'Full deliberation']], 'quick')}</select></label><button class="btn primary" type="submit" ${S.projects.length && !S.org.halted ? '' : raw('disabled')}>Send request</button></form><p class="muted small">${S.projects.length ? html`Runs a council session in the project with Claude Code. Its records stay in the project’s <code>.claude/council/sessions</code>; Sentinel only reads them. Shared folder: <code>${d.shared}</code>.` : html`<a href="#projects">Register a project</a> first.`}</p>`, { id: 'h-creq' })}
  ${section('Requests', d.requests.length ? join(d.requests.map(r => html`<details class="rep" data-key="req-${r.id}"><summary><span class="mono muted">${r.id}</span> <span class="rep-title">${r.from === 'sentinel' ? 'Sentinel → Council' : 'Council → Sentinel'}: ${short(r.topic, 110)}</span> ${reqPill(r)}${r.joint ? pill('joint ' + r.joint, 'info') : ''}</summary>
   <dl class="kv"><dt>Type</dt><dd>${r.type}${r.mode ? ' · ' + r.mode : ''}</dd><dt>Project</dt><dd>${r.project || '–'}</dd><dt>Sent</dt><dd>${when(r.at)}</dd>${r.mission ? html`<dt>Mission</dt><dd>${mlink(r.mission)}</dd>` : ''}${r.responsibilities ? html`<dt>Council does</dt><dd>${r.responsibilities.council}</dd><dt>Sentinel does</dt><dd>${r.responsibilities.sentinel}</dd>` : ''}${r.decision ? html`<dt>Decision</dt><dd>${r.decision.decision}: ${r.decision.reason}</dd>` : ''}${r.response ? html`<dt>Response</dt><dd><div class="md">${md(String(r.response.summary || '').slice(0, 3000))}</div>${r.response.session ? html`<small class="muted mono">${r.response.session}</small>` : ''}</dd>` : ''}${r.review ? html`<dt>Independent review</dt><dd>${r.review.verdict}: ${r.review.body}</dd>` : ''}${r.error ? html`<dt>Error</dt><dd class="badtext">${r.error}</dd>` : ''}</dl>
   <ol class="hist">${join((r.history || []).map(h => html`<li><small class="muted">${stamp(h.at)} · ${h.who}</small><span>${h.note}</span></li>`))}</ol></details>`)) : empty('No requests yet.'), { count: d.requests.length, id: 'h-reqs' })}
  <div class="cols">${section('Work claims', html`<p class="muted small">Each organization registers what it’s working on. Sentinel waits instead of colliding with council work on the same files.</p>${d.claims.length ? html`<ul class="rows">${join(d.claims.map(c => html`<li class="row">${pill(c.org, c.org === 'council' ? 'info' : '')}<span class="row-main">${c.mission || ''}: ${c.objective || ''}</span><span class="muted small mono">${(c.files || []).slice(0, 4).join(', ')}</span></li>`))}</ul>` : empty('No active claims.')}`, { id: 'h-claims', count: d.claims.length })}
  ${section('Liaison traffic', d.messages.length ? html`<ol class="thread">${join(d.messages.slice(0, 12).map(m => html`<li class="msg"><p class="msg-meta"><b>${pName(m.from)}</b> → ${pName(m.to)} · ${m.kind} · ${when(m.at)}</p><p class="msg-subject">${m.subject}</p><p class="msg-body">${short(m.body, 300)}</p></li>`))}</ol>` : empty('No liaison messages yet.'), { id: 'h-ltraffic' })}</div>`;
}
// ---------- Projects ----------
function projects() {
  return html`${head('Projects', 'The shared registry. Neither organization owns it; both can work on any project here.')}
  ${section('Register a project', html`<form id="preg" class="form"><label>Folder (a git repository)<input name="path" required maxlength="1024" placeholder="/Users/you/code/margin" autocomplete="off"></label><div class="form-row"><label>Name<input name="name" maxlength="60" placeholder="Defaults to the folder name"></label><label>Test command<input name="testCommand" maxlength="300" placeholder="npm test"></label></div><label>Objective<input name="objective" maxlength="500" placeholder="What this project is for"></label><label class="check"><input type="checkbox" name="watch" checked> Watch for new commits and run the tests</label><label class="check"><input type="checkbox" name="autonomy" checked> Include in scheduled reconnaissance</label><div class="btns"><button class="btn primary" type="submit">Register</button></div></form><p class="muted small">Without a test command, work can’t be verified automatically and every merge will say so.</p>`, { id: 'h-preg' })}
  ${S.projects.length ? join(S.projects.map(p => html`<section class="panel" aria-labelledby="pj-${p.id}"><div class="panel-head"><h2 id="pj-${p.id}">${p.name} <span class="count-muted mono">${p.id}</span></h2><div class="btns"><button type="button" class="btn small" data-act="precon" data-id="${p.id}" ${S.org.halted ? raw('disabled') : ''}>Reconnaissance</button><button type="button" class="btn small ghost danger" data-act="parchive" data-id="${p.id}">Archive</button></div></div>
   <dl class="kv"><dt>Path</dt><dd><code>${p.path}</code></dd><dt>Tests</dt><dd>${p.testCommand ? html`<code>${p.testCommand}</code>` : html`<span class="warntext">none registered</span>`}${p.lastTests ? html` · last run ${p.lastTests.ok ? pill('passed', 'good') : pill('failed', 'bad')} ${when(p.lastTests.at)}` : ''}</dd><dt>Objective</dt><dd>${p.objective || '–'}</dd><dt>Organizations</dt><dd>${(p.organizations || []).join(', ')}</dd><dt>Last reconnaissance</dt><dd>${when(p.lastRecon)}</dd><dt>Watching commits</dt><dd>${p.watch ? 'yes' : 'no'}</dd><dt>Scheduled recon</dt><dd>${p.autonomy ? 'yes' : 'no'}</dd><dt>Missions</dt><dd>${S.missions.active.filter(m => m.project === p.id).length} active</dd></dl>
   <details class="edit" data-key="pedit-${p.id}"><summary>Edit settings</summary><form class="form pedit" id="pedit-${p.id}" data-id="${p.id}"><div class="form-row"><label>Name<input name="name" required maxlength="60" value="${p.name}"></label><label>Test command<input name="testCommand" maxlength="300" value="${p.testCommand || ''}"></label></div><div class="form-row"><label>Objective<input name="objective" maxlength="500" value="${p.objective || ''}"></label><label>Base branch<input name="baseBranch" maxlength="100" value="${p.baseBranch || ''}" placeholder="Detected automatically"></label></div><label class="check"><input type="checkbox" name="watch" ${p.watch ? raw('checked') : ''}> Watch for new commits</label><label class="check"><input type="checkbox" name="autonomy" ${p.autonomy ? raw('checked') : ''}> Include in scheduled reconnaissance</label><div class="btns"><button class="btn primary" type="submit">Save</button></div></form></details></section>`)) : html`<section class="panel">${empty('No projects registered yet.')}</section>`}`;
}
async function approvals() {
  const a = await api('GET', '/api/approvals'); const w = a.filter(x => x.status === 'pending'), dn = a.filter(x => x.status !== 'pending');
  return html`${head('Approvals', 'You are the final authority. Merges, rollbacks and high-risk work wait here. Agents can never push, deploy or delete on their own.')}
  ${section('Waiting', w.length ? join(w.map(approvalRow)) : empty('Nothing waiting.'), { count: w.length, id: 'h-wait' })}
  ${section('Decided', dn.length ? html`<ul class="rows">${join(dn.slice(0, 80).map(x => html`<li class="row"><span class="mono muted">${x.id}</span><span class="row-main">${x.action}: ${x.detail}${x.note ? html` <span class="muted">· note: ${x.note}</span>` : ''}</span>${x.mission ? mlink(x.mission) : ''}${pill(x.status, x.status === 'approved' ? 'good' : 'bad')}<span class="muted small">${when(x.decidedAt || x.at)}</span></li>`))}</ul>` : empty('None.'), { count: dn.length, id: 'h-decided' })}`;
}
async function audit() {
  const a = await api('GET', '/api/audit?limit=600'); const q = UI.auditQ.trim().toLowerCase();
  const rows = a.entries.filter(e => !q || `${e.actor} ${pName(e.actor)} ${e.action} ${JSON.stringify(e.detail)}`.toLowerCase().includes(q));
  return html`${head('Audit log', html`Every action, append-only and hash-chained. Integrity: ${a.integrity.ok ? html`<b class="goodtext">intact</b> (${a.integrity.entries} entries)` : html`<b class="badtext">BROKEN at entry ${a.integrity.at}</b>`}.`)}
  <section class="panel" aria-labelledby="h-audit"><div class="panel-head"><h2 id="h-audit">Entries <span class="count-muted">${rows.length === a.entries.length ? `latest ${a.entries.length}` : `${rows.length} of ${a.entries.length}`}</span></h2><form id="auditf" role="search"><label class="search"><span class="sr-only">Filter audit entries</span><input type="search" name="q" data-focus="auditq" value="${UI.auditQ}" placeholder="Filter by actor, action, detail" autocomplete="off"></label></form></div>
  ${rows.length ? html`<div class="table-wrap"><table class="t audit"><caption class="sr-only">Audit entries, newest first</caption><thead><tr><th scope="col">Time</th><th scope="col">Actor</th><th scope="col">Action</th><th scope="col">Detail</th></tr></thead><tbody>${join(rows.map(e => html`<tr><td class="small mono nowrap">${stamp(e.at)}</td><td>${pName(e.actor)}</td><td><code>${e.action}</code></td><td class="small detail">${short(JSON.stringify(e.detail), 220)}</td></tr>`))}</tbody></table></div>` : empty('No entries match.')}</section>`;
}
async function settings() {
  const c = await api('GET', '/api/config'); const sc = c.schedule || {};
  const f = (k, l, extra = '') => html`<label>${l}<input name="${k}" type="number" inputmode="numeric" value="${c[k] ?? sc[k] ?? ''}" ${raw(extra)}></label>`;
  const day = n => ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][n] || '–';
  return html`${head('Settings', 'Autonomy and resource limits. Every change is written to the audit log.')}
  ${section('Autonomy and limits', html`<form id="cfg" class="form"><label>Autonomy<select name="autonomy">${options([['manual', 'Manual: findings wait for you'], ['assisted', 'Assisted: best low-risk findings run automatically'], ['full', 'Full: all accepted findings below high risk run']], c.autonomy)}</select></label>
  <label class="check"><input type="checkbox" name="autonomous" ${c.autonomous !== false ? raw('checked') : ''}> Scheduled operations (daily reconnaissance and briefing, weekly research and review, commit watching)</label>
  <div class="form-row">${f('dailyBudgetUsd', 'Daily budget, USD (0 = no limit)', 'min="0" max="500" step="0.5"')}${f('maxAgents', 'Agents running at once', 'min="1" max="8" step="1"')}</div>
  <div class="form-row">${f('maxMissions', 'Missions in progress at once', 'min="1" max="6" step="1"')}${f('maxAutoMissionsPerDay', 'Missions started automatically per day', 'min="0" max="20" step="1"')}</div>
  <div class="form-row">${f('reconHour', 'Daily reconnaissance hour (0–23)', 'min="0" max="23" step="1"')}${f('briefingHour', 'Daily briefing hour (0–23)', 'min="0" max="23" step="1"')}</div>
  ${f('agentTimeoutMin', 'Engineer time limit per task, minutes', 'min="2" max="120" step="1"')}
  <label class="check"><input type="checkbox" name="jointReview" ${c.jointReview !== false ? raw('checked') : ''}> Ask the Agent Council to review completed joint missions independently</label><div class="btns"><button class="btn primary" type="submit">Save settings</button></div></form>`, { id: 'h-cfg' })}
  <div class="cols">${section('Schedule in effect', html`<dl class="kv"><dt>Scheduled operations</dt><dd>${sc.enabled ? 'on' : 'off'}</dd><dt>Reconnaissance</dt><dd>daily at ${sc.reconHour}:00</dd><dt>Briefing</dt><dd>daily at ${sc.briefingHour}:00</dd><dt>Research</dt><dd>weekly, ${day(sc.researchWeekday)}</dd><dt>Strategic review</dt><dd>weekly, ${day(sc.reviewWeekday)} at ${sc.reviewHour}:00</dd><dt>Commit watch</dt><dd>every ${sc.testWatchMin} min</dd></dl>`, { id: 'h-sched' })}
  ${section('Emergency stop', html`<p>${S.org.halted ? 'Operations are halted. No agent can run.' : 'Stops every running agent at once and pauses all operations until you resume.'}</p>${S.org.halted ? html`<button type="button" class="btn primary" data-act="resume">Resume operations</button>` : html`<button type="button" class="btn danger" data-act="halt">Emergency stop</button>`}`, { id: 'h-stop' })}</div>`;
}

// ---------- drawer and dialogs ----------
let opener = null;
function openDrawer(state, markup) {
  const d = $('#drawer'); UI.drawer = state; $('#drawerBox').innerHTML = fmt(markup);
  if (!d.open) { opener = document.activeElement; d.showModal(); }
  $('#drawerBox').scrollTop = 0; ($('#drawerTitle') || d).focus({ preventScroll: true });
}
async function showDrawer(state) {
  try {
    const markup = state.kind === 'mission' ? await missionDrawer(state.id) : state.kind === 'person' ? await personDrawer(state.id) : state.kind === 'recruit' ? recruitDrawer() : state.kind === 'reassign' ? reassignDrawer(PPL.find(p => p.id === state.id)) : '';
    openDrawer(state, markup);
  } catch (e) { toast(e.message, true); }
}
async function refreshDrawer() {
  const st = UI.drawer; if (!st || !['mission', 'person'].includes(st.kind)) return;
  const box = $('#drawerBox'); if (box.contains(document.activeElement) && document.activeElement.matches('input, textarea, select')) return;
  try {
    const markup = fmt(st.kind === 'mission' ? await missionDrawer(st.id) : await personDrawer(st.id));
    if (UI.drawer !== st) return;
    const y = box.scrollTop; const open = new Set($$('details[data-key][open]', box).map(d => d.dataset.key)); const memq = $('#memsearch input')?.value;
    const fa = document.activeElement; const fkey = fa && box.contains(fa) ? (fa.dataset.act || '') + '|' + (fa.dataset.id || '') + '|' + (fa.dataset.op || '') : null;
    box.innerHTML = markup; box.scrollTop = y;
    for (const d of $$('details[data-key]', box)) if (open.has(d.dataset.key)) d.open = true;
    if (memq) { $('#memsearch input').value = memq; memSearch(); }
    if (fkey) { const el = $$('[data-act]', box).find(e => (e.dataset.act || '') + '|' + (e.dataset.id || '') + '|' + (e.dataset.op || '') === fkey) || $('#drawerTitle'); el?.focus({ preventScroll: true }); }
  } catch { }
}
function closeDrawer() { const d = $('#drawer'); if (d.open) d.close(); }
$('#drawer').addEventListener('close', () => { UI.drawer = null; $('#drawerBox').innerHTML = ''; if (opener && document.contains(opener)) opener.focus({ preventScroll: true }); opener = null; });
$('#drawer').addEventListener('click', e => { if (e.target === $('#drawer')) closeDrawer(); }); // backdrop click

// In-app confirmation (replaces confirm()/prompt()). Resolves to null when cancelled, else { note }.
function ask({ title, body, confirm = 'Confirm', danger = false, note = null }) {
  return new Promise(resolve => {
    const m = $('#modal'); const prev = document.activeElement;
    $('#modalBox').innerHTML = fmt(html`<h2 id="modalTitle">${title}</h2><div class="modal-body">${body}</div>${note ? html`<label class="modal-note">${note}<textarea name="note" rows="2" maxlength="500"></textarea></label>` : ''}<div class="btns modal-actions"><button type="submit" class="btn" value="cancel">Cancel</button><button type="submit" class="btn ${danger ? 'danger solid' : 'primary'}" value="ok" id="modalOk">${confirm}</button></div>`);
    const done = () => { m.removeEventListener('close', done); const ok = m.returnValue === 'ok'; const v = $('#modalBox [name=note]')?.value || ''; if (prev && document.contains(prev)) prev.focus({ preventScroll: true }); resolve(ok ? { note: v.trim() } : null); };
    m.returnValue = ''; m.addEventListener('close', done); m.showModal(); ($('#modalBox [name=note]') || $('#modalOk')).focus();
  });
}
function openSheet() { const s = $('#navsheet'); $('#sheetBox').innerHTML = fmt(sheet()); if (!s.open) s.showModal(); $('#sheetBox a[aria-current]')?.focus(); }
$('#navsheet').addEventListener('click', e => { if (e.target === $('#navsheet') || e.target.closest('a')) $('#navsheet').close(); });

// ---------- actions ----------
const busy = async (b, f) => { if (b.disabled) return; b.disabled = true; b.setAttribute('aria-busy', 'true'); try { await f(); } finally { if (document.contains(b)) { b.disabled = false; b.removeAttribute('aria-busy'); } } };
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-act]'); if (!b) return; const id = b.dataset.id; const act = b.dataset.act;
  try {
    switch (act) {
      case 'close': closeDrawer(); break;
      case 'close-sheet': $('#navsheet').close(); break;
      case 'menu': openSheet(); break;
      case 'rerender': render({ focus: true }); break;
      case 'person': await showDrawer({ kind: 'person', id }); break;
      case 'mission': await showDrawer({ kind: 'mission', id }); break;
      case 'recruit': await showDrawer({ kind: 'recruit', form: true }); break;
      case 'reassign': await showDrawer({ kind: 'reassign', id, form: true }); break;
      case 'halt': if (await ask({ title: 'Emergency stop', body: html`<p>Stop every running agent now and pause all operations? Missions keep their progress and continue when you resume.</p>`, confirm: 'Stop everything', danger: true })) await busy(b, async () => { await api('POST', '/api/halt'); toast('All operations halted'); await render(); }); break;
      case 'resume': await busy(b, async () => { await api('POST', '/api/resume'); toast('Operations resumed'); await render(); }); break;
      case 'ex': { const t = $('#orderin'); if (t && !t.disabled) { t.value = b.textContent; t.dataset.dirty = '1'; t.focus(); } break; }
      case 'report': await busy(b, showReport); break;
      case 'goto-report': UI.autoReport = true; if (view === 'command') { UI.autoReport = false; await showReport(); } else location.hash = '#command'; break;
      case 'approve': case 'deny': {
        const a = S.approvals.find(x => x.id === id) || (await api('GET', '/api/approvals')).find(x => x.id === id);
        const r = await ask({ title: `${act === 'approve' ? 'Approve' : 'Deny'} ${a ? a.action : ''} ${id}`, body: html`<p>${a ? a.detail : ''}</p>${act === 'approve' && a?.action === 'merge' ? html`<p class="muted">The branch is merged into the project’s base branch on your machine. Nothing is pushed.</p>` : ''}`, confirm: act === 'approve' ? 'Approve' : 'Deny', danger: act === 'deny', note: 'Note for the record (optional)' });
        if (r) await busy(b, async () => { const out = await api('POST', '/api/approvals/' + encodeURIComponent(id), { approve: act === 'approve', note: r.note }); toast(`${out.approval.id} ${out.approval.status}`); await render(); });
        break;
      }
      case 'pacc': await busy(b, async () => { const m = await api('POST', `/api/proposals/${encodeURIComponent(id)}/accept`); toast(`Mission ${m.id} created`); await render(); }); break;
      case 'prej': if (await ask({ title: `Reject ${id}?`, body: html`<p>The finding is archived as rejected and won’t be proposed again.</p>`, confirm: 'Reject', danger: true })) await busy(b, async () => { await api('POST', `/api/proposals/${encodeURIComponent(id)}/reject`); toast(`${id} rejected`); await render(); }); break;
      case 'mcancel': {
        const r = await ask({ title: `Cancel ${id}?`, body: html`<p>The mission stops and its work claim is released. You can retry it later.</p>`, confirm: 'Cancel mission', danger: true, note: 'Reason (optional)' });
        if (r) await busy(b, async () => { await api('POST', `/api/missions/${encodeURIComponent(id)}/cancel`, { reason: r.note }); toast(`${id} cancelled`); await render(); });
        break;
      }
      case 'mretry': await busy(b, async () => { await api('POST', `/api/missions/${encodeURIComponent(id)}/retry`); toast(`${id} back in progress`); await render(); }); break;
      case 'mrollback': if (await ask({ title: `Roll back ${id}?`, body: html`<p>This asks for a revert of the merge. The revert itself waits in Approvals for your decision.</p>`, confirm: 'Request rollback' })) await busy(b, async () => { const a = await api('POST', `/api/missions/${encodeURIComponent(id)}/rollback`); toast(`Rollback needs your approval: ${a.id}`); await render(); }); break;
      case 'pp': {
        const op = b.dataset.op; const p = PPL.find(x => x.id === id);
        const risky = { deactivate: 'It stops receiving work. Its memory and record are kept.', demote: 'Its authority and the work it is given change with its rank.' }[op];
        if (risky && !await ask({ title: `${cap(op)} ${p ? p.callsign : id}?`, body: html`<p>${risky}</p>`, confirm: cap(op), danger: op === 'deactivate' })) break;
        await busy(b, async () => { const r = await api('POST', `/api/personnel/${encodeURIComponent(id)}/${op}`, {}); toast(`${r.callsign}: now ${RANK_NAME[r.rank]}, ${r.status}`); await render(); await showDrawer({ kind: 'person', id }); });
        break;
      }
      case 'otoggle': { UI.orgOpen.has(id) ? UI.orgOpen.delete(id) : UI.orgOpen.add(id); await render(); $(`[data-act="otoggle"][data-id="${CSS.escape(id)}"]`)?.focus(); break; }
      case 'oexpand': UI.orgOpen = new Set(PPL.map(p => p.id)); await render(); break;
      case 'ocollapse': UI.orgOpen = new Set(PPL.filter(p => p.rank === 'SUPREME').map(p => p.id)); await render(); break;
      case 'orgmode': UI.orgMode = id; await render(); $(`[data-act="orgmode"][data-id="${CSS.escape(id)}"]`)?.focus(); break;
      case 'opstab': UI.opsTab = id; await render(); $(`[data-act="opstab"][data-id="${CSS.escape(id)}"]`)?.focus(); break;
      case 'precon': await busy(b, async () => { await api('POST', '/api/ops/recon', { project: id }); toast('Reconnaissance started. Findings will appear in the Intelligence archive.'); }); break;
      case 'parchive': { const p = S.projects.find(x => x.id === id); if (await ask({ title: `Archive ${p ? p.name : id}?`, body: html`<p>Sentinel stops working on it and it leaves the registry list. The folder and its history are untouched.</p>`, confirm: 'Archive', danger: true })) await busy(b, async () => { await api('POST', `/api/projects/${encodeURIComponent(id)}`, { status: 'archived' }); toast(`${p ? p.name : id} archived`); await render(); }); break; }
    }
  } catch (err) { toast(err.message, true); }
});
document.addEventListener('input', e => {
  const el = e.target; if (!el.matches('input, textarea, select')) return; el.dataset.dirty = '1';
  if (el.id === 'orgq') { UI.orgQuery = el.value; liveFilter(); }
  if (el.form?.id === 'barfilter') { UI[{ q: 'barracksQ', dept: 'barracksDept', status: 'barracksStatus' }[el.name]] = el.value; delete el.dataset.dirty; liveFilter(); }
  if (el.form?.id === 'auditf') { UI.auditQ = el.value; delete el.dataset.dirty; liveFilter(); }
  if (el.form?.id === 'knowform') { UI.knowQ = el.value.trim(); delete el.dataset.dirty; liveFilterSlow(); }
  if (el.form?.id === 'memsearch') memSearch();
});
const liveFilter = debounce(() => render(), 160); const liveFilterSlow = debounce(() => render(), 300);
const memSearch = debounce(async () => {
  const f = $('#memsearch'); if (!f) return; const q = f.q.value.trim();
  try { const r = await api('GET', `/api/personnel/${encodeURIComponent(f.dataset.id)}/memory?q=${encodeURIComponent(q)}&limit=60`); $('#memout').innerHTML = fmt(html`${q ? html`<p class="muted small">${plural(r.matches, 'match', 'matches')} in ${r.total}</p>` : ''}${memList(r.items, q ? r.items.length : r.total)}`); } catch (e) { $('#memout').innerHTML = fmt(html`<p class="badtext">${e.message}</p>`); }
}, 220);
document.addEventListener('keydown', e => {
  // Escape closes the top-most layer, even from a search field (which would otherwise only clear itself)
  if (e.key === 'Escape' && !$('#modal').open && ($('#drawer').open || $('#navsheet').open)) { e.preventDefault(); if ($('#navsheet').open) $('#navsheet').close(); else closeDrawer(); return; }
  if (e.target.id === 'orderin' && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); sendOrder(); }
});
document.addEventListener('submit', async e => {
  const f = e.target; if (f.method === 'dialog') return; e.preventDefault();
  const d = Object.fromEntries(new FormData(f)); const btn = e.submitter || f.querySelector('[type=submit]');
  const clean = () => { for (const el of $$('[data-dirty]', f)) delete el.dataset.dirty; };
  try {
    await busy(btn || f, async () => {
      if (f.id === 'orderform') return sendOrder();
      if (['barfilter', 'auditf', 'knowform', 'memsearch'].includes(f.id)) return;
      if (f.id === 'recruit') { d.skills = (d.skills || '').split(',').map(s => s.trim()).filter(Boolean); const p = await api('POST', '/api/personnel', d); clean(); toast(`${p.callsign} recruited`); await render(); await showDrawer({ kind: 'person', id: p.id }); }
      if (f.id === 'reassign') { const id = f.dataset.id; const p = PPL.find(x => x.id === id); const body = { reason: d.reason }; if (d.dept !== p.dept) body.dept = d.dept; if (d.superior && d.superior !== p.superior) body.superior = d.superior; if (d.model !== p.model) body.model = d.model; if (!body.dept && !body.superior && !body.model) { toast('Nothing changed', true); return; } const r = await api('POST', `/api/personnel/${encodeURIComponent(id)}/reassign`, body); toast(`${r.callsign} reassigned`); await render(); await showDrawer({ kind: 'person', id }); }
      if (f.id === 'preg') { const body = { path: d.path, testCommand: d.testCommand, objective: d.objective, watch: f.watch.checked, autonomy: f.autonomy.checked }; if (d.name) body.name = d.name; const p = await api('POST', '/api/projects', body); clean(); f.reset(); toast(`${p.name} registered`); await render(); }
      if (f.classList.contains('pedit')) { const id = f.dataset.id; await api('POST', `/api/projects/${encodeURIComponent(id)}`, { name: d.name, testCommand: d.testCommand, objective: d.objective, baseBranch: d.baseBranch, watch: f.watch.checked, autonomy: f.autonomy.checked }); clean(); toast('Project saved'); await render(); }
      if (f.id === 'creq') { const r = await api('POST', '/api/liaison/request', d); clean(); f.reset(); toast(`Request ${r.id} sent to the Agent Council`); await render(); }
      if (f.id === 'opsform') { const op = btn?.dataset.op; if (!op) return; await api('POST', '/api/ops/' + op, ['recon', 'research'].includes(op) ? { project: d.project, ...(op === 'research' && d.question ? { question: d.question } : {}) } : {}); clean(); toast(`${{ recon: 'Reconnaissance', research: 'Research', briefing: 'Briefing', review: 'Strategic review', tests: 'Test check' }[op]} started. Results will appear when the officers report back.`); }
      if (f.id === 'cfg') { const n = k => d[k] === '' || d[k] == null ? undefined : Number(d[k]); const body = { autonomy: d.autonomy, autonomous: f.autonomous.checked, jointReview: f.jointReview.checked }; for (const k of ['dailyBudgetUsd', 'maxAgents', 'maxMissions', 'maxAutoMissionsPerDay', 'reconHour', 'briefingHour', 'agentTimeoutMin']) if (n(k) !== undefined) body[k] = n(k); await api('POST', '/api/config', body); clean(); toast('Settings saved'); await render(); }
    });
  } catch (err) { toast(err.message, true); }
});
addEventListener('hashchange', () => { const v = viewFromHash(); if (v === view && loaded) return; view = v; if ($('#navsheet').open) $('#navsheet').close(); closeDrawer(); render({ focus: true }); });

// ---------- live updates from the server ----------
let es = null, rt = null, hellos = 0;
const RELEVANT = { hq: null, command: ['messages', 'orders', 'meta', 'missions', 'runs', 'personnel'], ops: ['missions'], org: ['personnel', 'departments'], officers: ['personnel', 'missions'], barracks: ['personnel'], intel: ['proposals', 'reports', 'memory', 'intel', 'projects'], liaison: ['requests', 'claims', 'messages', 'intel'], projects: ['projects', 'missions'], approvals: ['approvals'], audit: ['audit'], settings: ['config', 'meta'] };
const SHELL = ['approvals', 'meta', 'config', 'runs'];
function connect() {
  es = new EventSource('/api/events');
  es.onopen = () => { if (live !== 'live') { live = 'live'; if (S) nav(); } };
  es.onerror = () => { live = 'reconnecting'; if (S) nav(); };
  es.onmessage = ev => {
    let d; try { d = JSON.parse(ev.data); } catch { return; }
    if (d.type === 'hello') { if (hellos++ && loaded) render(); return; }
    if (d.type === 'order') { if (d.order?.status === 'failed') toast(`Order ${d.order.id} failed: ${d.order.error}`, true); if (view === 'command') schedule(150); return; }
    if (d.type === 'change') { const rel = RELEVANT[view]; const cols = d.collections || []; if (!rel || cols.some(c => rel.includes(c) || SHELL.includes(c)) || (UI.drawer && cols.some(c => ['missions', 'messages', 'runs', 'personnel', 'memory', 'approvals'].includes(c)))) schedule(view === 'command' ? 250 : 500); }
  };
}
function schedule(ms) { clearTimeout(rt); rt = setTimeout(() => render(), ms); }
// relative times and elapsed counters tick from real timestamps
setInterval(() => { for (const el of $$('[data-since]')) el.textContent = elapsed(+el.dataset.since); }, 1000);
setInterval(() => { for (const el of $$('time[data-t]')) el.textContent = ago(+el.dataset.t); }, 30000);
render({ focus: false }).then(connect).then(() => session()).then(() => { if (SIGNED === false) toast('View only: to approve or change settings, open the link `sentinel start` printed this time.', true); }).catch(() => { });
