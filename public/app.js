const $ = (s) => document.querySelector(s);

// Tiny DOM builder; everything dynamic goes through text nodes, never innerHTML.
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  el.append(...kids.flat(Infinity).filter((k) => k != null && k !== false));
  return el;
}

const state = { status: null, users: [], errors: [], selected: null, view: 'roster', pane: 'detail', running: false, sound: localStorage.getItem('fb-sound') !== 'off' };
let token = sessionStorage.getItem('fb-token') || '';
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const plural = (n, word, many = word + 's') => `${n} ${n === 1 ? word : many}`;
const when = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const initials = (u) => (u.display || u.username).split(/[\s._-]+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
const footprint = (u) => u.systems.reduce((n, s) => n + s.groups.length + s.credentials.length + s.grants.length, 0);

/* ── API ── */
async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { ...(opts.body && { 'content-type': 'application/json' }), ...(token && { authorization: `Bearer ${token}` }) } });
  if (res.status !== 401) return res;
  await askToken();
  return api(path, opts);
}
async function getJson(path, opts) {
  const res = await api(path, opts);
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || res.statusText);
  return body;
}
function askToken() {
  const dlg = $('#token');
  $('#token-input').value = '';
  dlg.showModal();
  return new Promise((done) => dlg.addEventListener('close', () => {
    token = $('#token-input').value.trim();
    sessionStorage.setItem('fb-token', token);
    done();
  }, { once: true }));
}

/* ── the bell ── */
let audio;
function ring(strikes = 1) {
  const bell = $('#bell');
  bell.classList.remove('ringing');
  void bell.getBoundingClientRect(); // restart the animation
  bell.classList.add('ringing');
  if (!state.sound) return;
  try {
    audio ??= new AudioContext();
    for (let i = 0; i < strikes; i++) {
      const t = audio.currentTime + i * 0.85;
      // A bell is a fundamental plus a few inharmonic partials with fast-decaying highs.
      for (const [freq, level, tail] of [[523.25, 0.32, 2.8], [1046.5, 0.16, 2.0], [1479.98, 0.09, 1.3], [2217.46, 0.05, 0.8]]) {
        const osc = audio.createOscillator(), gain = audio.createGain();
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(level, t + 0.008);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + tail);
        osc.connect(gain).connect(audio.destination);
        osc.start(t); osc.stop(t + tail);
      }
    }
  } catch { /* audio is a nicety */ }
}

/* ── chrome ── */
function paintChrome() {
  const { mode, connectors } = state.status;
  const pill = $('#mode');
  pill.className = `pill ${mode}`;
  pill.textContent = mode === 'live' ? 'Live systems' : 'Demo lab';
  $('#systems').textContent = `Connected: ${connectors.map((c) => c.name).join(' · ')}`;
  $('#sound').textContent = state.sound ? 'Sound on' : 'Sound off';
  $('#sound').setAttribute('aria-pressed', state.sound);
  for (const b of document.querySelectorAll('.tabs button')) b.toggleAttribute('aria-current', b.dataset.view === state.view);
}
async function paintChain() {
  try {
    const { verify } = await getJson('/api/ledger');
    const pill = $('#chain');
    pill.hidden = false;
    pill.className = `pill ${verify.ok ? 'ok' : 'bad'}`;
    pill.textContent = verify.ok ? `Ledger intact · ${plural(verify.count, 'entry', 'entries')}` : `Ledger broken at #${verify.brokenAt}`;
  } catch { /* shown on the ledger page instead */ }
}

/* ── roster view ── */
async function loadUsers() {
  const { users, errors } = await getJson('/api/users');
  Object.assign(state, { users, errors });
  if (!users.some((u) => u.username === state.selected)) state.selected = users.find((u) => !u.protected && !u.offboarded)?.username ?? users[0]?.username ?? null;
}

function rosterView() {
  return h('div', { class: 'split' }, h('aside', { class: 'card', id: 'list' }), h('section', { class: 'card detail', id: 'pane' }));
}

