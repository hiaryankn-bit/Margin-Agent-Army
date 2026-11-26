// Sentinel HQ. Every view is rendered from the server's real state; nothing here is simulated.
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ago = t => { if (!t) return '–'; const s = (Date.now() - t) / 1000; return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86400)} d ago`; };
const money = v => '$' + (+v || 0).toFixed(2);
async function api(method, url, body) { const r = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `Error ${r.status}`); return j; }
function toast(t, bad) { const d = document.createElement('div'); d.className = 'toast' + (bad ? ' bad' : ''); d.textContent = t; $('#toasts').append(d); setTimeout(() => d.remove(), 4200); }
const STAGES = ['reconnaissance', 'investigation', 'evaluation', 'planning', 'delegation', 'execution', 'testing', 'review', 'complete'];
const VIEWS = [['hq', 'Headquarters'], ['command', 'Command terminal'], ['ops', 'Operations'], ['org', 'Organization'], ['officers', "Officers' quarters"], ['barracks', 'Agent barracks'], ['intel', 'Intelligence'], ['liaison', 'Council liaison'], ['projects', 'Projects'], ['approvals', 'Approvals'], ['audit', 'Audit log'], ['settings', 'Settings']];
let view = location.hash.slice(1) || 'hq', S = null, PPL = [], drawer = null;
const pName = id => { const p = PPL.find(x => x.id === id); return p ? p.callsign : id === 'USER' ? 'You' : id || '–'; };
const pill = (t, cls = '') => `<span class="pill ${cls}">${esc(t)}</span>`;
const statusPill = m => m.status === 'complete' ? pill(m.verified ? 'verified' : 'done, unverified', m.verified ? 'good' : 'warn') : m.status === 'active' ? pill(m.waiting ? 'waiting: ' + m.waiting : m.stage, m.waiting ? 'warn' : 'info') : pill(m.status, m.status === 'failed' ? 'bad' : '');
const who = id => id ? `<button class="who" data-act="person" data-id="${esc(id)}">${esc(pName(id))}</button>` : '–';

function nav() {
  $('#navlinks').innerHTML = VIEWS.map(([k, l]) => `<a href="#${k}" class="${view === k ? 'on' : ''}">${l}${k === 'approvals' && S && S.approvals.length ? ` <span class="count">${S.approvals.length}</span>` : ''}</a>`).join('');
  $('#navfoot').innerHTML = S ? `<div class="status ${S.org.halted ? 'halted' : ''}"><i></i>${S.org.halted ? 'Halted' : 'Operational'}</div><div class="spend">${money(S.org.spentToday)} of ${money(S.org.budget)} today</div>${S.org.halted ? `<button class="btn" data-act="resume">Resume operations</button>` : `<button class="btn danger" data-act="halt">Emergency stop</button>`}` : '';
}
async function render() {
  try { S = await api('GET', '/api/state'); PPL = await api('GET', '/api/personnel'); } catch (e) { $('#main').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  nav(); const fn = { hq, command, ops, org, officers, barracks, intel, liaison, projects, approvals, audit, settings }[view] || hq;
  const y = scrollY; $('#main').innerHTML = await fn(); scrollTo(0, y); after();
}
function after() { const t = $('#orderin'); if (t && !t.dataset.b) { t.dataset.b = 1; t.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) sendOrder(); }); } const log = $('#termlog'); if (log) log.scrollTop = log.scrollHeight; }

// ---------- Headquarters ----------
function hq() {
  const c = S.missions.counts;
  return `<header class="top"><div><h1>Headquarters</h1><p>${S.org.halted ? '<b class="badtext">All operations halted.</b> ' : ''}Autonomy: ${esc(S.org.autonomy)}${S.org.autonomous ? ', scheduled operations on' : ', scheduled operations off'}. ${S.projects.length} project${S.projects.length === 1 ? '' : 's'} under command.</p></div><a class="btn primary" href="#command">Issue an order</a></header>
  ${!S.projects.length ? `<div class="callout">No projects yet. <a href="#projects">Register a project</a> so the organization has something to work on.</div>` : ''}
  <section class="leaders">${[S.supreme, S.chief].map(p => `<button class="leader" data-act="person" data-id="${p.id}"><span class="rank">${esc(p.rankTitle)}</span><b>${esc(p.callsign)}</b><small>${esc(p.specialization)} · ${esc(p.model)}</small></button>`).join('')}
   <div class="stat"><b>${S.personnel.active}</b><span>personnel active</span><small>${S.personnel.deployed} deployed now</small></div><div class="stat"><b>${c.active}</b><span>active operations</span><small>${S.missions.pending.length} waiting</small></div><div class="stat"><b>${c.verified}</b><span>verified improvements</span><small>${c.complete} complete, ${c.failed} failed</small></div></section>
  <div class="cols"><section class="panel"><h2>Active operations</h2>${S.missions.active.length ? S.missions.active.map(missionRow).join('') : '<p class="empty">No operations running.</p>'}</section>
  <section class="panel"><h2>Waiting for your approval</h2>${S.approvals.length ? S.approvals.map(approvalRow).join('') : '<p class="empty">Nothing needs you right now.</p>'}</section></div>
  <div class="cols"><section class="panel"><h2>Running agents</h2>${S.running.length ? S.running.map(r => `<div class="row"><span>${who(r.agent)}</span><span class="muted">${esc(r.purpose)}${r.mission ? ' · ' + esc(r.mission) : ''}</span><span class="muted">${ago(r.startedAt)}</span></div>`).join('') : '<p class="empty">No agents are running. They start only when there is work.</p>'}</section>
  <section class="panel"><h2>Critical intelligence</h2>${S.critical.length ? S.critical.map(proposalRow).join('') : '<p class="empty">No open high-value findings.</p>'}</section></div>
  <div class="cols"><section class="panel"><h2>Departments</h2><table class="t"><tr><th>Department</th><th>Commander</th><th>People</th><th>Active</th><th>Done</th></tr>${S.departments.map(d => `<tr><td>${esc(d.name)}</td><td>${who(d.commander)}</td><td>${d.people}</td><td>${d.active}</td><td>${d.done}</td></tr>`).join('')}</table></section>
  <section class="panel"><h2>Recent reports</h2>${S.reports.length ? S.reports.map(reportRow).join('') : '<p class="empty">No reports yet.</p>'}<h2 style="margin-top:20px">Agent Council</h2>${S.council.requests.length ? S.council.requests.map(reqRow).join('') : '<p class="empty">No exchanges with the council yet.</p>'}</section></div>`;
}
const missionRow = m => `<button class="mrow" data-act="mission" data-id="${m.id}"><span class="mid">${m.id}</span><span class="mobj">${esc(m.objective)}<small>${esc(m.project)} · ${esc(m.dept)} · ${esc(pName(m.supervisor))}${m.joint ? ' · joint ' + esc(m.joint.id) : ''}</small></span><span class="mst">${statusPill(m)}<span class="prog"><i style="width:${m.progress || 0}%"></i></span></span></button>`;
const approvalRow = a => `<div class="appr"><div><b>${esc(a.action)}</b>${a.mission ? ` · <button class="link" data-act="mission" data-id="${a.mission}">${a.mission}</button>` : ''}<p>${esc(a.detail)}</p><small class="muted">${a.id} · requested by ${esc(pName(a.requestedBy))} ${ago(a.at)}</small></div><div class="btns"><button class="btn" data-act="deny" data-id="${a.id}">Deny</button><button class="btn primary" data-act="approve" data-id="${a.id}">Approve</button></div></div>`;
const proposalRow = p => `<div class="prop"><div><b>${esc(p.problem)}</b><small>${esc(p.project)} · ${esc(p.category)} · difficulty ${p.difficulty}/5 · risk ${esc(p.risk)} · score ${p.score}${p.evaluation ? ` · engineering: ${esc(p.evaluation.verdict)}` : ''}</small><details><summary>Evidence and plan</summary><p><b>Evidence:</b> ${esc(p.evidence)}</p><p><b>Solution:</b> ${esc(p.solution)}</p><p><b>Benefit:</b> ${esc(p.benefit)}</p>${p.dependencies ? `<p><b>Dependencies:</b> ${esc(p.dependencies)}</p>` : ''}${p.resources ? `<p><b>Resources:</b> ${esc(p.resources)}</p>` : ''}${p.evaluation ? `<p><b>${esc(pName(p.evaluation.by))}:</b> ${esc(p.evaluation.note)}</p>` : ''}</details></div>${p.status === 'proposed' ? `<div class="btns"><button class="btn" data-act="prej" data-id="${p.id}">Reject</button><button class="btn primary" data-act="pacc" data-id="${p.id}">Make it a mission</button></div>` : pill(p.status + (p.mission ? ' ' + p.mission : ''))}</div>`;
const reportRow = r => `<details class="rep"><summary><b>${esc(r.title)}</b><small>${esc(r.kind)} · ${ago(r.at)}</small></summary><div class="md">${md(r.body)}</div></details>`;
const reqRow = r => `<div class="row"><span class="mid">${esc(r.id)}</span><span>${r.from === 'sentinel' ? 'Sentinel → Council' : 'Council → Sentinel'}: ${esc((r.topic || '').slice(0, 90))}</span>${pill(r.status, r.status === 'failed' || r.status === 'declined' ? 'bad' : r.status === 'answered' || r.status === 'accepted' ? 'good' : 'info')}</div>`;
function md(t) { let h = esc(t || ''); h = h.replace(/^### (.*)$/gm, '<h4>$1</h4>').replace(/^## (.*)$/gm, '<h3>$1</h3>').replace(/^# (.*)$/gm, '<h3>$1</h3>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>').replace(/^- (.*)$/gm, '<li>$1</li>'); return h.split(/\n{2,}/).map(p => /^<(h\d|li)/.test(p) ? p.replace(/(<li>.*<\/li>\n?)+/gs, x => `<ul>${x}</ul>`) : `<p>${p.replace(/\n/g, '<br>')}</p>`).join(''); }

// ---------- Command terminal ----------
async function command() {
  const msgs = (await api('GET', '/api/messages?to=USER&limit=80')).reverse();
  const ex = ['Investigate how to improve my software projects.', 'Have intelligence identify the biggest weaknesses in my current architecture.', 'Order research to investigate the latest advances in AI tutoring.', 'Deploy the engineering division to fix the most important open bug.', 'Give me a complete organizational performance report.'];
  return `<header class="top"><div><h1>Command terminal</h1><p>Speak to the Supreme Commander. Orders are interpreted, then delegated down the chain of command. Replies and briefings arrive here.</p></div></header>
  <section class="term"><div class="termlog" id="termlog">${msgs.length ? msgs.map(m => `<div class="tm ${m.from === 'USER' ? 'me' : ''}"><small>${m.from === 'USER' ? 'You' : esc(pName(m.from))} · ${esc(m.kind)} · ${ago(m.at)}</small><div class="md">${md(m.body)}</div></div>`).join('') : '<p class="empty">No orders yet. Try one of the examples below.</p>'}<div id="pending"></div></div>
  <div class="termin"><textarea id="orderin" rows="2" placeholder="Give an order. Cmd+Enter to send." aria-label="Order"></textarea><button class="btn primary" data-act="order">Send order</button></div>
  <div class="chips">${ex.map(x => `<button class="chip" data-act="ex">${esc(x)}</button>`).join('')}</div></section>
  <section class="panel"><h2>Performance report</h2><button class="btn" data-act="report">Generate from live data</button><div id="reportout"></div></section>`;
}
async function sendOrder() { const t = $('#orderin'); const text = t.value.trim(); if (!text) return; t.value = ''; try { const r = await api('POST', '/api/order', { text }); $('#pending').innerHTML = `<div class="tm me"><small>You · order · now</small><div>${esc(text)}</div></div><div class="tm"><small>${esc(pName('SUPREME'))}</small><div class="typing">Considering the order (${r.accepted})…</div></div>`; $('#termlog').scrollTop = 1e9; } catch (e) { toast(e.message, true); } }
async function showReport() { const r = await api('GET', '/api/report'); $('#reportout').innerHTML = `<p>${r.totals.missions} missions: ${r.totals.complete} complete (${r.totals.verified} verified), ${r.totals.failed} failed, ${r.totals.rejected} rejected by officers. ${r.totals.proposals} proposals. Spend ${money(r.totals.spendUsd)}${r.totals.costPerVerified != null ? `, ${money(r.totals.costPerVerified)} per verified improvement` : ''}.</p>
 <table class="t"><tr><th>Agent</th><th>Rank</th><th>Verified</th><th>Failed</th><th>Bugs fixed</th><th>Runs</th><th>Cost</th><th>Score</th></tr>${r.agents.filter(a => a.runs).map(a => `<tr><td>${who(a.id)}</td><td>${esc(a.rank.toLowerCase())}</td><td>${a.verified}</td><td>${a.failed}</td><td>${a.bugsFixed}</td><td>${a.runs}</td><td>${money(a.costUsd)}</td><td>${a.score}</td></tr>`).join('') || '<tr><td colspan=8 class="muted">No agent has run yet.</td></tr>'}</table>
 ${r.recommendations.length ? `<h3>Recommendations</h3><ul>${r.recommendations.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}<p class="muted small">Score rewards verified work: +10 per verified mission, +4 per bug fixed, +3 per accepted proposal, −6 per failure, −2 per rejected attempt. Reports and runs earn nothing.</p>`; }

