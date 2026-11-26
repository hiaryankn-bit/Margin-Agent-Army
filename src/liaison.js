// Inter-organizational coordination with the Agent Council (the agentic-council Claude Code plugin).
// The two organizations stay independent: Sentinel never edits council files or decisions, and the
// council never edits Sentinel's. They meet in the shared ecosystem folder (~/.agent-ecosystem):
//   requests.json  structured requests and responses between the two organizations
//   claims.json    who is working on what, to prevent conflicting or duplicated work
//   projects.json  the project registry, owned by neither
//   intel/         shared findings, each file signed by its author organization
//   inbox/         messages from the council's envoy skill to Sentinel
// Sentinel asks the council by running a council session in the project with Claude Code; the
// council's own records stay in <project>/.claude/council/sessions/, which Sentinel only reads.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { remember, fingerprint, similar } from './memory.js';

export class Liaison {
  constructor(store, engine, command) { this.store = store; this.engine = engine; this.cmd = command; command.liaison = this; }
  requests() { return this.store.reloadShared('requests'); }
  #save() { this.store.touch('requests'); this.store.flush(); }
  #newReq(o) { const reqs = this.requests(); const id = `X-${String(reqs.length + 1).padStart(4, '0')}`; const r = { id, at: Date.now(), status: 'sent', history: [], ...o }; reqs.push(r); this.#save(); return r; }
  #hist(r, who, note) { r.history.push({ at: Date.now(), who, note: String(note).slice(0, 400) }); this.#save(); }

