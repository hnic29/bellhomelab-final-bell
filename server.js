import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { demoLab } from './src/connectors/demo.js';
import { proxmox } from './src/connectors/proxmox.js';
import { synology } from './src/connectors/synology.js';
import { CONTROLS, PHASES } from './src/controls.js';
import { offboard } from './src/engine.js';
import { Ledger } from './src/ledger.js';
import { makeNotifier } from './src/notify.js';

const env = process.env;
const ROOT = fileURLToPath(new URL('.', import.meta.url));
const MODE = env.MODE === 'live' ? 'live' : 'demo';
const HOST = env.HOST || '127.0.0.1';
const PORT = Number(env.PORT) || 8787;
const ADMIN_TOKEN = env.ADMIN_TOKEN || '';
const DATA_DIR = resolve(env.DATA_DIR || join(ROOT, 'data'));
const EVIDENCE_DIR = resolve(env.EVIDENCE_DIR || join(DATA_DIR, 'evidence'));
const on = (v) => v === '1' || v === 'true';

let connectors, resetDemo;
if (MODE === 'live') {
  // Live mode can lock real people out, so it never runs unauthenticated.
  if (ADMIN_TOKEN.length < 16) { console.error('MODE=live requires ADMIN_TOKEN (16+ characters).'); process.exit(1); }
  connectors = [
    env.PVE_URL && proxmox({ url: env.PVE_URL, tokenId: env.PVE_TOKEN_ID, secret: env.PVE_TOKEN_SECRET, realm: env.PVE_REALM || 'pve', insecure: on(env.PVE_INSECURE_TLS) }),
    env.DSM_URL && synology({ url: env.DSM_URL, user: env.DSM_USER, pass: env.DSM_PASS, insecure: on(env.DSM_INSECURE_TLS) }),
  ].filter(Boolean);
  if (!connectors.length) { console.error('MODE=live needs PVE_URL and/or DSM_URL. See .env.example.'); process.exit(1); }
} else {
  ({ connectors, reset: resetDemo } = demoLab());
}

// Accounts Final Bell refuses to touch: the owner, built-ins, and its own service identities.
const PROTECTED = new Set([
  'root', 'admin', 'labadmin',
  ...(env.PROTECTED_USERS || '').split(',').map((s) => s.trim()).filter(Boolean),
  ...connectors.map((c) => c.serviceAccount).filter(Boolean),
]);

const ledger = new Ledger(join(DATA_DIR, 'ledger.jsonl'));
const notify = makeNotifier({ ntfyUrl: env.NTFY_URL, webhookUrl: env.WEBHOOK_URL });
const USERNAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
let busy = false;

const send = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};

const authed = (req) => {
  if (!ADMIN_TOKEN) return true;
  const got = Buffer.from((req.headers.authorization || '').replace(/^Bearer /, ''));
  const want = Buffer.from(ADMIN_TOKEN);
  return got.length === want.length && timingSafeEqual(got, want);
};

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    if ((size += c.length) > 10_000) throw Object.assign(new Error('Body too large'), { code: 413 });
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { throw Object.assign(new Error('Invalid JSON'), { code: 400 }); }
}

async function roster() {
  const people = new Map();
  const errors = [];
  await Promise.all(connectors.map(async (c) => {
    try {
      for (const u of await c.listUsers()) {
        const snap = await c.inspect(u.username);
        if (!snap.found) continue;
        const p = people.get(u.username) ?? { username: u.username, systems: [] };
        p.display ??= u.display;
        p.note ??= u.note;
        p.systems.push({ id: c.id, name: c.name, kind: c.kind, ...snap });
        people.set(u.username, p);
      }
    } catch (e) {
      errors.push({ system: c.name, error: e.message });
    }
  }));
  const order = connectors.map((c) => c.id);
  const users = [...people.values()].map((p) => ({
    ...p,
    systems: p.systems.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)),
    protected: PROTECTED.has(p.username),
    offboarded: p.systems.every((s) => !s.enabled),
  })).sort((a, b) => a.offboarded - b.offboarded || a.username.localeCompare(b.username));
  return { users, errors };
}