// ---------- Operations ----------
async function ops() {
  const ms = await api('GET', '/api/missions'); const g = s => ms.filter(m => s.includes(m.status));
  return `<header class="top"><div><h1>Operations center</h1><p>Every mission moves through nine stages. It is complete only with a real diff, the project's own tests passing, and an acceptance review of every criterion.</p></div></header>
  <section class="panel"><h2>Pipeline</h2><div class="pipe">${STAGES.map(st => { const n = ms.filter(m => m.status === 'active' && m.stage === st).length; return `<div class="pst ${n ? 'on' : ''}"><b>${n}</b><span>${st}</span></div>`; }).join('')}</div></section>
  ${[['Active', ['active']], ['Completed', ['complete']], ['Failed, rejected or cancelled', ['failed', 'rejected', 'cancelled']]].map(([t, s]) => `<section class="panel"><h2>${t} <span class="muted">${g(s).length}</span></h2>${g(s).length ? g(s).map(missionRow).join('') : '<p class="empty">None.</p>'}</section>`).join('')}`;
}
async function missionDrawer(id) {
  const m = await api('GET', '/api/missions/' + id); const r = m.results || {};
  const si = STAGES.indexOf(m.stage);
  open(`<header class="dh"><div><span class="mid">${m.id}</span> ${statusPill(m)}<h2>${esc(m.objective)}</h2></div><button class="x" data-act="close" aria-label="Close">×</button></header>
  <div class="stages">${STAGES.map((s, i) => `<span class="${i < si || m.status === 'complete' ? 'done' : i === si ? 'now' : ''}">${s}</span>`).join('')}</div>
  <dl class="kv"><dt>Project</dt><dd>${esc(m.project)}</dd><dt>Department</dt><dd>${esc(m.dept)}</dd><dt>Supervisor</dt><dd>${who(m.supervisor)}</dd><dt>Commander</dt><dd>${who(m.captain)}</dd><dt>Agents</dt><dd>${m.agents.map(who).join(', ') || '–'}</dd><dt>Priority / risk</dt><dd>${esc(m.priority)} / ${esc(m.risk)}</dd><dt>Origin</dt><dd>${esc(m.origin)}${m.joint ? ` · joint mission ${esc(m.joint.id)} with the Agent Council (${esc(m.joint.councilSupervisor)})` : ''}</dd>${m.deps?.length ? `<dt>Depends on</dt><dd>${m.deps.map(d => `<button class="link" data-act="mission" data-id="${d}">${d}</button>`).join(', ')}</dd>` : ''}${m.branch ? `<dt>Branch</dt><dd><code>${esc(m.branch)}</code> from ${esc(m.base)} @ ${esc((m.baseSha || '').slice(0, 8))}</dd>` : ''}<dt>Attempts</dt><dd>${m.attempts}</dd></dl>
  ${m.description ? `<p>${esc(m.description)}</p>` : ''}
  <h3>Acceptance criteria</h3><ol>${m.acceptance.map((a, i) => { const c = r.review?.criteria?.[i]; return `<li>${esc(a)}${c ? ` ${pill(c.met ? 'met' : 'not met', c.met ? 'good' : 'bad')}<small class="muted"> ${esc(c.evidence)}</small>` : ''}</li>`; }).join('')}</ol>
  ${r.investigation ? `<h3>Investigation · ${who(r.investigation.by)}</h3><div class="md">${md(r.investigation.findings)}</div>${r.investigation.files?.length ? `<p class="muted small">${r.investigation.files.map(esc).join(', ')}</p>` : ''}` : ''}
  ${r.evaluation ? `<h3>Evaluation · ${who(r.evaluation.by)}: ${esc(r.evaluation.decision)}</h3><p>${esc(r.evaluation.reasoning)}</p>` : ''}
  ${m.tasks ? `<h3>Tasks</h3><ol>${m.tasks.map(t => `<li>${who(t.agent)}: ${esc(t.instructions)}</li>`).join('')}</ol>${r.testPlan ? `<p class="muted">Verification plan: ${esc(r.testPlan)}</p>` : ''}` : ''}
  ${r.work ? `<h3>Work done</h3>${r.work.map(w => `<div class="work"><b>${esc(pName(w.agent))}</b>: ${esc(w.summary)}${w.commit ? ` <code>${w.commit.slice(0, 8)}</code>` : ''}${w.blockers ? `<p class="warntext">Blockers: ${esc(w.blockers)}</p>` : ''}${w.denials ? `<p class="muted small">${w.denials} tool request(s) refused by permissions</p>` : ''}</div>`).join('')}` : ''}
  ${r.diff ? `<h3>Changes</h3><pre>${esc(r.diff.stat)}</pre>` : ''}
  ${r.tests ? `<h3>Tests</h3>${r.tests.ran ? `<p>${pill(r.tests.ok ? 'pass' : 'fail', r.tests.ok ? 'good' : 'bad')} exit ${r.tests.code}${r.baseline ? `, before the change: exit ${r.baseline.code}` : ''}</p><details><summary>Output</summary><pre>${esc(r.tests.tail)}</pre></details>` : `<p class="warntext">${esc(r.tests.note)}</p>`}` : ''}
  ${r.report ? `<h3>Research report</h3><div class="md">${md(r.report)}</div>` : ''}
  ${r.review ? `<h3>Acceptance review · ${who(r.review.by)}: ${esc(r.review.verdict)}</h3>${(r.review.issues || []).length ? `<ul>${r.review.issues.map(i => `<li>${esc(i)}</li>`).join('')}</ul>` : ''}` : ''}
  ${r.councilAnswer ? `<h3>Agent Council input</h3><div class="md">${md(r.councilAnswer.slice(0, 4000))}</div>` : ''}
  ${m.merge ? `<h3>Merged</h3><p><code>${m.merge.before.slice(0, 8)}</code> → <code>${m.merge.after.slice(0, 8)}</code>${m.merge.reverted ? ` · reverted by <code>${m.merge.reverted.slice(0, 8)}</code>` : ''}</p>` : ''}
  <h3>History</h3><ol class="hist">${(m.history || []).slice().reverse().map(h => `<li><small>${new Date(h.at).toLocaleString()} · ${esc(h.stage)} · ${esc(pName(h.actor))}</small>${esc(h.note)}</li>`).join('')}</ol>
  <h3>Agent runs</h3><table class="t"><tr><th>Agent</th><th>Purpose</th><th>Result</th><th>Time</th><th>Cost</th></tr>${m.runs.map(x => `<tr><td>${who(x.agent)}</td><td>${esc(x.purpose)}</td><td>${pill(x.status, x.status === 'done' ? 'good' : x.status === 'failed' ? 'bad' : 'info')}${x.error ? `<small class="muted"> ${esc(x.error.slice(0, 120))}</small>` : ''}</td><td>${x.ms ? Math.round(x.ms / 1000) + ' s' : '–'}</td><td>${money(x.costUsd)}</td></tr>`).join('')}</table>
  <div class="btns">${m.status === 'active' ? `<button class="btn danger" data-act="mcancel" data-id="${m.id}">Cancel mission</button>` : ''}${['failed', 'cancelled'].includes(m.status) ? `<button class="btn" data-act="mretry" data-id="${m.id}">Retry</button>` : ''}${m.merge && !m.merge.reverted ? `<button class="btn" data-act="mrollback" data-id="${m.id}">Roll back the merge</button>` : ''}</div>`);
}