function paintList() {
  const list = $('#list');
  if (!list) return;
  list.replaceChildren(
    h('div', { class: 'roster-head' },
      h('span', { class: 'eyebrow' }, plural(state.users.length, 'identity', 'identities')),
      state.status.mode === 'demo' && h('button', { class: 'link', disabled: state.running, onclick: resetDemo }, 'Reset lab')),
    h('div', { class: 'roster' }, state.users.map((u) =>
      h('button', {
        class: `person${u.offboarded ? ' gone' : ''}`, 'aria-pressed': String(u.username === state.selected),
        onclick: () => { if (state.running) return; state.selected = u.username; state.pane = 'detail'; paintList(); paintDetail(); },
      },
        h('span', { class: 'avatar', 'aria-hidden': 'true' }, initials(u)),
        h('span', {}, h('span', { class: 'name' }, u.display || u.username), h('span', { class: 'sub' }, h('br'), `${plural(u.systems.length, 'system')} · ${footprint(u)} items`)),
        u.protected ? h('span', { class: 'pill guard' }, 'Protected') : u.offboarded ? h('span', { class: 'pill out' }, 'Rung out') : h('span', { class: 'pill active' }, 'Active')))),
  );
}

function chips(label, items) {
  return items.length ? [h('div', {}, h('dt', {}, label), h('dd', {}, items.map((i) => h('span', { class: 'chip' }, i))))] : [];
}

function paintDetail() {
  const pane = $('#pane');
  if (!pane || state.pane !== 'detail') return;
  const u = state.users.find((x) => x.username === state.selected);
  if (!u) return pane.replaceChildren(...state.errors.map((e) => h('div', { class: 'banner', role: 'alert' }, `${e.system} is unreachable: ${e.error}`)), h('div', { class: 'empty' }, h('h2', {}, 'Nobody here'), h('p', {}, 'No accounts were found on the connected systems.')));
  const live = u.systems.filter((s) => s.enabled).length;
  pane.replaceChildren(...[
    ...state.errors.map((e) => h('div', { class: 'banner', role: 'alert' }, `${e.system} is unreachable: ${e.error}`)),
    h('div', { class: 'detail-head' },
      h('span', { class: 'avatar', 'aria-hidden': 'true' }, initials(u)),
      h('div', { class: 'grow' },
        h('h1', {}, u.display || u.username),
        h('div', { class: 'muted' }, h('code', {}, u.username), u.note ? ` · ${u.note}` : '')),
      u.protected
        ? h('span', { class: 'pill guard' }, 'Protected account')
        : h('button', { class: 'brass', onclick: () => confirmRun(u) }, u.offboarded ? 'Ring again' : 'Ring the final bell')),
    h('div', { class: 'stats' },
      h('div', { class: 'stat' }, h('b', {}, String(u.systems.length)), h('span', {}, 'systems with an account')),
      h('div', { class: 'stat' }, h('b', {}, String(live)), h('span', {}, 'can still sign in')),
      h('div', { class: 'stat' }, h('b', {}, String(footprint(u))), h('span', {}, 'groups, credentials and grants'))),
    u.protected && h('p', { class: 'muted' }, 'Final Bell refuses to offboard owner, built-in and service accounts, so you cannot lock yourself out of your own lab.'),
    h('div', { class: 'systems' }, u.systems.map((s) => {
      const clean = !s.enabled && !footprintOf(s);
      return h('article', { class: `sys${clean ? ' clean' : ''}` },
        h('header', {}, h('div', {}, h('h3', {}, s.name), h('div', { class: 'kind' }, s.kind)),
          h('span', { class: `pill ${s.enabled ? 'active' : 'out'}` }, s.enabled ? 'Enabled' : 'Disabled')),
        h('dl', {}, chips('Groups', s.groups), chips('Credentials', s.credentials), chips('Access', s.grants),
          clean && h('div', { class: 'muted' }, 'Nothing left here.')));
    })),
  ].filter(Boolean));
}
const footprintOf = (s) => s.groups.length + s.credentials.length + s.grants.length;

async function resetDemo() {
  await getJson('/api/demo/reset', { method: 'POST' });
  state.pane = 'detail';
  state.selected = null;
  await loadUsers();
  paintList(); paintDetail(); paintChain();
}

