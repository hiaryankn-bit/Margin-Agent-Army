// The chain of command and the mission pipeline.
// Orders go down (Supreme Commander → Chief of Staff → Colonel → Captain → agents), reports go up,
// and every level makes its own decision: officers can reject, revise, ask for research or ask
// the Agent Council. A mission is complete only with evidence: a real diff, the project's own test
// command passing, and an acceptance review that checks every criterion.
import { person, deptRoster, RANK_TITLE, PROFILES } from './org.js';
import { remember, fingerprint, similar, publishIntel } from './memory.js';
import * as ws from './workspace.js';

export const STAGES = ['reconnaissance', 'investigation', 'evaluation', 'planning', 'delegation', 'execution', 'testing', 'review', 'complete'];
const PRI = { P1: 0, P2: 1, P3: 2, P4: 3 };
const RISK = ['low', 'medium', 'high'];
// risk can only go up: an agent's opinion never lowers what was already assessed
const raise = (cur, next) => { const a = RISK.indexOf(String(cur || '').toLowerCase()), b = RISK.indexOf(String(next || '').toLowerCase()); return RISK[Math.max(a, b, 0)]; };
// Paths that make any change high risk (needs the user's approval) no matter what an officer says.
const RISKY = [[/(^|\/)(auth|oauth|login|session|passwords?|permissions?|acl|rbac)[^/]*(\/|$)/i, 'authentication or access control'], [/(^|\/)(\.env[^/]*|secrets?[^/]*|credentials?[^/]*|[^/]*\.(pem|key|p12|keystore))$/i, 'secrets or credentials'], [/(^|\/)(migrations?|migrate|schema\.(sql|prisma|rb))(\/|$)/i, 'database migrations'], [/(^|\/)(\.github\/|\.gitlab-ci|\.circleci\/|Jenkinsfile|azure-pipelines|\.buildkite\/)/i, 'CI configuration'], [/(^|\/)(package(-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|requirements[^/]*\.txt|pyproject\.toml|Gemfile(\.lock)?|go\.(mod|sum)|Cargo\.(toml|lock))$/i, 'dependencies or package scripts'], [/(^|\/)\.claude\//, 'Claude Code configuration']];
export function riskyPaths(files = []) { const out = []; for (const f of files) for (const [re, why] of RISKY) if (re.test(f)) { out.push({ file: f, why }); break; } return out; }
// agents must never change these: Claude Code settings (could widen their own permissions) and git internals
const PROTECTED = ['.claude/', '.git/'];
const isTestFile = f => /(^|\/)(tests?|__tests__|spec|specs)\/|\.(test|spec)\.[a-z]+$|(^|\/)test[^/]*\.[a-z]+$/i.test(f);

export class Command {
  constructor(store, engine, liaison = null) { this.store = store; this.engine = engine; this.liaison = liaison; this.busy = new Set(); }
  P(id) { return person(this.store, id); }
  send(from, to, kind, subject, body, mission = null) { const m = { id: this.store.nextId('MSG'), org: 'sentinel', from, to, kind, subject, body: String(body || '').slice(0, 8000), mission, at: Date.now(), read: false }; this.store.insert('messages', m); return m; }
  log(m, actor, note) { m.history = m.history || []; m.history.push({ at: Date.now(), stage: m.stage, actor, note: String(note).slice(0, 600) }); m.updatedAt = Date.now(); this.store.touch('missions'); this.store.audit(actor, 'mission.' + m.stage, { mission: m.id, note: String(note).slice(0, 200) }); }
  setStage(m, stage, actor, note) { if (m.stage !== stage) m.faults = 0; m.stage = stage; m.progress = Math.round(STAGES.indexOf(stage) / (STAGES.length - 1) * 100); this.log(m, actor, note); }
  // a stage handler awaits agents for minutes: the user may cancel (or the mission may fail) meanwhile
  alive(m) { return m.status === 'active'; }
  projects() { return this.store.reloadShared('projects').filter(p => p.status !== 'archived'); }
  project(id) { return this.projects().find(p => p.id === id); }

  // ---------- orders from the user ----------
  async order(text, by = 'USER') {
    this.send(by, 'SUPREME', 'order', 'Order from the user', text);
    this.store.audit(by, 'order.received', { text: text.slice(0, 300) });
    const S = this.P('SUPREME');
    const ctx = this.situation();
    const r = await this.engine.run(S, `The user (your commanding authority) gives this order:\n"""${text}"""\n\nSITUATION\n${ctx}\n\nDecide what the organization should do. Interpret the intent, decide whether it's a mission, a reconnaissance sweep, a research question, a request to consult the Agent Council, a status/performance report, or just a question you can answer. Name the project for each directive (use a project id from the list). Do not create a directive that duplicates an active mission. If the order is too vague to act on safely, ask one clarifying question instead.`,
      { purpose: 'interpret order', expectJson: `{"intent":"directive|recon|research|council|report|question|clarify","reply":"what you tell the user, 2-5 sentences","directives":[{"objective":"...","project":"project id","department":"one of: ${this.store.get('departments').map(d => d.id).join(', ')}","kind":"code|research","priority":"P1|P2|P3|P4","risk":"low|medium|high","rationale":"why"}],"councilTopic":"only when intent is council"}` });
    const j = r.json || {}; if (!Array.isArray(j.directives)) j.directives = []; const out = { reply: String(j.reply || r.text.slice(0, 600)), intent: j.intent, missions: [], proposals: [] };
    this.send('SUPREME', by, 'briefing', 'Response to your order', out.reply);
    remember(this.store, 'SUPREME', 'decision', `Order "${text.slice(0, 120)}" → ${j.intent}: ${out.reply.slice(0, 300)}`, { scope: 'org' });
    if (j.intent === 'report') { out.report = this.performanceReport(); return out; }
    if (j.intent === 'recon') { const ids = (j.directives || []).map(d => d.project).filter(Boolean); out.recon = ids.length ? ids : this.projects().map(p => p.id); for (const pid of out.recon) this.recon && this.recon(pid, 'order').catch(e => this.store.audit('COL-INT', 'recon.error', { project: pid, error: e.message })); return out; }
    if (j.intent === 'council' && this.liaison) { const pid = (j.directives || [])[0]?.project || this.projects()[0]?.id; out.request = await this.liaison.requestCouncil({ topic: j.councilTopic || text, project: pid, mode: 'quick', reason: 'Ordered by the user via the Supreme Commander' }); return out; }
    for (const d of j.directives.filter(d => d && d.objective).slice(0, 4)) { const ms = await this.planDirective(d, 'order', text); out.missions.push(...ms.map(m => m.id)); }
    this.kick(); return out;
  }
  situation() {
    const pj = this.projects(); const act = this.store.get('missions').filter(m => m.status === 'active' || m.status === 'blocked');
    const bl = this.store.get('proposals').filter(p => p.status === 'proposed').sort((a, b) => b.score - a.score).slice(0, 8);
    return [`PROJECTS:\n${pj.map(p => `- ${p.id}: ${p.name} at ${p.path}${p.testCommand ? ` (tests: ${p.testCommand})` : ' (no test command registered)'}. ${p.objective || ''}`).join('\n') || '- none registered'}`,
      `ACTIVE MISSIONS:\n${act.map(m => `- ${m.id} [${m.stage}] ${m.objective} (${m.project})`).join('\n') || '- none'}`,
      `TOP OF BACKLOG:\n${bl.map(p => `- ${p.id} (score ${p.score}) ${p.problem}`).join('\n') || '- empty'}`,
      `SPEND TODAY: $${this.engine.spentToday().toFixed(2)} of $${this.engine.cfg().dailyBudgetUsd}`].join('\n\n');
  }
  // Chief of Staff turns a directive into missions with acceptance criteria
  async planDirective(d, origin, orderText = '', extra = {}) {
    const C = this.P('CHIEF'); const pj = this.project(d.project) || this.projects()[0];
    if (!pj) { this.send('CHIEF', 'USER', 'escalation', 'No project registered', 'Register a project in HQ (Projects) before ordering engineering work.'); return []; }
    const r = await this.engine.run(C, `DIRECTIVE from the Supreme Commander: ${d.objective}\nKind: ${d.kind || 'code'}. Priority: ${d.priority || 'P2'}. Risk: ${d.risk || 'medium'}. Why: ${d.rationale || ''}\n${orderText ? `The user's original words: "${orderText}"\n` : ''}Project: ${pj.name} (${pj.path}).\n\n${this.situation()}\n\nPlan 1 to 3 missions that achieve this directive. Each must be independently verifiable with specific acceptance criteria (observable behaviour or a test that passes), not vague goals. Prefer one mission when one is enough. You may read the project to plan well.`,
      { cwd: pj.path, purpose: 'plan directive', expectJson: `{"missions":[{"objective":"imperative, one line","description":"what and why, 2-4 sentences","department":"dept id","kind":"code|research","acceptance":["criterion 1","criterion 2"],"priority":"P1-P4","risk":"low|medium|high"}],"notes":"for the Supreme Commander"}` });
    const out = [];
    const planned = Array.isArray(r.json && r.json.missions) ? r.json.missions : [];
    for (const x of planned.slice(0, 3)) { const m = this.createMission({ ...x, project: pj.id, origin, ...extra }); if (m) out.push(m); }
    this.send('CHIEF', 'SUPREME', 'report', `Plan for: ${String(d.objective).slice(0, 80)}`, (r.json && r.json.notes ? r.json.notes + '\n\n' : '') + out.map(m => `${m.id}: ${m.objective}`).join('\n'));
    return out;
  }
  createMission(x) {
    if (!x || !String(x.objective || '').trim() || !x.project) return null;
    const dept = this.store.find('departments', x.department) ? x.department : (x.kind === 'research' ? 'rnd' : 'swe');
    const fp = fingerprint(x.objective, x.project);
    const dup = this.store.get('missions').find(m => m.project === x.project && ['active', 'blocked', 'complete'].includes(m.status) && (m.status !== 'complete' || (x.origin !== 'event' && Date.now() - m.createdAt < 14 * 864e5)) && similar(m.fingerprint, fp) >= .8);
    if (dup) { this.send('CHIEF', 'SUPREME', 'report', 'Duplicate avoided', `"${x.objective}" overlaps ${dup.id} (${dup.status}). Not created.`); this.store.audit('CHIEF', 'mission.duplicate', { objective: x.objective, existing: dup.id }); return null; }
    const D = this.store.find('departments', dept);
    const m = { id: this.store.nextId('M'), objective: String(x.objective).slice(0, 200), description: x.description || '', project: x.project, kind: x.kind === 'research' ? 'research' : 'code', dept, supervisor: D.colonel === 'CHIEF' ? 'COL-ENG' : D.colonel, captain: D.commander, agents: [], priority: PRI[x.priority] != null ? x.priority : 'P2', risk: RISK.includes(String(x.risk).toLowerCase()) ? String(x.risk).toLowerCase() : 'medium', deps: x.deps || [], tools: [], acceptance: (Array.isArray(x.acceptance) ? x.acceptance : []).map(String).slice(0, 8), stage: 'investigation', progress: 12, status: 'active', results: {}, attempts: 0, history: [], createdAt: Date.now(), origin: x.origin || 'order', fingerprint: fp, joint: x.joint || null, proposal: x.proposal || null, waiting: null };
    this.store.insert('missions', m); this.log(m, 'CHIEF', `Mission created (${m.origin}). Supervisor ${this.P(m.supervisor).callsign}, commander ${this.P(m.captain).callsign}.`);
    this.send('CHIEF', m.supervisor, 'order', `${m.id}: ${m.objective}`, `${m.description}\n\nAcceptance:\n${m.acceptance.map(a => '- ' + a).join('\n')}`, m.id);
    this.claim(m); return m;
  }
  // a work claim in the shared registry so the Agent Council can see what Sentinel is working on
  // Locked read-modify-write of claims.json (store.mutateShared): only Sentinel's own entry for this mission
  // is added, updated or removed, so a council claim written meanwhile is never lost.
  claim(m, release = false, files = null) {
    try {
      return this.store.mutateShared('claims', cl => {
        const i = cl.findIndex(c => c.org === 'sentinel' && c.mission === m.id);
        if (release) { if (i >= 0) cl.splice(i, 1); return; }
        if (i < 0) cl.push({ org: 'sentinel', mission: m.id, project: m.project, objective: m.objective, joint: m.joint ? m.joint.id : null, files: (files || m.results?.diff?.files || []).slice(0, 50), at: Date.now() });
        else if (files) cl[i].files = files.slice(0, 50);
      });
    } catch (e) { this.store.audit('system', 'claim.error', { mission: m.id, release, error: e.message }); }
  }
  // cancel from inside the organization: stop the mission's running agents too
  cancel(m, by = 'USER', why = 'Cancelled by the user') { if (!this.alive(m)) return false; m.status = 'cancelled'; m.waiting = null; this.claim(m, true); for (const id of m.agents || []) { const a = this.P(id); if (a && a.assignment === m.id) a.assignment = null; } this.store.touch('personnel'); this.log(m, by, why); this.engine.killMission?.(m.id); return true; }

  // ---------- the mission worker ----------
  kick() { if (this.stopped) return; clearTimeout(this.kt); this.kt = setTimeout(() => this.work().catch(e => this.store.audit('system', 'worker.error', { error: e.message })), 50); }
  stop() { this.stopped = true; clearTimeout(this.kt); }
  // Synchronous from the readiness check to busy.add, so two passes can never start the same mission twice.
  async work() {
    if (this.engine.halted || this.stopped) return;
    const max = this.store.get('config').maxMissions || 2;
    for (const m of this.store.get('missions')) if (m.status === 'active' && !this.busy.has(m.id)) this.checkDeps(m);
    // an agent assigned to a mission that is no longer active (cancelled, failed elsewhere) is free again
    const act = new Set(this.store.get('missions').filter(m => m.status === 'active').map(m => m.id)); for (const p of this.store.get('personnel')) if (p.assignment && !act.has(p.assignment)) { p.assignment = null; this.store.touch('personnel'); }
    const ready = this.store.get('missions').filter(m => m.status === 'active' && !m.waiting && !this.busy.has(m.id) && (m.deps || []).every(d => (this.store.find('missions', d) || {}).status === 'complete')).sort((a, b) => (PRI[a.priority] ?? 1) - (PRI[b.priority] ?? 1) || a.createdAt - b.createdAt);
    for (const m of ready) { if (this.busy.size >= max) break; this.busy.add(m.id); Promise.resolve().then(() => this.step(m)).catch(e => this.fault(m, e)).finally(() => { this.busy.delete(m.id); this.kick(); }); }
  }
  // A dependency that will never complete must not block a mission forever. Research that was rejected,
  // failed or cancelled (or that no longer exists) is dropped and the mission proceeds without it;
  // a failed code dependency fails the dependent mission with the reason.
  checkDeps(m) {
    for (const d of [...(m.deps || [])]) {
      const x = this.store.find('missions', d); if (x && ['active', 'blocked', 'complete'].includes(x.status)) continue;
      if (!x || x.kind === 'research') { m.deps = m.deps.filter(y => y !== d); m.results.skippedDeps = [...(m.results.skippedDeps || []), d]; this.log(m, 'CHIEF', `Dependency ${d} ${x ? x.status : 'no longer exists'}; proceeding without it`); continue; }
      return this.fail(m, `Dependency ${d} ${x.status}: ${x.objective}`);
    }
  }
  fault(m, e) { if (!this.alive(m)) return; if (e.code === 'halted') { this.log(m, 'system', 'Paused: organization halted'); return; } if (e.code === 'budget') { m.waiting = 'budget'; this.log(m, 'COL-LOG', `Paused: ${e.message}`); this.send('COL-LOG', 'SUPREME', 'escalation', 'Budget reached', e.message, m.id); return; }
    m.faults = (m.faults || 0) + 1; this.log(m, 'system', `Error in ${m.stage}: ${e.message}`); if (m.faults >= 3) this.fail(m, `Repeated errors in ${m.stage}: ${e.message}`); }
  async step(m) {
    if (!this.alive(m)) return;
    if (m.stage === 'complete') { m.status = 'complete'; m.completedAt = m.completedAt || Date.now(); this.log(m, 'system', 'Recovered: mission had already completed'); return; }
    this.claim(m); // re-assert the work claim (it is released on fail/cancel; a retried mission needs it back)
    const fn = { investigation: this.investigate, evaluation: this.evaluate, planning: this.plan, delegation: this.delegate, execution: this.execute, testing: this.test, review: this.review }[m.stage];
    if (fn) await fn.call(this, m);
  }
  async investigate(m) {
    const pj = this.project(m.project); const roster = deptRoster(this.store, m.dept);
    const inv = roster.find(p => p.rank === 'SPECIALIST' && (p.profile === 'intel' || p.profile === 'research')) || this.P('AG-ARCH');
    const prior = this.store.get('missions').filter(x => x.project === m.project && x.status === 'complete').slice(-5).map(x => `${x.id}: ${x.objective}`).join('\n');
    const r = await this.engine.run(inv, `MISSION ${m.id}: ${m.objective}\n${m.description}\nAcceptance criteria:\n${m.acceptance.map(a => '- ' + a).join('\n')}\n${prior ? `Recently completed in this project:\n${prior}\n` : ''}\nInvestigate the codebase before anyone plans. Find the relevant files and current behaviour, the root cause or exact place a change belongs, risks, and how the result can be verified (which test command or check). Do not change anything.`,
      { cwd: pj.path, mission: m.id, purpose: 'investigate', expectJson: `{"findings":"what you found, with file:line references","files":["paths"],"verification":"how to prove it works","risks":"what could break","estimate":"S|M|L","feasible":true}` });
    if (!this.alive(m)) return; m.results.investigation = { by: inv.id, ...(r.json || {}), files: Array.isArray(r.json?.files) ? r.json.files : [] }; inv.perf.missions++;
    remember(this.store, inv.id, 'finding', `${m.id} (${pj.name}): ${String(r.json?.findings || '').slice(0, 500)}`, { project: m.project, mission: m.id, scope: 'dept' });
    this.send(inv.id, m.captain, 'report', `${m.id} investigation`, `${r.json?.findings || r.text}\n\nVerification: ${r.json?.verification || '-'}\nRisks: ${r.json?.risks || '-'}`, m.id);
    this.setStage(m, 'evaluation', inv.id, `Investigation done (${(r.json?.files || []).length} files, size ${r.json?.estimate || '?'}).`);
  }
  async evaluate(m) {
    const Col = this.P(m.supervisor); const inv = m.results.investigation || {};
    const r = await this.engine.run(Col, `You supervise ${m.id}: ${m.objective}\n${m.description}\nProposed acceptance criteria:\n${m.acceptance.map(a => '- ' + a).join('\n')}\nInvestigation by ${this.P(inv.by)?.callsign || 'intel'}:\n${inv.findings || '(none)'}\nVerification idea: ${inv.verification || '-'}\nRisks: ${inv.risks || '-'}\nRisk level so far: ${m.risk}. Attempts so far: ${m.attempts}.\n\nEvaluate as a senior officer. Approve only if it's worth doing, feasible and verifiable. You may tighten the acceptance criteria. Ask for research when a key question is unanswered, or ask the Agent Council for specialist deliberation when the design is genuinely contested. Mark risk high for changes to auth, secrets, data deletion, payments or architecture-wide refactors.`,
      { mission: m.id, purpose: 'evaluate', expectJson: `{"decision":"approve|revise|reject|research|council","reasoning":"...","acceptance":["final criteria"],"risk":"low|medium|high","researchQuestion":"if research","councilTopic":"if council"}` });
    if (!this.alive(m)) return; const j = r.json || {}; m.results.evaluation = { by: Col.id, ...j }; if (Array.isArray(j.acceptance) && j.acceptance.length) m.acceptance = j.acceptance.map(String).slice(0, 8); m.risk = raise(m.risk, j.risk);
    const risky = riskyPaths(m.results.investigation?.files || []); if (risky.length) { m.risk = 'high'; m.results.riskReasons = risky; }
    this.send(Col.id, 'CHIEF', 'review', `${m.id}: ${j.decision}`, j.reasoning, m.id);
    if (j.decision === 'reject') { m.status = 'rejected'; this.claim(m, true); this.setStage(m, 'evaluation', Col.id, `Rejected: ${j.reasoning}`); remember(this.store, Col.id, 'decision', `Rejected ${m.id} "${m.objective}": ${j.reasoning}`, { project: m.project, scope: 'org' }); if (m.proposal) this.store.update('proposals', m.proposal, { status: 'rejected', evaluation: j.reasoning }); return; }
    if (j.decision === 'revise' && m.attempts < 1) { m.attempts++; this.setStage(m, 'investigation', Col.id, `Sent back for another look: ${j.reasoning}`); m.description += `\nColonel's note: ${j.reasoning}`; return; }
    if (j.decision === 'research') { const rm = this.createMission({ objective: `Research: ${j.researchQuestion || m.objective}`, description: `Needed before ${m.id} can proceed. ${j.reasoning}`, project: m.project, department: 'rnd', kind: 'research', acceptance: ['Answers the question with evidence and a clear recommendation'], priority: m.priority, risk: 'low', origin: 'escalation' }); if (rm) { m.deps = [...(m.deps || []), rm.id]; this.setStage(m, 'planning', Col.id, `Waiting on research ${rm.id}`); } else this.setStage(m, 'planning', Col.id, 'Research already exists; proceeding'); return; }
    if (j.decision === 'council' && this.liaison) { const req = await this.liaison.requestCouncil({ topic: j.councilTopic || m.objective, project: m.project, mode: 'quick', mission: m.id, reason: j.reasoning }); if (!this.alive(m)) return; if (req.status === 'sent' || req.status === 'running') m.waiting = 'council'; m.results.councilRequest = req.id; this.setStage(m, 'planning', Col.id, `Asked the Agent Council (${req.id}); waiting for its answer`); return; }
    if (m.risk === 'high' && !m.highRiskApproved) { this.requestApproval('highrisk', m, `High-risk mission ${m.id}: ${m.objective}. ${j.reasoning || ''}${m.results.riskReasons ? ` Touches: ${m.results.riskReasons.map(r => `${r.file} (${r.why})`).join(', ')}.` : ''}`); m.waiting = 'approval'; }
    this.setStage(m, 'planning', Col.id, `Approved. ${j.reasoning || ''}`);
  }
  async plan(m) {
    const Cpt = this.P(m.captain); const pj = this.project(m.project);
    const pool = this.store.get('personnel').filter(p => p.status !== 'inactive' && ['SPECIALIST', 'PRIVATE'].includes(p.rank) && (m.kind === 'research' ? ['research'].includes(p.profile) : PROFILES[p.profile].write));
    if (!pool.length) return this.fail(m, `No active ${m.kind === 'research' ? 'research' : 'engineering'} agents are available to staff this mission. Recruit or reactivate one, then retry.`);
    const busyIds = new Set(this.store.get('missions').filter(x => x.status === 'active' && x.id !== m.id).flatMap(x => x.agents));
    const council = m.results.councilAnswer ? `\nAgent Council's recommendation:\n${m.results.councilAnswer.slice(0, 3000)}\n` : '';
    const research = (m.deps || []).map(d => this.store.find('missions', d)).filter(x => x && x.kind === 'research').map(x => `Research ${x.id}: ${(x.results.report || '').slice(0, 1500)}`).join('\n');
    const r = await this.engine.run(Cpt, `Organize ${m.id}: ${m.objective}\n${m.description}\nAcceptance:\n${m.acceptance.map(a => '- ' + a).join('\n')}\nInvestigation:\n${m.results.investigation?.findings || '-'}\n${research}${council}\nAVAILABLE PERSONNEL (id: callsign, specialization${busyIds.size ? ', * = busy on another mission' : ''}):\n${pool.map(p => `${p.id}: ${p.callsign}, ${p.specialization} (${p.skills.join(', ')})${busyIds.has(p.id) ? ' *' : ''}`).join('\n')}\n\nBreak this into 1 to 3 tasks done in order in one shared workspace. Pick the best-suited agent for each. Give file-level instructions. ${m.kind === 'code' ? `Say how to verify${pj.testCommand ? ` (the registered test command is: ${pj.testCommand})` : ''}.` : 'The output is a written report with a recommendation.'}`,
      { cwd: pj.path, mission: m.id, purpose: 'plan', expectJson: `{"tasks":[{"agent":"personnel id","instructions":"specific instructions","files":["paths"]}],"testPlan":"how this is verified"}` });
    if (!this.alive(m)) return; const tasks = (Array.isArray(r.json?.tasks) ? r.json.tasks : []).filter(t => t && t.instructions).slice(0, 3).map(t => ({ ...t, agent: pool.find(p => p.id === t.agent) ? t.agent : (pool.find(p => !busyIds.has(p.id)) || pool[0]).id }));
    if (!tasks.length) tasks.push({ agent: (pool.find(p => !busyIds.has(p.id)) || pool[0]).id, instructions: m.objective, files: [] });
    m.tasks = tasks; m.results.testPlan = r.json?.testPlan || ''; m.agents = [...new Set(tasks.map(t => t.agent))];
    this.send(Cpt.id, m.supervisor, 'report', `${m.id} plan`, tasks.map((t, i) => `${i + 1}. ${this.P(t.agent).callsign}: ${t.instructions}`).join('\n') + `\n\nVerification: ${m.results.testPlan}`, m.id);
    this.setStage(m, 'delegation', Cpt.id, `${tasks.length} task${tasks.length > 1 ? 's' : ''} planned for ${m.agents.map(a => this.P(a).callsign).join(', ')}`);
  }
  async delegate(m) {
    const pj = this.project(m.project);
    for (const t of m.tasks) { const a = this.P(t.agent); a.assignment = m.id; this.send(m.captain, a.id, 'order', `${m.id} task`, t.instructions, m.id); }
    this.store.touch('personnel');
    if (this.liaison) { const cf = this.liaison.conflicts(m); if (cf.length) { m.waiting = 'conflict'; this.log(m, 'LIAISON', `Waiting: the Agent Council is working on the same area (${cf.map(c => c.mission || c.objective).join(', ')})`); this.send('LIAISON', 'SUPREME', 'escalation', `${m.id} conflicts with council work`, cf.map(c => `${c.org}: ${c.objective} (${(c.files || []).join(', ')})`).join('\n'), m.id); return; } }
    if (m.kind === 'code') {
      if (!ws.isRepo(pj.path)) return this.fail(m, `${pj.path} is not a git repository, so Sentinel can't create an isolated workspace.`);
      const w = ws.createWorktree(this.store, pj, m.id); Object.assign(m, { worktree: w.path, branch: w.branch, baseSha: w.baseSha, base: w.base });
      if (pj.testCommand) { const b = await ws.runCommand(w.path, pj.testCommand, (pj.testTimeoutMin || 15) * 60e3, 4000, { loopback: !!pj.testLoopback }); if (!this.alive(m)) return; m.results.baseline = { ok: b.ok, code: b.code, ms: b.ms, tail: b.tail.slice(-1500) }; }
      this.setStage(m, 'execution', m.captain, `Workspace ${w.branch} created from ${w.base} @ ${w.baseSha.slice(0, 8)}${m.results.baseline ? `; baseline tests ${m.results.baseline.ok ? 'pass' : 'FAIL before any change'}` : ''}`);
    } else this.setStage(m, 'execution', m.captain, 'Research tasks assigned');
  }
  async execute(m) {
    const pj = this.project(m.project); const feedback = m.results.feedback ? `\nFEEDBACK FROM THE LAST ATTEMPT (fix this):\n${m.results.feedback}\n` : '';
    const work = [];
    for (const t of m.tasks) {
      const a = this.P(t.agent);
      if (m.kind === 'research') {
        const r = await this.engine.run(a, `Research task for ${m.id}: ${m.objective}\n${t.instructions}\n${feedback}Project context: ${pj.name} at ${pj.path}.\nWrite a concise report (markdown) that answers the question with evidence and ends with a concrete recommendation engineering can act on. Cite sources (URLs or file paths).`, { cwd: pj.path, mission: m.id, purpose: 'research', expectJson: `{"report":"markdown","recommendation":"one paragraph","sources":["..."]}` });
        if (!this.alive(m)) return; work.push({ agent: a.id, summary: String(r.json?.recommendation || ''), report: String(r.json?.report || r.text), sources: Array.isArray(r.json?.sources) ? r.json.sources : [] });
      } else {
        const r = await this.engine.run(a, `Task for ${m.id}: ${m.objective}\nYour instructions: ${t.instructions}\nFiles to start with: ${(t.files || []).join(', ') || 'see investigation'}\nAcceptance criteria for the whole mission:\n${m.acceptance.map(x => '- ' + x).join('\n')}\nInvestigation notes: ${m.results.investigation?.findings || '-'}\n${feedback}\nYou are in an isolated git worktree on branch ${m.branch}; edit files here only. Keep the change minimal and in the existing style.${pj.testCommand ? ` Run the tests with: ${pj.testCommand}` : ''} Do not commit; Sentinel commits for you.`,
          { cwd: m.worktree, mission: m.id, purpose: 'implement', testCommand: pj.testCommand, expectJson: `{"summary":"what you changed and why","filesChanged":["paths"],"testsRun":"what you ran and the result","blockers":"anything you could not do"}` });
        const sha = ws.commitAll(m.worktree, `${m.id}: ${String(r.json?.summary || t.instructions).slice(0, 72)}\n\nAgent: ${a.callsign} (${a.id})`);
        if (!this.alive(m)) return;
        work.push({ agent: a.id, summary: String(r.json?.summary || ''), claimed: r.json?.filesChanged || [], testsRun: r.json?.testsRun || '', blockers: r.json?.blockers || '', commit: sha, denials: r.denials.length });
        this.send(a.id, m.captain, 'report', `${m.id} task done`, `${r.json?.summary || r.text.slice(0, 500)}\nCommit: ${sha ? sha.slice(0, 8) : 'no changes'}${r.json?.blockers ? `\nBlockers: ${r.json.blockers}` : ''}`, m.id);
      }
      a.perf.missions++;
    }
    m.results.work = work;
    if (m.kind === 'research') { m.results.report = work.map(w => w.report).join('\n\n---\n\n'); this.setStage(m, 'review', m.captain, 'Research report written'); return; }
    const undone = ws.restorePaths(m.worktree, m.baseSha, PROTECTED);
    if (undone.length) { m.results.protectedUndone = [...new Set([...(m.results.protectedUndone || []), ...undone])]; this.log(m, 'COL-SEC', `Undid changes to protected paths (agents may not change them): ${undone.join(', ')}`); this.send('COL-SEC', 'SUPREME', 'escalation', `${m.id}: an agent changed protected files`, undone.join('\n'), m.id); }
    const d = ws.diffStat(m.worktree, m.baseSha); m.results.diff = { stat: d.stat.slice(-3000), files: d.files, tests: d.files.filter(isTestFile), risky: riskyPaths(d.files) };
    if (!d.files.length) { m.attempts++; if (m.attempts >= 3) return this.fail(m, 'Agents made no changes after 3 attempts.'); m.results.feedback = 'No files were changed. The mission requires an actual code change.'; this.setStage(m, 'execution', m.captain, 'No changes made; sending back'); return; }
    this.claim(m, false, d.files);
    const risky = m.results.diff.risky; if (undone.length) m.results.feedback = `Sentinel undid your changes to ${undone.join(', ')}: agents may not change ${PROTECTED.join(' or ')}.`;
    if (risky.length && !m.highRiskApproved) { m.risk = 'high'; this.requestApproval('highrisk', m, `${m.id} changed sensitive files: ${risky.map(r => `${r.file} (${r.why})`).join(', ')}. Approve to continue to testing and review.`); m.waiting = 'approval'; }
    this.setStage(m, 'testing', m.captain, `${d.files.length} file${d.files.length > 1 ? 's' : ''} changed${risky.length ? `; sensitive: ${risky.map(r => r.file).join(', ')}${m.highRiskApproved ? ' (high risk already approved)' : ' (waiting for your approval)'}` : ''}`);
  }
  async test(m) {
    const pj = this.project(m.project);
    if (!pj.testCommand) { m.results.tests = { ran: false, note: 'No test command registered for this project, so the change cannot be verified automatically.' }; this.setStage(m, 'review', 'COL-QA', m.results.tests.note); return; }
    const t = await ws.runCommand(m.worktree, pj.testCommand, (pj.testTimeoutMin || 15) * 60e3, 4000, { loopback: !!pj.testLoopback }); if (!this.alive(m)) return;
    const pre = m.results.baseline?.ok === false, target = this.targetsTests(m);
    m.results.tests = { ran: true, ok: t.ok, code: t.code, ms: t.ms, sandboxed: t.sandboxed, tail: t.tail.slice(-3000), baselineOk: m.results.baseline?.ok, targetsTests: target };
    this.store.audit('sentinel', 'tests.run', { mission: m.id, cmd: pj.testCommand, exit: t.code, sandboxed: t.sandboxed });
    // Failing tests go back to engineering, unless they already failed before the change AND fixing them
    // is not what this mission is for. A mission whose purpose is to make the tests pass can't hide behind
    // a failing baseline: the baseline failing is the very thing it has to fix.
    if (!t.ok && (!pre || target)) { m.attempts++; if (m.attempts >= 3) return this.fail(m, `Tests still failing after 3 attempts (exit ${t.code}).`); m.results.feedback = `The test command \`${pj.testCommand}\` failed (exit ${t.code}). Output tail:\n${t.tail.slice(-2000)}`; this.setStage(m, 'execution', 'CPT-QA', `Tests failed (exit ${t.code}); sent back to engineering`); return; }
    this.setStage(m, 'review', 'CPT-QA', t.ok ? `Tests pass (${pj.testCommand}, ${Math.round(t.ms / 1000)} s)` : `Tests fail, but they also failed before the change (pre-existing, and this mission isn't about them); review will judge. The result can't be marked verified.`);
  }
  // Is making the test suite pass part of this mission's purpose? (criteria like "npm test passes",
  // an event-driven "tests started failing" mission, or an objective about failing/broken tests)
  targetsTests(m) {
    const cmd = (this.project(m.project) || {}).testCommand || '';
    if (m.origin === 'event') return true;
    if (/\b(fail(ing|ed|s)?|broken|red|flaky)\s+(unit\s+|integration\s+)?(tests?|specs?|suite|build|ci)\b|\b(tests?|specs?|suite)\s+(are\s+|is\s+)?(fail(ing|s)?|broken)\b|\bmake\s+(the\s+)?tests?\s+pass/i.test(`${m.objective} ${m.description}`)) return true;
    return (m.acceptance || []).some(a => !/\b(existing|still|other|remaining)\b/i.test(a) && (/\b(tests?|specs?|suite|ci)\s+(now\s+)?(pass(es)?|succeeds?|green)\b/i.test(a) || (cmd && a.includes(cmd) && /pass|succeed|exit\s*0|green/i.test(a))));
  }
  async review(m) {
    const Q = this.P(m.kind === 'research' ? m.supervisor : 'COL-QA'); const pj = this.project(m.project);
    const evidence = m.kind === 'research' ? `REPORT:\n${(m.results.report || '').slice(0, 12000)}` : `DIFF (base ${m.baseSha.slice(0, 8)}):\n${ws.diffText(m.worktree, m.baseSha)}\n\nTEST EVIDENCE: ${m.results.tests?.ran ? `\`${pj.testCommand}\` exit ${m.results.tests.code}${m.results.baseline ? ` (before the change: exit ${m.results.baseline.code})` : ''}\n${m.results.tests.tail.slice(-1500)}` : m.results.tests?.note}${m.results.diff?.tests?.length ? `\nNOTE: this diff changes test files (${m.results.diff.tests.join(', ')}). Check the tests were not weakened to make them pass.` : ''}${(m.results.diff?.files || []).some(f => /(^|\/)package\.json$/.test(f)) ? '\nNOTE: this diff changes package.json (scripts or dependencies). Check the test command itself was not altered.' : ''}\nAGENT SUMMARIES:\n${(m.results.work || []).map(w => `${this.P(w.agent).callsign}: ${w.summary} | ran: ${w.testsRun}`).join('\n')}`;
    const r = await this.engine.run(Q, `Acceptance review of ${m.id}: ${m.objective}\nCriteria:\n${m.acceptance.map((a, i) => `${i + 1}. ${a}`).join('\n')}\n\n${evidence}\n\nJudge each criterion against the evidence only, not against what agents claim. Approve only if every criterion is met and nothing unrelated was changed.${m.kind === 'code' ? ' You may read files in the worktree to check.' : ''}`,
      { cwd: m.kind === 'code' ? m.worktree : pj.path, mission: m.id, purpose: 'acceptance review', expectJson: `{"verdict":"approve|changes","criteria":[{"criterion":"...","met":true,"evidence":"..."}],"issues":["what must change"]}` });
    if (!this.alive(m)) return; const j = r.json || {}; if (!Array.isArray(j.criteria)) j.criteria = []; if (!Array.isArray(j.issues)) j.issues = j.issues ? [String(j.issues)] : []; m.results.review = { by: Q.id, ...j };
    const allMet = Array.isArray(j.criteria) && j.criteria.length > 0 && j.criteria.every(c => c.met === true);
    // verified means the project's own tests pass after the change: a pre-existing failure is never "verified"
    const verified = m.kind === 'code' && m.results.tests?.ran === true && m.results.tests.ok === true;
    if (j.verdict === 'approve' && allMet) return this.complete(m, verified);
    m.attempts++; for (const w of m.results.work || []) this.P(w.agent).perf.rejectedWork++;
    if (m.attempts >= 3) return this.fail(m, `Review still not satisfied after 3 attempts: ${(j.issues || []).join('; ')}`);
    m.results.feedback = `Reviewer ${Q.callsign} asked for changes:\n${(j.issues || []).map(x => '- ' + x).join('\n')}\nUnmet criteria: ${(j.criteria || []).filter(c => !c.met).map(c => c.criterion).join('; ')}`;
    this.setStage(m, 'execution', Q.id, `Changes requested: ${(j.issues || []).join('; ').slice(0, 300)}`);
  }
  complete(m, verified) {
    if (!this.alive(m)) return;
    const pj = this.project(m.project);
    m.status = 'complete'; m.verified = verified; m.completedAt = Date.now(); m.waiting = null;
    for (const w of m.results.work || []) { const a = this.P(w.agent); if (!a) continue; if (verified) a.perf.verified++; if (verified && (m.origin === 'event' || /bug|fix|error|crash/i.test(m.objective))) a.perf.bugsFixed++; if (a.assignment === m.id) a.assignment = null; remember(this.store, a.id, 'lesson', `${m.id} succeeded: ${String(w.summary || '').slice(0, 300)}${m.results.feedback ? ` | Earlier feedback that mattered: ${m.results.feedback.slice(0, 200)}` : ''}`, { project: m.project, mission: m.id }); }
    this.store.touch('personnel'); this.claim(m, true);
    const D = this.store.find('departments', m.dept); if (D) { D.history.push({ mission: m.id, outcome: m.kind === 'research' ? 'reviewed' : verified ? 'verified' : 'unverified', at: Date.now() }); this.store.touch('departments'); }
    if (m.proposal) this.store.update('proposals', m.proposal, { status: 'done', mission: m.id });
    const why = m.kind === 'research' ? 'Complete: research report accepted by its supervisor' : verified ? 'Complete and verified: acceptance review passed with test evidence' : `Complete, but NOT automatically verified (${m.results.tests?.ran ? 'the test command still fails' : 'no test command'}). Check it yourself before merging.`;
    this.setStage(m, 'complete', m.results.review?.by || 'COL-QA', why);
    if (m.kind === 'research') { const rep = { id: this.store.nextId('RPT'), kind: 'research', mission: m.id, project: m.project, title: m.objective, body: m.results.report, by: m.agents, at: Date.now() }; this.store.insert('reports', rep); publishIntel(this.store, rep.id, m.objective, m.results.report || '', { from: m.agents.join(','), project: m.project, mission: m.id }); }
    else {
      const t = m.results.tests || {}, b = m.results.baseline, diff = m.results.diff || {};
      const tests = !t.ran ? ' NOT verified: no test command is registered.' : t.ok ? (b && b.ok === false ? ` Tests pass (they FAILED before the change, exit ${b.code}).` : ' Tests pass.') : ` NOT verified: tests still FAIL (exit ${t.code})${b && b.ok === false ? `; they also failed before the change (exit ${b.code})` : ''}.`;
      const warn = [diff.tests?.length ? `changes test files (${diff.tests.slice(0, 5).join(', ')})` : '', (diff.files || []).some(f => /(^|\/)package\.json$/.test(f)) ? 'changes package.json' : '', diff.risky?.length ? `touches sensitive files (${diff.risky.map(r => r.file).slice(0, 5).join(', ')})` : ''].filter(Boolean);
      this.requestApproval('merge', m, `Merge ${m.branch} into ${m.base} of ${pj ? pj.name : m.project}. ${(diff.files || []).length} files changed.${tests}${warn.length ? ` Review carefully: it ${warn.join('; ')}.` : ''}`);
    }
    this.send(m.supervisor, 'SUPREME', 'report', `${m.id} complete`, `${m.objective}\n${verified ? 'Verified.' : 'Not automatically verified.'}`, m.id);
    if (m.joint && this.liaison) this.liaison.jointProgress(m);
  }
  fail(m, why) {
    if (!this.alive(m)) return;
    m.status = 'failed'; m.waiting = null; m.failedAt = Date.now(); this.claim(m, true);
    for (const id of m.agents || []) { const a = this.P(id); if (!a) continue; a.perf.failed++; if (a.assignment === m.id) a.assignment = null; remember(this.store, a.id, 'lesson', `${m.id} failed: ${String(why).slice(0, 300)}`, { project: m.project, mission: m.id }); }
    this.store.touch('personnel'); this.setStage(m, m.stage, 'system', `Failed: ${why}`);
    if (m.proposal) this.store.update('proposals', m.proposal, { status: 'failed', mission: m.id });
    this.send(m.supervisor, 'CHIEF', 'escalation', `${m.id} failed`, why, m.id);
  }
  // retry a failed or cancelled mission from the stage where it stopped
  retry(m, by = 'USER') {
    if (!['failed', 'cancelled'].includes(m.status)) throw new Error('Only failed or cancelled missions can be retried');
    Object.assign(m, { status: 'active', attempts: 0, faults: 0, waiting: null }); if (m.stage === 'complete') m.stage = 'review';
    if (m.proposal) this.store.update('proposals', m.proposal, { status: 'mission' });
    this.claim(m); this.log(m, by, 'Retried by the user'); this.kick(); return m;
  }

  // ---------- approvals: the user stays the ultimate authority ----------
  requestApproval(action, m, detail) {
    const ex = this.store.get('approvals').find(a => a.status === 'pending' && a.action === action && a.mission === (m && m.id)); if (ex) return ex;
    const a = { id: this.store.nextId('A'), action, mission: m ? m.id : null, detail, status: 'pending', requestedBy: m ? m.supervisor : 'SUPREME', at: Date.now() };
    this.store.insert('approvals', a); this.store.audit(a.requestedBy, 'approval.requested', { id: a.id, action, mission: a.mission }); return a;
  }
  // The action runs first and the approval is recorded only if it succeeded: a merge that fails
  // (dirty checkout, conflict) stays pending so the user can fix the cause and approve again.
  decide(id, approve, by = 'USER', note = '') {
    const a = this.store.find('approvals', id); if (!a || a.status !== 'pending') throw new Error('No pending approval with that id');
    const m = a.mission && this.store.find('missions', a.mission); let result = null;
    if (approve) {
      if (a.action === 'merge' && m) {
        if (m.status !== 'complete') throw new Error(`${m.id} is ${m.status}, not complete: it can't be merged`);
        if (m.merge && !m.merge.reverted) throw new Error(`${m.id} is already merged`);
        const pj = this.project(m.project); if (!pj) throw new Error(`Project ${m.project} is not registered any more`);
        const r = ws.mergeBranch(pj, m.branch, `Merge ${m.id}: ${m.objective}\n\nVerified by Sentinel Command: ${m.verified ? 'tests passed and acceptance review approved' : 'acceptance review only'}`); m.merge = { ...r, at: Date.now() }; ws.removeWorktree(pj, m.worktree); this.log(m, by, `Merged into ${m.base}: ${r.before.slice(0, 8)} → ${r.after.slice(0, 8)}`); result = r;
      }
      if (a.action === 'rollback' && m) {
        if (!m.merge || m.merge.reverted) throw new Error('Nothing to roll back');
        const pj = this.project(m.project); if (!pj) throw new Error(`Project ${m.project} is not registered any more`);
        const sha = ws.revertMerge(pj, m.merge.after); m.merge.reverted = sha; this.log(m, by, `Rolled back with revert commit ${sha.slice(0, 8)}`); result = { revert: sha };
      }
    }
    a.status = approve ? 'approved' : 'denied'; a.decidedAt = Date.now(); a.note = note; this.store.touch('approvals'); this.store.audit(by, 'approval.' + a.status, { id, action: a.action, mission: a.mission });
    // council-originated work never starts on the council's word alone: the user approves it first
    if (m && a.action === 'council' && this.alive(m)) { if (approve) { m.waiting = null; m.councilApproved = true; this.log(m, by, 'Council-originated mission approved by the user'); this.kick(); } else this.cancel(m, by, 'Council-originated mission declined by the user'); }
    if (m && a.action === 'highrisk' && this.alive(m)) { if (approve) { m.waiting = null; m.highRiskApproved = true; this.log(m, by, 'High-risk mission approved by the user'); this.kick(); } else this.cancel(m, by, 'High-risk mission denied by the user'); }
    this.store.touch('missions'); return { approval: a, result };
  }

  // ---------- performance and organizational development ----------
  performanceReport() {
    const ms = this.store.get('missions'), ppl = this.store.get('personnel');
    const by = s => ms.filter(m => m.status === s).length;
    const depts = this.store.get('departments').map(d => { const dm = ms.filter(m => m.dept === d.id); return { id: d.id, name: d.name, missions: dm.length, complete: dm.filter(m => m.status === 'complete').length, verified: dm.filter(m => m.verified).length, failed: dm.filter(m => m.status === 'failed').length, active: dm.filter(m => m.status === 'active').length }; });
    const agents = ppl.map(p => ({ id: p.id, callsign: p.callsign, rank: p.rank, dept: p.dept, status: p.status, ...p.perf, score: score(p) })).sort((a, b) => b.score - a.score);
    const recs = [];
    for (const a of agents) { if (a.rank === 'SPECIALIST' && a.failed >= 3 && a.failed > a.verified) recs.push(`Retrain or reassign ${a.callsign}: ${a.failed} failed vs ${a.verified} verified missions.`); if (a.rank === 'SPECIALIST' && a.verified >= 5 && a.failed === 0) recs.push(`${a.callsign} is reliable (${a.verified} verified, 0 failed): consider promotion to Lieutenant.`); if (a.runs > 20 && a.verified === 0 && !['command', 'intel', 'research'].includes((ppl.find(p => p.id === a.id) || {}).profile)) recs.push(`${a.callsign} has ${a.runs} runs and no verified work: costs without results.`); }
    for (const d of depts) if (d.active >= 4) recs.push(`${d.name} has ${d.active} active missions: consider recruiting or moving work.`);
    const spend = this.store.get('meta').spend || {}; const total = Object.values(spend).reduce((a, b) => a + b, 0); const verifiedN = ms.filter(m => m.verified).length;
    return { at: Date.now(), totals: { missions: ms.length, active: by('active'), complete: by('complete'), verified: verifiedN, failed: by('failed'), rejected: by('rejected'), proposals: this.store.get('proposals').length, spendUsd: +total.toFixed(2), costPerVerified: verifiedN ? +(total / verifiedN).toFixed(2) : null }, depts, agents, recommendations: recs };
  }
}
// Rewards verified improvements, not activity: reports and runs earn nothing by themselves.
export function score(p) { const f = p.perf; return f.verified * 10 + f.bugsFixed * 4 + f.proposalsAccepted * 3 - f.failed * 6 - f.rejectedWork * 2; }