// ---------- Organization ----------
function org() {
  const kids = id => PPL.filter(p => p.superior === id);
  const node = p => `<li><button class="onode r-${p.rank.toLowerCase()} ${p.status}" data-act="person" data-id="${p.id}"><small>${esc(p.rank === 'SPECIALIST' ? 'Specialist' : p.rank === 'PRIVATE' ? 'Junior agent' : p.rank.charAt(0) + p.rank.slice(1).toLowerCase())}</small><b>${esc(p.callsign)}</b><span>${esc(p.specialization)}</span>${p.status !== 'active' ? `<em>${esc(p.status)}</em>` : ''}</button>${kids(p.id).length ? `<ul>${kids(p.id).map(node).join('')}</ul>` : ''}</li>`;
  const top = PPL.find(p => p.id === 'SUPREME');
  return `<header class="top"><div><h1>Organization</h1><p>${PPL.length} members across ${S.departments.length} departments. Click anyone to see their profile, memory and record.</p></div></header><section class="panel orgtree"><ul class="tree">${node(top)}</ul></section>`;
}
function officers() {
  const offs = PPL.filter(p => ['SUPREME', 'CHIEF', 'COLONEL', 'MAJOR', 'CAPTAIN'].includes(p.rank));
  return `<header class="top"><div><h1>Officers' quarters</h1><p>The command staff. Each has its own authority, expertise, model and memory.</p></div></header><div class="cards">${offs.map(p => `<button class="card" data-act="person" data-id="${p.id}"><small>${esc(p.rank.charAt(0) + p.rank.slice(1).toLowerCase())} · ${esc(p.dept)}</small><b>${esc(p.callsign)}</b><span>${esc(p.specialization)}</span><em>${p.perf.runs} runs · ${p.perf.verified} verified · ${esc(p.model)}</em></button>`).join('')}</div>`;
}
function barracks() {
  const ag = PPL.filter(p => ['LIEUTENANT', 'SPECIALIST', 'PRIVATE'].includes(p.rank));
  return `<header class="top"><div><h1>Agent barracks</h1><p>The people who do the work. Recruit specialists for new kinds of work; promote on verified results.</p></div><button class="btn primary" data-act="recruit">Recruit an agent</button></header>
  <section class="panel"><table class="t"><tr><th>Callsign</th><th>Rank</th><th>Specialization</th><th>Department</th><th>Reports to</th><th>Permissions</th><th>Status</th><th>Verified</th><th>Failed</th></tr>${ag.map(p => `<tr><td>${who(p.id)}</td><td>${esc(p.rank.toLowerCase())}</td><td>${esc(p.specialization)}</td><td>${esc(p.dept)}</td><td>${who(p.superior)}</td><td>${esc(p.profile)}</td><td>${pill(p.assignment ? 'on ' + p.assignment : p.status, p.status === 'inactive' ? 'bad' : p.assignment ? 'info' : '')}</td><td>${p.perf.verified}</td><td>${p.perf.failed}</td></tr>`).join('')}</table></section>`;
}
async function personDrawer(id) {
  const p = await api('GET', '/api/personnel/' + id);
  open(`<header class="dh"><div><small class="muted">${esc(p.rankTitle)} · ${esc(p.dept)}</small><h2>${esc(p.callsign)}</h2><p class="muted">${esc(p.specialization)}</p></div><button class="x" data-act="close" aria-label="Close">×</button></header>
  <dl class="kv"><dt>Status</dt><dd>${esc(p.status)}${p.assignment ? ` · on <button class="link" data-act="mission" data-id="${p.assignment}">${p.assignment}</button>` : ''}</dd><dt>Reports to</dt><dd>${p.superiorInfo ? who(p.superiorInfo.id) : 'the user'}</dd><dt>Subordinates</dt><dd>${p.subordinates.map(s => who(s.id)).join(', ') || '–'}</dd><dt>Model</dt><dd>${esc(p.model)}</dd><dt>Expertise</dt><dd>${p.skills.map(esc).join(', ')}</dd><dt>Permissions</dt><dd>${esc(p.permissions.desc)}<br><small class="muted">${p.permissions.tools.map(esc).join(' · ')}</small></dd></dl>
  <h3>Responsibilities and instructions</h3><p>${esc(p.instructions)}</p>
  <h3>Performance</h3><div class="perf">${[['Missions', p.perf.missions], ['Verified', p.perf.verified], ['Failed', p.perf.failed], ['Rejected work', p.perf.rejectedWork], ['Bugs found', p.perf.bugsFound], ['Bugs fixed', p.perf.bugsFixed], ['Proposals accepted', `${p.perf.proposalsAccepted}/${p.perf.proposals}`], ['Runs', p.perf.runs], ['Cost', money(p.perf.costUsd)]].map(([k, v]) => `<div><b>${v}</b><span>${k}</span></div>`).join('')}</div>
  <h3>Current and past operations</h3>${p.missions.length ? p.missions.map(m => `<div class="row"><button class="link" data-act="mission" data-id="${m.id}">${m.id}</button><span>${esc(m.objective)}</span>${statusPill(m)}</div>`).join('') : '<p class="empty">None yet.</p>'}
  <h3>Memory</h3>${p.memory.length ? `<ul class="mem">${p.memory.map(m => `<li><small>${esc(m.kind)} · ${esc(m.scope)} · ${ago(m.at)}</small>${esc(m.text)}</li>`).join('')}</ul>` : '<p class="empty">No memories yet. They build up as this member works.</p>'}
  <h3>Messages</h3>${p.messages.length ? p.messages.slice(0, 12).map(m => `<div class="msg"><small>${esc(pName(m.from))} → ${esc(pName(m.to))} · ${esc(m.kind)} · ${ago(m.at)}</small><b>${esc(m.subject)}</b><p>${esc(m.body.slice(0, 400))}</p></div>`).join('') : '<p class="empty">None.</p>'}
  <div class="btns">${!['SUPREME', 'CHIEF'].includes(p.rank) ? `<button class="btn" data-act="pp" data-id="${p.id}" data-op="promote">Promote</button><button class="btn" data-act="pp" data-id="${p.id}" data-op="demote">Demote</button>` : ''}${!['SUPREME', 'CHIEF', 'COLONEL'].includes(p.rank) ? (p.status === 'inactive' ? `<button class="btn" data-act="pp" data-id="${p.id}" data-op="activate">Reactivate</button>` : `<button class="btn danger" data-act="pp" data-id="${p.id}" data-op="deactivate">Deactivate</button>`) : ''}<button class="btn" data-act="reassign" data-id="${p.id}">Reassign</button></div>`);
}
function recruitDrawer() {
  open(`<header class="dh"><h2>Recruit an agent</h2><button class="x" data-act="close" aria-label="Close">×</button></header>
  <form id="recruit" class="form"><label>Callsign<input name="callsign" required maxlength="20" placeholder="e.g. MERIDIAN"></label><label>Specialization<input name="specialization" required placeholder="e.g. Accessibility engineering"></label>
  <label>Department<select name="dept">${S.departments.map(d => `<option value="${d.id}">${esc(d.name)}</option>`).join('')}</select></label><label>Reports to<select name="superior">${PPL.filter(p => ['CAPTAIN', 'LIEUTENANT', 'COLONEL', 'MAJOR'].includes(p.rank)).map(p => `<option value="${p.id}">${esc(p.callsign)} (${esc(p.rank.toLowerCase())}, ${esc(p.dept)})</option>`).join('')}</select></label>
  <label>Permissions<select name="profile"><option value="intel">Read-only inspection</option><option value="research">Read-only + web research</option><option value="engineer">Engineer: edit and test in a worktree</option><option value="tester">Tester: write and run tests</option></select></label><label>Model<select name="model"><option>sonnet</option><option>haiku</option><option>opus</option></select></label>
  <label>Skills (comma separated)<input name="skills" placeholder="WCAG, screen readers, focus management"></label><label>Instructions<textarea name="instructions" rows="4" required placeholder="How this agent should work, what it must never do, what good output looks like."></textarea></label>
  <button class="btn primary" type="submit">Recruit</button></form>`);
}