  // ---- Sentinel → Council ----
  async requestCouncil({ topic, project, mode = 'quick', mission = null, reason = '', type = 'deliberation' }) {
    const pj = this.cmd.project(project); if (!pj) throw new Error('Unknown project');
    const dup = this.requests().find(r => r.from === 'sentinel' && ['sent', 'running'].includes(r.status) && r.project === project && similar(fingerprint(r.topic), fingerprint(topic)) >= .8);
    if (dup) return dup;
    const r = this.#newReq({ from: 'sentinel', to: 'council', type, mode, topic, project, mission, reason, requestedBy: 'LIAISON', responsibilities: { council: 'Deliberate and recommend', sentinel: mission ? 'Implement, test and verify' : 'Act on the recommendation if approved' } });
    this.cmd.send('LIAISON', 'SUPREME', 'liaison', `Request ${r.id} sent to the Agent Council`, `${topic}\nMode: ${mode}. Reason: ${reason}`, mission);
    this.store.audit('LIAISON', 'council.request', { id: r.id, project, mode, mission });
    this.#runCouncil(r, pj).catch(e => { r.status = 'failed'; r.error = e.message; this.#hist(r, 'sentinel', `Could not reach the council: ${e.message}`); this.#unblock(r, `The Agent Council could not be reached (${e.message}). Proceeding without it.`); });
    return r;
  }
  // The council runs as its own Claude Code session with its own plugin, agents and records.
  async #runCouncil(r, pj) {
    if (this.engine.halted) throw new Error('Organization halted');
    const bin = this.engine.cfg().bin; const before = new Set(this.#sessions(pj).map(s => s.slug));
    const flag = { brainstorm: '--brainstorm', quick: '--quick', audit: '--audit', deep: '' }[r.mode] ?? '--quick';
    const prompt = `/agentic-council:council ${flag} ${r.topic}\n\n(Request ${r.id} from Sentinel Command, a separate organization. Context: ${r.reason || 'none'}. Deliberate independently; you may disagree with Sentinel. If you want Sentinel to implement something, say so in your plan.)`;
    r.status = 'running'; this.#hist(r, 'sentinel', 'Council session started');
    const args = ['-p', prompt, '--output-format', 'json', '--permission-mode', 'dontAsk', '--max-turns', '80', '--allowedTools', 'Task', 'Agent', 'Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch', 'TodoWrite', 'Write(.claude/council/**)', 'Edit(.claude/council/**)', 'Bash(python3:*)', 'Bash(mkdir:*)', '--disallowedTools', 'Bash(git push:*)', 'Bash(rm -rf:*)'];
    const out = await new Promise(res => { let s = ''; const ch = spawn(bin, args, { cwd: pj.path, stdio: ['ignore', 'pipe', 'pipe'] }); const t = setTimeout(() => ch.kill('SIGTERM'), 60 * 60e3); ch.stdout.on('data', b => s += b); ch.on('error', e => { clearTimeout(t); res({ code: -1, s: e.message }); }); ch.on('close', code => { clearTimeout(t); res({ code, s }); }); });
    let d = {}; try { d = JSON.parse(out.s.trim().split('\n').pop()); } catch { }
    const cost = d.total_cost_usd || 0; const m = this.store.get('meta'); m.spend = m.spend || {}; const day = new Date().toISOString().slice(0, 10); m.spend[day] = (m.spend[day] || 0) + cost; this.store.touch('meta');
    if (out.code !== 0 || d.is_error) throw new Error(String(d.result || out.s).slice(0, 300));
    const fresh = this.#sessions(pj).filter(s => !before.has(s.slug)); const sess = fresh[fresh.length - 1];
    r.status = 'answered'; r.response = { summary: String(d.result || '').slice(0, 6000), session: sess ? sess.dir : null, files: sess ? sess.files : [], costUsd: cost, at: Date.now() };
    this.#hist(r, 'council', 'Council answered'); this.#intake(r);
  }
  #intake(r) {
    remember(this.store, 'LIAISON', 'finding', `Agent Council on "${r.topic.slice(0, 100)}": ${r.response.summary.slice(0, 500)}`, { project: r.project, scope: 'org', tags: ['council'] });
    this.cmd.send('LIAISON', 'SUPREME', 'liaison', `Agent Council answered ${r.id}`, r.response.summary.slice(0, 3000), r.mission);
    this.#unblock(r, r.response.summary);
  }
  #unblock(r, answer) { if (!r.mission) return; const m = this.store.find('missions', r.mission); if (!m) return; m.results.councilAnswer = answer; if (m.waiting === 'council') m.waiting = null; this.cmd.log(m, 'LIAISON', `Agent Council input received (${r.id})`); this.cmd.kick(); }
  #sessions(pj) { const dir = path.join(pj.path, '.claude', 'council', 'sessions'); try { return fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => { const d = path.join(dir, e.name); let files = []; try { files = fs.readdirSync(d).filter(f => /\.(md|json)$/.test(f)); } catch { } return { slug: e.name, dir: d, files, mtime: fs.statSync(d).mtimeMs }; }).sort((a, b) => a.mtime - b.mtime); } catch { return []; } }
  readSession(dir, max = 12000) { let out = ''; try { for (const f of fs.readdirSync(dir).filter(f => /synthesis|plan|design|verdict|summary|prd/i.test(f) && /\.md$/.test(f))) { out += `\n## ${f}\n` + fs.readFileSync(path.join(dir, f), 'utf8'); if (out.length > max) break; } } catch { } return out.slice(0, max); }

  // ---- Council → Sentinel ----
  // 1) messages the council's envoy skill drops into the shared inbox
  async pollInbox() {
    const dir = path.join(this.store.shared, 'inbox'); const done = path.join(dir, 'processed'); fs.mkdirSync(done, { recursive: true });
    for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.json'))) {
      const fp = path.join(dir, f); let msg; try { msg = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { fs.renameSync(fp, path.join(done, f + '.invalid')); continue; }
      fs.renameSync(fp, path.join(done, f));
      try { await this.handleInbound(msg); } catch (e) { this.store.audit('LIAISON', 'inbox.error', { file: f, error: e.message }); }
    }
  }
  async handleInbound(msg) {
    if (msg.type === 'response' && msg.ref) { const r = this.requests().find(x => x.id === msg.ref); if (r) { r.status = 'answered'; r.response = { summary: String(msg.body || '').slice(0, 6000), at: Date.now(), via: 'envoy' }; this.#hist(r, 'council', 'Answered through the envoy'); this.#intake(r); } return; }
    if (msg.type === 'review' && msg.ref) { const r = this.requests().find(x => x.id === msg.ref); if (r) { r.review = { verdict: msg.verdict || 'comment', body: msg.body, at: Date.now() }; r.status = 'reviewed'; this.#hist(r, 'council', `Independent review: ${msg.verdict || 'comment'}`); this.cmd.send('LIAISON', 'SUPREME', 'review', `Council review of ${r.id}`, msg.body || '', r.mission); } return; }
    const r = this.#newReq({ from: 'council', to: 'sentinel', type: msg.type || 'finding', topic: msg.title || 'Council finding', body: msg.body || '', project: msg.project || null, priority: msg.priority || 'P2', councilSession: msg.session || null, councilRep: msg.author || 'Steward', status: 'received' });
    this.store.audit('LIAISON', 'council.inbound', { id: r.id, type: r.type, project: r.project });
    return this.evaluateInbound(r);
  }
  // The receiving organization evaluates the request before agreeing to anything.
  async evaluateInbound(r) {
    const S = this.cmd.P('SUPREME'); const pj = this.cmd.project(r.project) || this.cmd.projects()[0];
    const claims = this.store.reloadShared('claims').filter(c => c.project === (pj && pj.id));
    const res = await this.engine.run(S, `The Agent Council (an independent organization, not under your command) sent request ${r.id}:\nType: ${r.type}\nTitle: ${r.topic}\n${r.body}\nProject: ${pj ? pj.name : 'unspecified'}\nCurrent work claims on this project:\n${claims.map(c => `- ${c.org} ${c.mission}: ${c.objective}`).join('\n') || '- none'}\n\nSITUATION\n${this.cmd.situation()}\n\nDecide: accept (Sentinel will implement and verify), decline (say why: duplicate, not worth it, conflicts, too risky), or clarify (what you need from the council). If accepting, define the split of responsibilities and acceptance criteria both sides can agree on.`,
      { purpose: 'evaluate council request', expectJson: `{"decision":"accept|decline|clarify","reason":"...","responsibilities":{"council":"...","sentinel":"..."},"acceptance":["..."],"objective":"mission objective if accepted","priority":"P1-P4","risk":"low|medium|high"}` });
    const j = res.json || {}; r.decision = j; r.status = j.decision === 'accept' ? 'accepted' : j.decision === 'decline' ? 'declined' : 'clarification-needed'; this.#hist(r, 'sentinel', `${j.decision}: ${j.reason || ''}`);
    this.cmd.send('SUPREME', 'LIAISON', 'order', `Council request ${r.id}: ${j.decision}`, j.reason || '');
    if (j.decision === 'accept' && pj) {
      const jid = `J-${r.id.slice(2)}`; r.joint = jid; r.responsibilities = j.responsibilities || { council: 'Analysis', sentinel: 'Implementation and verification' };
      const m = this.cmd.createMission({ objective: j.objective || r.topic, description: `Joint mission ${jid} with the Agent Council.\n${r.body}`, project: pj.id, department: 'swe', kind: 'code', acceptance: j.acceptance || ['The council\'s finding is resolved', 'Existing tests still pass'], priority: j.priority || r.priority || 'P2', risk: j.risk || 'medium', origin: 'council', joint: { id: jid, request: r.id, councilSupervisor: r.councilRep || 'Steward', sentinelSupervisor: 'COL-ENG' } });
      if (m) { r.mission = m.id; m.results.councilAnswer = r.body; this.#save(); this.cmd.kick(); }
      else { r.status = 'declined'; r.decision.reason = 'Duplicates work already underway'; this.#save(); }
    }
    return r;
  }
  // 2) new council sessions found in registered projects become shared intelligence
  scanSessions() {
    const meta = this.store.get('meta'); meta.seenSessions = meta.seenSessions || {};
    for (const pj of this.cmd.projects()) for (const s of this.#sessions(pj)) {
      const key = `${pj.id}:${s.slug}`; if (meta.seenSessions[key]) continue; meta.seenSessions[key] = Date.now(); this.store.touch('meta');
      if (this.requests().some(r => r.response && r.response.session === s.dir)) continue; // our own request
      const body = this.readSession(s.dir, 4000);
      const intel = this.store.reloadShared('intel'); intel.push({ id: `council-${s.slug}`, org: 'council', title: `Council session: ${s.slug}`, file: s.dir, project: pj.id, at: Date.now() }); this.store.touch('intel');
      remember(this.store, 'LIAISON', 'finding', `Council session "${s.slug}" in ${pj.name}: ${body.replace(/\s+/g, ' ').slice(0, 400)}`, { project: pj.id, scope: 'org', tags: ['council'] });
      this.cmd.send('LIAISON', 'SUPREME', 'liaison', `The Agent Council held a session: ${s.slug}`, `${pj.name}. Its records are in ${s.dir} (read-only for Sentinel).\n\n${body.slice(0, 1500)}`);
    }
  }
  // ---- joint mission progress and independent review ----
  jointProgress(m) {
    const r = this.requests().find(x => x.mission === m.id); if (!r) return;
    r.progress = { stage: m.stage, status: m.status, verified: !!m.verified, at: Date.now() }; this.#hist(r, 'sentinel', `${m.id} ${m.status}${m.verified ? ' (verified)' : ''}`);
    const f = path.join(this.store.shared, 'intel', `sentinel-${m.id}.md`);
    fs.writeFileSync(f, `---\nfrom: sentinel\njoint: ${m.joint ? m.joint.id : ''}\nrequest: ${r.id}\nproject: ${m.project}\n---\n# ${m.objective}\n\nStatus: ${m.status}${m.verified ? ', verified by tests and acceptance review' : ''}.\nBranch: ${m.branch || '-'}\nFiles: ${(m.results.diff?.files || []).join(', ')}\n\nAcceptance review:\n${(m.results.review?.criteria || []).map(c => `- ${c.met ? 'met' : 'NOT met'}: ${c.criterion} (${c.evidence})`).join('\n')}\n\nThe Agent Council can review this independently and reply with a "review" message referencing ${r.id}.\n`);
    if (m.status === 'complete' && (this.store.get('config').jointReview ?? true) && m.kind === 'code') this.requestCouncil({ topic: `Independent review of Sentinel's implementation for ${r.id}: ${m.objective}. Branch ${m.branch}, files: ${(m.results.diff?.files || []).slice(0, 12).join(', ')}`, project: m.project, mode: 'audit', type: 'review', reason: `Joint mission ${m.joint?.id || ''}: agreed independent review of the result` }).catch(() => { });
  }
  conflicts(m) { const files = new Set(m.results.investigation?.files || []); return this.store.reloadShared('claims').filter(c => c.org !== 'sentinel' && c.project === m.project && (!c.files || !c.files.length || c.files.some(f => files.has(f)))); }
}
