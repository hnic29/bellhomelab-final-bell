import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONTROLS, PHASES } from './controls.js';
import { sha256 } from './ledger.js';

/*
 Connector contract (see src/connectors/demo.js for the smallest example):
   id, name, kind
   listUsers()               -> [{ username, display?, note? }]
   inspect(username)         -> { found, enabled, groups[], credentials[], grants[] }
   steps(phase, username, snapshot) -> [{ action, target, run() }]   phase is 'silence' | 'strip'
 Connectors only describe steps; the engine decides whether to run them, so a dry run can never mutate anything.
*/

const residue = (s) => s.found && (s.enabled || s.groups.length || s.credentials.length || s.grants.length);

export async function* offboard({ username, dryRun = false, reason = '', operator = 'unknown', connectors, ledger, evidenceDir, notify, mode }) {
  const startedAt = new Date().toISOString();
  const runId = `fb-${startedAt.replace(/\D/g, '').slice(0, 14)}-${randomBytes(3).toString('hex')}`;
  const actions = [];
  const record = (phase, c, a) => {
    const rec = { phase, system: c?.id ?? 'final-bell', systemName: c?.name ?? 'Final Bell', ts: new Date().toISOString(), ...a };
    actions.push(rec);
    return { type: 'action', ...rec };
  };

  yield { type: 'start', runId, username, dryRun };

  // Discovery: before-snapshot of every system the person exists on.
  const targets = [];
  const unreachable = [];
  for (const c of connectors) {
    try {
      const snapshot = await c.inspect(username);
      if (snapshot.found) targets.push({ c, snapshot });
    } catch (e) {
      unreachable.push({ c, error: e.message });
    }
  }
  if (!targets.length && !unreachable.length) throw new Error(`No account named "${username}" on any connected system.`);

  for (const phase of ['silence', 'strip']) {
    yield { type: 'phase', phase, status: 'start' };
    if (phase === 'silence') for (const { c, error } of unreachable) yield record(phase, c, { action: 'Reach system', target: c.name, status: 'failed', detail: error });
    for (const { c, snapshot } of targets) {
      for (const step of c.steps(phase, username, snapshot)) {
        let status = 'planned', detail;
        if (!dryRun) {
          try { await step.run(); status = 'done'; } catch (e) { status = 'failed'; detail = e.message; }
        }
        yield record(phase, c, { action: step.action, target: step.target, status, detail });
      }
    }
    yield { type: 'phase', phase, status: 'done' };
  }

  // Seal: re-inspect so the evidence shows the end state, not just what we attempted.
  yield { type: 'phase', phase: 'seal', status: 'start' };
  const after = [];
  if (!dryRun) {
    for (const { c } of targets) {
      try {
        const snapshot = await c.inspect(username);
        after.push({ system: c.id, ...snapshot });
        yield record('seal', c, residue(snapshot)
          ? { action: 'Verify end state', target: username, status: 'failed', detail: 'Access still present after revocation' }
          : { action: 'Verify end state', target: username, status: 'done', detail: 'Disabled, no groups, credentials or grants' });
      } catch (e) {
        yield record('seal', c, { action: 'Verify end state', target: username, status: 'failed', detail: e.message });
      }
    }
  }

  const failed = () => actions.filter((a) => a.status === 'failed').length;
  const controls = [...new Set(PHASES.flatMap((p) => p.controls))];
  const report = {
    schema: 'bellhomelab.final-bell/evidence@1',
    runId, mode, dryRun, username, operator, reason, startedAt,
    systems: targets.map(({ c }) => ({ id: c.id, name: c.name, kind: c.kind })),
    before: targets.map(({ c, snapshot }) => ({ system: c.id, ...snapshot })),
    after,
    actions,
    controls: Object.fromEntries(controls.map((id) => [id, { ...CONTROLS[id], phases: PHASES.filter((p) => p.controls.includes(id)).map((p) => p.id) }])),
  };

  const dir = join(evidenceDir, startedAt.slice(0, 10));
  const file = join(dir, `${runId}.json`);
  const shown = `${startedAt.slice(0, 10)}/${runId}.json`; // never surface the server's absolute path in the UI
  try {
    mkdirSync(dir, { recursive: true });
    report.status = dryRun ? 'dry-run' : failed() ? 'partial' : 'complete';
    report.sealedAt = new Date().toISOString();
    report.statement = statement(report);
    const body = JSON.stringify(report, null, 2);
    writeFileSync(file, body, { flag: 'wx' });
    report.evidence = { file, sha256: sha256(body) };
    yield record('seal', null, { action: 'Write evidence file', target: shown, status: 'done', detail: `sha256 ${report.evidence.sha256.slice(0, 16)}…` });
  } catch (e) {
    yield record('seal', null, { action: 'Write evidence file', target: shown, status: 'failed', detail: e.message });
  }
  yield { type: 'phase', phase: 'seal', status: 'done' };

  // Sound: ledger first (the record must exist even if the alert fails), then notify.
  yield { type: 'phase', phase: 'sound', status: 'start' };
  const count = (s) => actions.filter((a) => a.status === s).length;
  const summary = { done: count('done'), planned: count('planned'), failed: failed() };
  report.status = dryRun ? 'dry-run' : summary.failed ? 'partial' : 'complete';
  const entry = ledger.append({
    type: dryRun ? 'dry-run' : 'offboard', runId, username, operator, reason, status: report.status,
    systems: report.systems.map((s) => s.id), summary, evidence: report.evidence ?? null,
  });
  yield record('sound', null, { action: 'Append ledger entry', target: `#${entry.seq}`, status: 'done', detail: `hash ${entry.hash.slice(0, 16)}…` });
  try {
    const sent = await notify?.({ ...report, summary });
    yield record('sound', null, sent?.length
      ? { action: 'Send alert', target: sent.join(', '), status: 'done' }
      : { action: 'Send alert', target: 'none configured', status: 'skipped' });
  } catch (e) {
    yield record('sound', null, { action: 'Send alert', target: 'notifier', status: 'failed', detail: e.message });
  }
  yield { type: 'phase', phase: 'sound', status: 'done' };

  yield { type: 'report', report: { ...report, summary, ledger: { seq: entry.seq, hash: entry.hash } } };
}

function statement(r) {
  const names = r.systems.map((s) => s.name).join(', ') || 'no reachable systems';
  const day = r.startedAt.slice(0, 10);
  if (r.dryRun) return `Dry run on ${day} for "${r.username}": the listed actions were planned against ${names} and nothing was changed.`;
  const tail = r.status === 'complete'
    ? 'Each system was re-inspected afterwards and showed the account disabled with no remaining groups, credentials or grants.'
    : 'One or more actions failed or left residual access; see the action list. This run does not by itself demonstrate full revocation.';
  return `On ${day}, operator "${r.operator}" offboarded "${r.username}" from ${names}. Sign-in was disabled, authenticators were revoked and group and resource access was removed, supporting NIST SP 800-53 Rev 5 AC-2 and PS-4. ${tail} This file is hash-referenced from the Final Bell ledger.`;
}