// ---------- Intelligence ----------
async function intel() {
  const d = await api('GET', '/api/intel'); const open_ = d.proposals.filter(p => p.status === 'proposed');
  return `<header class="top"><div><h1>Intelligence archive</h1><p>Findings need evidence. Engineering scores each one by value per effort, and the best become missions.</p></div><div class="btns">${S.projects.length ? `<select id="opproj">${S.projects.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select><button class="btn" data-act="op" data-id="recon">Reconnaissance now</button><button class="btn" data-act="op" data-id="research">Research now</button>` : ''}<button class="btn" data-act="op" data-id="briefing">Briefing</button><button class="btn" data-act="op" data-id="review">Strategic review</button></div></header>
  <section class="panel"><h2>Improvement backlog <span class="muted">${open_.length} open</span></h2>${open_.length ? open_.map(proposalRow).join('') : '<p class="empty">Empty. Reconnaissance fills it.</p>'}</section>
  <section class="panel"><h2>Reports</h2>${d.reports.length ? d.reports.map(reportRow).join('') : '<p class="empty">None yet.</p>'}</section>
  <div class="cols"><section class="panel"><h2>Shared intelligence <span class="muted">(both organizations)</span></h2>${d.shared.length ? d.shared.map(i => `<div class="row">${pill(i.org, i.org === 'council' ? 'info' : '')}<span>${esc(i.title)}</span><span class="muted">${ago(i.at)}</span></div>`).join('') : '<p class="empty">Nothing shared yet.</p>'}</section>
  <section class="panel"><h2>Organizational knowledge</h2>${d.knowledge.length ? `<ul class="mem">${d.knowledge.map(m => `<li><small>${esc(pName(m.owner))} · ${esc(m.kind)} · ${ago(m.at)}</small>${esc(m.text)}</li>`).join('')}</ul>` : '<p class="empty">Builds up as the organization works.</p>'}</section></div>
  <section class="panel"><h2>Resolved and rejected</h2>${d.proposals.filter(p => p.status !== 'proposed').slice(0, 30).map(proposalRow).join('') || '<p class="empty">None.</p>'}</section>`;
}
// ---------- Liaison ----------
async function liaison() {
  const d = await api('GET', '/api/liaison');
  return `<header class="top"><div><h1>Council liaison</h1><p>Sentinel and the Agent Council are independent. Liaison officer ${who('LIAISON')} exchanges structured requests; neither side can order the other or edit its records. Shared folder: <code>${esc(d.shared)}</code>.</p></div></header>
  <section class="panel"><h2>Ask the Agent Council</h2><form id="creq" class="form row3"><label>Topic<input name="topic" required placeholder="e.g. How should Margin's tutor ground answers in uploaded notes?"></label><label>Project<select name="project">${S.projects.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label><label>Mode<select name="mode"><option value="brainstorm">Brainstorm (3 agents, fast)</option><option value="quick" selected>Quick plan</option><option value="audit">Audit (adversarial review)</option><option value="deep">Full deliberation</option></select></label><button class="btn primary" type="submit" ${S.projects.length ? '' : 'disabled'}>Send request</button></form><p class="muted small">Runs a council session in the project with Claude Code. Its records stay in the project's <code>.claude/council/sessions</code>; Sentinel only reads them.</p></section>
  <section class="panel"><h2>Requests <span class="muted">${d.requests.length}</span></h2>${d.requests.length ? d.requests.map(r => `<details class="rep"><summary><span class="mid">${esc(r.id)}</span> <b>${r.from === 'sentinel' ? 'Sentinel → Council' : 'Council → Sentinel'}</b>: ${esc((r.topic || '').slice(0, 110))} ${pill(r.status)}${r.joint ? pill('joint ' + r.joint, 'info') : ''}</summary>
   <dl class="kv"><dt>Type</dt><dd>${esc(r.type)}${r.mode ? ' · ' + esc(r.mode) : ''}</dd><dt>Project</dt><dd>${esc(r.project || '–')}</dd>${r.mission ? `<dt>Mission</dt><dd><button class="link" data-act="mission" data-id="${r.mission}">${r.mission}</button></dd>` : ''}${r.responsibilities ? `<dt>Council does</dt><dd>${esc(r.responsibilities.council)}</dd><dt>Sentinel does</dt><dd>${esc(r.responsibilities.sentinel)}</dd>` : ''}${r.decision ? `<dt>Decision</dt><dd>${esc(r.decision.decision)}: ${esc(r.decision.reason)}</dd>` : ''}${r.response ? `<dt>Response</dt><dd><div class="md">${md(r.response.summary.slice(0, 3000))}</div>${r.response.session ? `<small class="muted">${esc(r.response.session)}</small>` : ''}</dd>` : ''}${r.review ? `<dt>Independent review</dt><dd>${esc(r.review.verdict)}: ${esc(r.review.body)}</dd>` : ''}${r.error ? `<dt>Error</dt><dd class="badtext">${esc(r.error)}</dd>` : ''}</dl>
   <ol class="hist">${(r.history || []).map(h => `<li><small>${new Date(h.at).toLocaleString()} · ${esc(h.who)}</small>${esc(h.note)}</li>`).join('')}</ol></details>`).join('') : '<p class="empty">No requests yet.</p>'}</section>
  <section class="panel"><h2>Work claims</h2><p class="muted small">Each organization registers what it's working on. Sentinel waits instead of colliding with council work on the same files.</p>${d.claims.length ? d.claims.map(c => `<div class="row">${pill(c.org, c.org === 'council' ? 'info' : '')}<span>${esc(c.mission || '')}: ${esc(c.objective || '')}</span><span class="muted small">${(c.files || []).slice(0, 4).map(esc).join(', ')}</span></div>`).join('') : '<p class="empty">No active claims.</p>'}<p class="muted small">Unprocessed inbox messages from the council: ${d.inbox}</p></section>`;
}
// ---------- Projects ----------
function projects() {
  return `<header class="top"><div><h1>Projects</h1><p>The shared registry. Neither organization owns it; both can work on any project here.</p></div></header>
  <section class="panel"><h2>Register a project</h2><form id="preg" class="form"><label>Folder (a git repository)<input name="path" required placeholder="/Users/you/code/margin"></label><label>Test command<input name="testCommand" placeholder="npm test"></label><label>Objective<input name="objective" placeholder="What this project is for"></label><label class="check"><input type="checkbox" name="watch" checked> Watch for new commits and run the tests</label><label class="check"><input type="checkbox" name="autonomy" checked> Include in scheduled reconnaissance</label><button class="btn primary" type="submit">Register</button></form><p class="muted small">Without a test command, work can't be verified automatically and every merge will say so.</p></section>
  ${S.projects.map(p => `<section class="panel"><h2>${esc(p.name)} <span class="muted">${esc(p.id)}</span></h2><dl class="kv"><dt>Path</dt><dd><code>${esc(p.path)}</code></dd><dt>Tests</dt><dd>${p.testCommand ? `<code>${esc(p.testCommand)}</code>` : '<span class="warntext">none registered</span>'}${p.lastTests ? ` · last run ${p.lastTests.ok ? 'passed' : 'FAILED'} ${ago(p.lastTests.at)}` : ''}</dd><dt>Objective</dt><dd>${esc(p.objective || '–')}</dd><dt>Organizations</dt><dd>${(p.organizations || []).map(esc).join(', ')}</dd><dt>Last reconnaissance</dt><dd>${ago(p.lastRecon)}</dd><dt>Watching commits</dt><dd>${p.watch ? 'yes' : 'no'}</dd></dl></section>`).join('')}`;
}
async function approvals() { const a = await api('GET', '/api/approvals'); return `<header class="top"><div><h1>Approvals</h1><p>You are the final authority. Merges, rollbacks and high-risk work wait here. Agents can never push, deploy or delete on their own.</p></div></header><section class="panel"><h2>Waiting</h2>${a.filter(x => x.status === 'pending').map(approvalRow).join('') || '<p class="empty">Nothing waiting.</p>'}</section><section class="panel"><h2>Decided</h2>${a.filter(x => x.status !== 'pending').map(x => `<div class="row"><span class="mid">${x.id}</span><span>${esc(x.action)}: ${esc(x.detail)}</span>${pill(x.status, x.status === 'approved' ? 'good' : 'bad')}</div>`).join('') || '<p class="empty">None.</p>'}</section>`; }
async function audit() { const a = await api('GET', '/api/audit'); return `<header class="top"><div><h1>Audit log</h1><p>Every action, append-only and hash-chained. Integrity: ${a.integrity.ok ? `<b class="goodtext">intact</b> (${a.integrity.entries} entries)` : `<b class="badtext">BROKEN at entry ${a.integrity.at}</b>`}.</p></div></header><section class="panel"><table class="t"><tr><th>Time</th><th>Actor</th><th>Action</th><th>Detail</th></tr>${a.entries.map(e => `<tr><td class="small">${new Date(e.at).toLocaleString()}</td><td>${esc(pName(e.actor))}</td><td><code>${esc(e.action)}</code></td><td class="small">${esc(JSON.stringify(e.detail).slice(0, 180))}</td></tr>`).join('')}</table></section>`; }
async function settings() {
  const c = await api('GET', '/api/config');
  const f = (k, l, type, extra = '') => `<label>${l}<input name="${k}" type="${type}" value="${esc(c[k] ?? '')}" ${extra}></label>`;
  return `<header class="top"><div><h1>Settings</h1><p>Autonomy and resource limits. Changes are logged.</p></div></header>
  <section class="panel"><form id="cfg" class="form"><label>Autonomy<select name="autonomy">${[['manual', 'Manual: findings wait for you'], ['assisted', 'Assisted: best low-risk findings run automatically'], ['full', 'Full: all accepted findings below high risk run']].map(([v, l]) => `<option value="${v}" ${c.autonomy === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
  <label class="check"><input type="checkbox" name="autonomous" ${c.autonomous !== false ? 'checked' : ''}> Scheduled operations (daily reconnaissance and briefing, weekly research and review, commit watching)</label>
  ${f('dailyBudgetUsd', 'Daily budget (USD, as reported by Claude Code; 0 = no limit)', 'number', 'min=0 step=1')}${f('maxAgents', 'Agents running at once', 'number', 'min=1 max=8')}${f('maxMissions', 'Missions in progress at once', 'number', 'min=1 max=6')}${f('maxAutoMissionsPerDay', 'Missions started automatically per day', 'number', 'min=0 max=20')}${f('reconHour', 'Daily reconnaissance hour (0–23)', 'number', 'min=0 max=23')}${f('briefingHour', 'Daily briefing hour (0–23)', 'number', 'min=0 max=23')}${f('agentTimeoutMin', 'Engineer time limit per task (minutes)', 'number', 'min=2 max=120')}
  <label class="check"><input type="checkbox" name="jointReview" ${c.jointReview !== false ? 'checked' : ''}> Ask the Agent Council to review completed joint missions independently</label><button class="btn primary" type="submit">Save</button></form></section>`;
}

// ---------- drawer, events ----------
function open(html) { drawer = true; $('#drawerBox').innerHTML = html; $('#drawer').classList.add('on'); $('#drawer').setAttribute('aria-hidden', 'false'); $('#drawerBox').scrollTop = 0; }
function close() { drawer = null; $('#drawer').classList.remove('on'); $('#drawer').setAttribute('aria-hidden', 'true'); }
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-act]'); if (!b) return; const id = b.dataset.id;
  try {
    switch (b.dataset.act) {
      case 'close': close(); break; case 'person': e.stopPropagation(); await personDrawer(id); break; case 'mission': await missionDrawer(id); break;
      case 'halt': if (confirm('Stop every running agent and pause all operations?')) { await api('POST', '/api/halt'); toast('All operations halted'); render(); } break;
      case 'resume': await api('POST', '/api/resume'); toast('Operations resumed'); render(); break;
      case 'order': await sendOrder(); break; case 'ex': $('#orderin').value = b.textContent; $('#orderin').focus(); break; case 'report': await showReport(); break;
      case 'approve': case 'deny': { const r = await api('POST', '/api/approvals/' + id, { approve: b.dataset.act === 'approve' }); toast(`${r.approval.id} ${r.approval.status}`); render(); break; }
      case 'pacc': { const m = await api('POST', `/api/proposals/${id}/accept`); toast(`Mission ${m.id} created`); render(); break; }
      case 'prej': await api('POST', `/api/proposals/${id}/reject`); render(); break;
      case 'op': await api('POST', '/api/ops/' + id, { project: ($('#opproj') || {}).value }); toast('Started. Results will appear here when the officers report back.'); break;
      case 'mcancel': if (confirm('Cancel this mission?')) { await api('POST', `/api/missions/${id}/cancel`); close(); render(); } break;
      case 'mretry': await api('POST', `/api/missions/${id}/retry`); close(); render(); break;
      case 'mrollback': { const a = await api('POST', `/api/missions/${id}/rollback`); toast(`Rollback needs your approval: ${a.id}`); close(); render(); break; }
      case 'recruit': recruitDrawer(); break;
      case 'pp': { const r = await api('POST', `/api/personnel/${id}/${b.dataset.op}`, {}); toast(`${r.callsign}: ${b.dataset.op}d`); await personDrawer(id); render(); break; }
      case 'reassign': { const dept = prompt('Department id (' + S.departments.map(d => d.id).join(', ') + '), or leave empty'); const sup = prompt('Reports to (personnel id), or leave empty'); await api('POST', `/api/personnel/${id}/reassign`, { dept: dept || undefined, superior: sup || undefined }); await personDrawer(id); render(); break; }
    }
  } catch (err) { toast(err.message, true); }
});
document.addEventListener('submit', async e => {
  e.preventDefault(); const f = e.target; const d = Object.fromEntries(new FormData(f));
  try {
    if (f.id === 'recruit') { d.skills = (d.skills || '').split(',').map(s => s.trim()).filter(Boolean); const p = await api('POST', '/api/personnel', d); toast(`${p.callsign} recruited`); close(); render(); }
    if (f.id === 'preg') { d.watch = !!f.watch.checked; d.autonomy = !!f.autonomy.checked; const p = await api('POST', '/api/projects', d); toast(`${p.name} registered`); render(); }
    if (f.id === 'creq') { const r = await api('POST', '/api/liaison/request', d); toast(`Request ${r.id} sent to the Agent Council`); render(); }
    if (f.id === 'cfg') { const n = k => d[k] === '' || d[k] == null ? undefined : Number(d[k]); await api('POST', '/api/config', { autonomy: d.autonomy, autonomous: !!f.autonomous.checked, jointReview: !!f.jointReview.checked, dailyBudgetUsd: n('dailyBudgetUsd'), maxAgents: n('maxAgents'), maxMissions: n('maxMissions'), maxAutoMissionsPerDay: n('maxAutoMissionsPerDay'), reconHour: n('reconHour'), briefingHour: n('briefingHour'), agentTimeoutMin: n('agentTimeoutMin') }); toast('Saved'); render(); }
  } catch (err) { toast(err.message, true); }
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && drawer) close(); });
addEventListener('hashchange', () => { view = location.hash.slice(1) || 'hq'; close(); scrollTo(0, 0); render(); });
// live updates from the server
let rt = null; const es = new EventSource('/api/events');
es.onmessage = ev => { const d = JSON.parse(ev.data); if (d.type === 'hello') return; if (d.type === 'order') { if (d.error) toast(d.error, true); } if ($('#orderin') && document.activeElement === $('#orderin')) { clearTimeout(rt); rt = setTimeout(async () => { const v = $('#orderin').value; await render(); $('#orderin').value = v; $('#orderin').focus(); }, 800); return; } clearTimeout(rt); rt = setTimeout(render, 600); };
render();