/* ── confirm + run ── */
function confirmRun(u) {
  const dlg = $('#confirm'), dry = $('#dry'), typed = $('#typed'), go = $('#go');
  $('#confirm-lede').textContent = `${u.display || u.username} will be disabled on ${plural(u.systems.length, 'system')}, and ${footprint(u)} groups, credentials and grants will be removed. Accounts are disabled, never deleted.`;
  $('#typed-name').textContent = u.username;
  dry.checked = state.status.mode === 'live';
  typed.value = '';
  $('#operator').value = localStorage.getItem('fb-operator') || '';
  const sync = () => {
    $('#typed-wrap').hidden = dry.checked;
    go.textContent = dry.checked ? 'Run the dry run' : 'Ring the bell';
    go.disabled = !dry.checked && typed.value !== u.username;
  };
  dry.onchange = typed.oninput = sync;
  sync();
  dlg.returnValue = '';
  dlg.onclose = () => {
    if (dlg.returnValue !== 'go') return;
    localStorage.setItem('fb-operator', $('#operator').value);
    run(u, { dryRun: dry.checked, reason: $('#reason').value, operator: $('#operator').value });
  };
  dlg.showModal();
}

async function run(u, opts) {
  state.running = true;
  state.pane = 'run';
  paintList();
  const cards = {};
  const banner = h('div', {});
  const result = h('div', { 'aria-live': 'polite' });
  $('#pane').replaceChildren(
    h('div', { class: 'detail-head' },
      h('span', { class: 'avatar', 'aria-hidden': 'true' }, initials(u)),
      h('div', { class: 'grow' }, h('div', { class: 'eyebrow' }, opts.dryRun ? 'Dry run' : 'Offboarding'), h('h1', {}, u.display || u.username)),
      h('span', { class: `pill ${opts.dryRun ? 'dry-run' : 'live'}` }, opts.dryRun ? 'Nothing will change' : 'Changes are live')),
    banner,
    h('div', { class: 'phases' }, state.status.phases.map((p, i) => (cards[p.id] = h('section', { class: 'phase' },
      h('header', {},
        h('span', { class: 'num' }, String(i + 1)),
        h('div', {}, h('h3', {}, p.name), h('div', { class: 'blurb' }, p.blurb)),
        h('div', { class: 'ctl', title: 'NIST SP 800-53 controls this phase supports' }, p.controls.map((c) => h('span', {}, c)))),
      h('ul', { class: 'acts' }))))),
    result,
  );

  const apply = (ev) => {
    const card = cards[ev.phase];
    if (ev.type === 'phase') {
      card.classList.toggle('running', ev.status === 'start');
      card.classList.toggle('finished', ev.status === 'done');
    } else if (ev.type === 'action') {
      if (ev.status === 'failed') card.classList.add('flawed');
      card.querySelector('.acts').append(h('li', {},
        h('span', { class: 'where' }, ev.systemName), h('span', {}, ev.action),
        h('span', { class: 'target' }, ev.target, ev.detail && h('span', { class: 'detail-note' }, ev.detail)),
        h('span', { class: `pill ${ev.status}` }, ev.status)));
    } else if (ev.type === 'report') {
      result.append(resultCard(ev.report));
      result.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'center' });
      ring(ev.report.status === 'complete' ? 3 : 1);
    } else if (ev.type === 'error') {
      banner.replaceChildren(h('div', { class: 'banner', role: 'alert' }, ev.message));
    }
  };

  try {
    const res = await api('/api/offboard', { method: 'POST', body: JSON.stringify({ username: u.username, ...opts }) });
    if (!res.ok) throw new Error((await res.json()).error);
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const lines = (buf + value).split('\n');
      buf = lines.pop();
      for (const line of lines) {
        const ev = JSON.parse(line);
        if (!calm && ev.type === 'action') await sleep(90); // let each action land visibly
        apply(ev);
      }
    }
  } catch (e) {
    apply({ type: 'error', message: e.message });
  }
  state.running = false;
  await loadUsers().catch(() => {});
  paintList();
  paintChain();
}

function resultCard(r) {
  const title = { complete: 'Rung out.', partial: 'Rung, but not clean.', 'dry-run': 'Here is the plan.' }[r.status];
  const line = r.dryRun
    ? `${plural(r.summary.planned, 'action')} planned across ${plural(r.systems.length, 'system')}. Nothing was changed.`
    : `${plural(r.summary.done, 'action')} completed across ${plural(r.systems.length, 'system')}${r.summary.failed ? `, ${r.summary.failed} failed` : ', end state verified'}.`;
  return h('section', { class: 'result' },
    h('div', { class: 'row' }, h('h2', {}, title), h('span', { class: `pill ${r.status}` }, r.status)),
    h('div', { class: 'muted' }, line),
    h('blockquote', {}, r.statement),
    r.evidence && h('p', { class: 'hash' }, `evidence sha256 ${r.evidence.sha256}`),
    h('p', { class: 'hash' }, `ledger #${r.ledger.seq} · ${r.ledger.hash}`),
    h('div', { class: 'row' },
      r.evidence && h('button', { class: 'brass', onclick: () => download(r.runId) }, 'Download evidence'),
      h('button', { class: 'ghost', onclick: () => { state.pane = 'detail'; paintDetail(); } }, 'Back to footprint')));
}

