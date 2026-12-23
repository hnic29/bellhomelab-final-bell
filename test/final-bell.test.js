import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { demoLab } from '../src/connectors/demo.js';
import { proxmox } from '../src/connectors/proxmox.js';
import { synology } from '../src/connectors/synology.js';
import { offboard } from '../src/engine.js';
import { Ledger, sha256 } from '../src/ledger.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'final-bell-'));

async function run(opts) {
  const dir = tmp();
  const ledger = new Ledger(join(dir, 'ledger.jsonl'));
  const events = [];
  for await (const ev of offboard({ ledger, evidenceDir: join(dir, 'evidence'), mode: 'demo', operator: 'test', ...opts })) events.push(ev);
  return { events, ledger, report: events.at(-1).report };
}

test('live run strips every system and verifies the end state', async () => {
  const { connectors } = demoLab();
  const { report, ledger } = await run({ username: 'dana.whitlock', dryRun: false, connectors });
  assert.equal(report.status, 'complete');
  assert.equal(report.systems.length, 7);
  assert.equal(report.summary.failed, 0);
  for (const c of connectors) {
    const s = await c.inspect('dana.whitlock');
    assert.deepEqual([s.enabled, s.groups, s.credentials, s.grants], [false, [], [], []], c.name);
  }
  // Evidence on disk matches the hash the ledger vouches for.
  assert.equal(sha256(readFileSync(report.evidence.file, 'utf8')), ledger.entries()[0].evidence.sha256);
  assert.ok((await connectors[0].inspect('theo.park')).enabled, 'other users untouched');
});

test('dry run plans everything and changes nothing', async () => {
  const { connectors } = demoLab();
  const before = await connectors[0].inspect('theo.park');
  const { report } = await run({ username: 'theo.park', dryRun: true, connectors });
  assert.equal(report.status, 'dry-run');
  assert.ok(report.summary.planned > 0);
  assert.ok(report.actions.every((a) => a.phase !== 'silence' && a.phase !== 'strip' || a.status === 'planned'));
  assert.deepEqual(await connectors[0].inspect('theo.park'), before);
});

test('a failing step yields a partial run, not a false "complete"', async () => {
  const { connectors } = demoLab();
  const pve = connectors[0];
  const broken = { ...pve, steps: (...a) => pve.steps(...a).map((s) => ({ ...s, run: () => { throw new Error('boom'); } })) };
  const { report } = await run({ username: 'theo.park', dryRun: false, connectors: [broken, ...connectors.slice(1)] });
  assert.equal(report.status, 'partial');
  assert.ok(report.actions.some((a) => a.action === 'Verify end state' && a.status === 'failed'));
});

test('unknown user is rejected', async () => {
  await assert.rejects(run({ username: 'nobody', connectors: demoLab().connectors }), /No account named/);
});

test('ledger detects tampering', () => {
  const file = join(tmp(), 'ledger.jsonl');
  const ledger = new Ledger(file);
  ledger.append({ type: 'a' }); ledger.append({ type: 'b' }); ledger.append({ type: 'c' });
  assert.deepEqual(ledger.verify(), { ok: true, count: 3 });
  writeFileSync(file, readFileSync(file, 'utf8').replace('"type":"b"', '"type":"x"'));
  assert.equal(ledger.verify().brokenAt, 2);
});

test('proxmox connector issues the expected API calls', async () => {
  const calls = [];
  const data = {
    'GET /access/users/dana%40pve': { enable: 1, groups: ['ops'] },
    'GET /access/users/dana%40pve/token': [{ tokenid: 'tf' }],
    'GET /access/acl': [{ type: 'user', ugid: 'dana@pve', path: '/vms/1', roleid: 'PVEVMUser' }, { type: 'user', ugid: 'x@pve', path: '/', roleid: 'Administrator' }],
  };
  const request = async (url, { method, body, headers }) => {
    const key = `${method} ${url.split('/api2/json')[1]}`;
    calls.push(body ? `${key} ${body}` : key);
    assert.equal(headers.Authorization, 'PVEAPIToken=bell@pve!fb=s3cret');
    return { data: data[key] ?? null };
  };
  const c = proxmox({ url: 'https://pve:8006/', tokenId: 'bell@pve!fb', secret: 's3cret', request });
  const snap = await c.inspect('dana');
  assert.deepEqual(snap, { found: true, enabled: true, groups: ['ops'], credentials: ['tf'], grants: ['/vms/1 → PVEVMUser'] });
  calls.length = 0;
  for (const phase of ['silence', 'strip']) for (const s of c.steps(phase, 'dana', snap)) await s.run();
  assert.deepEqual(calls, [
    'PUT /access/users/dana%40pve enable=0',
    'DELETE /access/users/dana%40pve/token/tf',
    'PUT /access/users/dana%40pve groups=',
    'PUT /access/acl path=%2Fvms%2F1&roles=PVEVMUser&users=dana%40pve&delete=1',
  ]);
  assert.equal(c.serviceAccount, 'bell');
});

test('synology connector signs in once, expires the user and removes groups', async () => {
  const calls = [];
  const request = async (_url, { body }) => {
    const p = Object.fromEntries(new URLSearchParams(body));
    calls.push(`${p.api}.${p.method}${p.group ? `(${p.group})` : ''}`);
    const data = {
      'SYNO.API.Auth.login': { sid: 'S' },
      'SYNO.Core.User.get': { users: [{ name: 'dana', expired: 'normal' }] },
      'SYNO.Core.Group.list': { groups: [{ name: 'users' }, { name: 'media' }, { name: 'backups' }] },
      'SYNO.Core.Group.Member.list': { users: p.group === 'media' ? [{ name: 'dana' }] : [] },
    }[`${p.api}.${p.method}`];
    if (p.api !== 'SYNO.API.Auth') assert.equal(p._sid, 'S');
    return { success: true, data };
  };
  const c = synology({ url: 'https://nas:5001', user: 'svc', pass: 'pw', request });
  const snap = await c.inspect('dana');
  assert.deepEqual(snap, { found: true, enabled: true, groups: ['media'], credentials: [], grants: [] });
  for (const phase of ['silence', 'strip']) for (const s of c.steps(phase, 'dana', snap)) await s.run();
  assert.deepEqual(calls, ['SYNO.API.Auth.login', 'SYNO.Core.User.get', 'SYNO.Core.Group.list', 'SYNO.Core.Group.Member.list(media)', 'SYNO.Core.Group.Member.list(backups)', 'SYNO.Core.User.set', 'SYNO.Core.Group.Member.change(media)']);
});