const api = {
  'GET /api/status': () => ({
    mode: MODE, authRequired: Boolean(ADMIN_TOKEN), alerts: Boolean(notify),
    connectors: connectors.map(({ id, name, kind }) => ({ id, name, kind })),
    phases: PHASES, controls: CONTROLS,
  }),
  'GET /api/users': roster,
  'GET /api/ledger': () => ({ entries: ledger.entries().reverse(), verify: ledger.verify() }),
  'POST /api/demo/reset': () => {
    if (!resetDemo) throw Object.assign(new Error('Only available in demo mode'), { code: 404 });
    resetDemo();
    ledger.append({ type: 'demo-reset', note: 'Simulated lab restored to its seed state' });
    return { ok: true };
  },
};

async function handleOffboard(req, res) {
  const { username, dryRun, reason, operator } = await readJson(req);
  if (typeof username !== 'string' || !USERNAME.test(username)) return send(res, 400, { error: 'Invalid username' });
  if (PROTECTED.has(username)) return send(res, 403, { error: `"${username}" is a protected account and cannot be offboarded here.` });
  if (busy) return send(res, 409, { error: 'Another run is in progress.' });
  busy = true;
  res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' });
  try {
    const run = offboard({
      username, dryRun: dryRun !== false, // anything but an explicit false stays a dry run
      reason: String(reason ?? '').slice(0, 200), operator: String(operator ?? '').slice(0, 64) || 'unknown',
      connectors, ledger, evidenceDir: EVIDENCE_DIR, notify, mode: MODE,
    });
    for await (const ev of run) res.write(JSON.stringify(ev) + '\n');
  } catch (e) {
    res.write(JSON.stringify({ type: 'error', message: e.message }) + '\n');
  } finally {
    busy = false;
    res.end();
  }
}

async function handleEvidence(res, runId) {
  const entry = /^fb-\d{14}-[0-9a-f]{6}$/.test(runId) && ledger.entries().find((e) => e.runId === runId);
  const file = entry?.evidence?.file && resolve(entry.evidence.file);
  if (!file || !file.startsWith(EVIDENCE_DIR + sep)) return send(res, 404, { error: 'No evidence for that run' });
  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="${runId}.json"` });
  res.end(await readFile(file));
}

const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
const PUBLIC = join(ROOT, 'public');

async function handleStatic(res, pathname) {
  const file = resolve(PUBLIC, '.' + (pathname === '/' ? '/index.html' : pathname));
  const type = TYPES[extname(file)];
  if (!type || !file.startsWith(PUBLIC + sep)) return send(res, 404, { error: 'Not found' });
  try {
    const body = await readFile(file);
    res.writeHead(200, {
      'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-cache',
      'content-security-policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
      'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
    });
    res.end(body);
  } catch { send(res, 404, { error: 'Not found' }); }
}

export const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  try {
    if (!pathname.startsWith('/api/')) return req.method === 'GET' ? await handleStatic(res, pathname) : send(res, 405, { error: 'Method not allowed' });
    const route = `${req.method} ${pathname}`;
    if (route !== 'GET /api/status' && !authed(req)) return send(res, 401, { error: 'Admin token required' });
    if (route === 'POST /api/offboard') return await handleOffboard(req, res);
    if (req.method === 'GET' && pathname.startsWith('/api/evidence/')) return await handleEvidence(res, pathname.slice(14));
    if (api[route]) return send(res, 200, await api[route]());
    send(res, 404, { error: 'Not found' });
  } catch (e) {
    if (res.headersSent) return res.end();
    send(res, e.code >= 400 ? e.code : 500, { error: e.code >= 400 ? e.message : 'Internal error' });
    if (!(e.code >= 400)) console.error(e);
  }
});

server.listen(PORT, HOST, () => console.log(`Final Bell (${MODE}) → http://${HOST}:${PORT}`));
