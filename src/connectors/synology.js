import { httpJson } from './http.js';

// Synology DSM 7 via the Web API (SYNO.Core.User / SYNO.Core.Group). Synology does not publish these
// endpoints; parameters follow the community-documented N4S4/synology-api. Dry-run against your NAS first.
// The service account must be a local administrator without 2FA.
export function synology({ url, user, pass, insecure = false, request = httpJson }) {
  let sid;
  const post = (params) => request(`${url.replace(/\/$/, '')}/webapi/entry.cgi`, {
    method: 'POST', insecure,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  });
  const call = async (api, method, params = {}, retry = true) => {
    if (!sid) {
      const r = await post({ api: 'SYNO.API.Auth', version: 6, method: 'login', account: user, passwd: pass, format: 'sid' });
      if (!r.success) throw new Error(`DSM sign-in failed (code ${r.error?.code})`);
      sid = r.data.sid;
    }
    const r = await post({ api, version: 1, method, ...params, _sid: sid });
    if (r.success) return r.data;
    if (retry && [106, 107, 119].includes(r.error?.code)) { sid = undefined; return call(api, method, params, false); } // session expired
    throw new Error(`DSM ${api}.${method} failed (code ${r.error?.code})`);
  };
  const KEEP = 'users'; // DSM's built-in group; membership is mandatory

  return {
    id: 'dsm', name: 'Synology DSM', kind: 'Storage',
    serviceAccount: user,

    async listUsers() {
      const d = await call('SYNO.Core.User', 'list', { type: 'local', offset: 0, limit: -1, additional: '["description"]' });
      return d.users.map((u) => ({ username: u.name, note: u.description || undefined }));
    },

    async inspect(u) {
      let d;
      try { d = await call('SYNO.Core.User', 'get', { type: 'local', name: u, additional: '["expired"]' }); } catch (e) {
        if (/code 3106\b/.test(e.message)) return { found: false }; // 3106 = no such user
        throw e;
      }
      const me = d.users?.[0];
      if (!me) return { found: false };
      const groups = [];
      for (const g of (await call('SYNO.Core.Group', 'list', { type: 'local', offset: 0, limit: -1 })).groups) {
        if (g.name === KEEP) continue;
        const members = await call('SYNO.Core.Group.Member', 'list', { group: g.name, ingroup: true, offset: 0, limit: -1 });
        if (members.users?.some((m) => m.name === u)) groups.push(g.name);
      }
      // shortcut: per-user shared-folder permissions are not enumerated; removing groups covers group-granted shares.
      // Upgrade with SYNO.Core.Share.Permission if you grant shares to individual users.
      return { found: true, enabled: me.expired !== 'now', groups, credentials: [], grants: [] };
    },

    steps(phase, u, snap) {
      if (phase === 'silence') return snap.enabled
        ? [{ action: 'Deactivate account', target: u, run: () => call('SYNO.Core.User', 'set', { name: u, expired: 'now' }) }]
        : [];
      return snap.groups.map((g) => ({
        action: 'Remove from group', target: g,
        run: () => call('SYNO.Core.Group.Member', 'change', { group: g, add_member: '[]', remove_member: JSON.stringify([u]) }),
      }));
    },
  };
}