async function download(runId) {
  const res = await api(`/api/evidence/${runId}`);
  if (!res.ok) return alert('Evidence file not found.');
  const a = h('a', { href: URL.createObjectURL(await res.blob()), download: `${runId}.json` });
  a.click();
  URL.revokeObjectURL(a.href);
}

/* ── ledger + controls views ── */
async function ledgerView() {
  const { entries, verify } = await getJson('/api/ledger');
  return h('div', {},
    h('div', { class: 'page-head' },
      h('div', {}, h('h1', {}, 'Ledger'), h('p', {}, 'Every run is appended here. Each entry carries the hash of the one before it, so editing or deleting a line breaks the chain from that point on.')),
      h('span', { class: `pill ${verify.ok ? 'ok' : 'bad'}` }, verify.ok ? 'Chain verified' : `Chain broken at #${verify.brokenAt}`)),
    entries.length
      ? h('div', { class: 'card table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, ['#', 'When', 'Event', 'Who', 'Outcome', 'Operator', 'Evidence', 'Entry hash'].map((t) => h('th', {}, t)))),
        h('tbody', {}, entries.map((e) => h('tr', {},
          h('td', { class: 'num' }, String(e.seq)),
          h('td', {}, when(e.ts)),
          h('td', {}, e.type),
          h('td', {}, e.username ? h('code', {}, e.username) : h('span', { class: 'muted' }, e.note || '—')),
          h('td', {}, e.status ? h('span', { class: `pill ${e.status}` }, e.status) : '—'),
          h('td', {}, e.operator || '—'),
          h('td', {}, e.evidence ? h('button', { class: 'link mono', onclick: () => download(e.runId), title: e.evidence.sha256 }, `${e.evidence.sha256.slice(0, 12)}…`) : '—'),
          h('td', {}, h('span', { class: 'mono muted', title: e.hash }, `${e.hash.slice(0, 12)}…`)))))))
      : h('div', { class: 'card empty' }, h('h2', {}, 'Quiet so far'), h('p', {}, 'Ring a bell from the roster and the first entry will appear here.')));
}

function controlsView() {
  const { controls, phases } = state.status;
  const phaseNames = (id) => phases.filter((p) => p.controls.includes(id)).map((p) => p.name).join(', ');
  return h('div', {},
    h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Controls'),
      h('p', {}, 'How each phase of a run lines up with NIST SP 800-53 Rev 5. "Inherited" means the control depends on how you deploy, not on this code.'))),
    h('div', { class: 'card table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Control', 'Title', 'How Final Bell supports it', 'Phase', 'Type'].map((t) => h('th', {}, t)))),
      h('tbody', {}, Object.entries(controls).map(([id, c]) => h('tr', {},
        h('td', { class: 'num' }, id), h('td', {}, c.title), h('td', {}, c.how), h('td', {}, phaseNames(id) || 'Deployment'),
        h('td', {}, h('span', { class: `pill ${c.inherited ? 'guard' : 'ok'}` }, c.inherited ? 'Inherited' : 'Implemented'))))))));
}

/* ── boot ── */
async function show(view) {
  if (state.running) return;
  state.view = view;
  state.pane = 'detail';
  paintChrome();
  const main = $('#view');
  try {
    if (view === 'roster') { await loadUsers(); main.replaceChildren(rosterView()); paintList(); paintDetail(); }
    else main.replaceChildren(view === 'ledger' ? await ledgerView() : controlsView());
  } catch (e) {
    main.replaceChildren(h('div', { class: 'banner', role: 'alert' }, e.message));
  }
}

for (const b of document.querySelectorAll('.tabs button')) b.addEventListener('click', () => show(b.dataset.view));
$('#cancel').addEventListener('click', () => $('#confirm').close('cancel'));
$('#sound').addEventListener('click', () => {
  state.sound = !state.sound;
  localStorage.setItem('fb-sound', state.sound ? 'on' : 'off');
  paintChrome();
  if (state.sound) ring(1);
});

state.status = await (await fetch('/api/status')).json();
await show('roster');
paintChain();
