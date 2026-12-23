import { httpJson } from './http.js';

// Proxmox VE via API token. Only touches users in one realm (default "pve"), so root@pam is out of reach by design.
export function proxmox({ url, tokenId, secret, realm = 'pve', insecure = false, request = httpJson }) {
  const form = { 'content-type': 'application/x-www-form-urlencoded' };
  const api = async (method, path, params) => (await request(`${url.replace(/\/$/, '')}/api2/json${path}`, {
    method, insecure,
    headers: { Authorization: `PVEAPIToken=${tokenId}=${secret}`, ...(params && form) },
    body: params && new URLSearchParams(params).toString(),
  }))?.data;
  const uid = (u) => `${u}@${realm}`;
  const userPath = (u) => `/access/users/${encodeURIComponent(uid(u))}`;

  return {
    id: 'pve', name: 'Proxmox VE', kind: 'Hypervisor',
    serviceAccount: tokenId.split('@')[0],

    async listUsers() {
      return (await api('GET', '/access/users'))
        .filter((u) => u.userid.endsWith(`@${realm}`))
        .map((u) => ({ username: u.userid.slice(0, -realm.length - 1), display: [u.firstname, u.lastname].filter(Boolean).join(' ') || undefined, note: u.comment }));
    },

    async inspect(u) {
      let user;
      try { user = await api('GET', userPath(u)); } catch (e) {
        if (/no such user/i.test(e.message)) return { found: false };
        throw e;
      }
      const [tokens, acl] = await Promise.all([api('GET', `${userPath(u)}/token`), api('GET', '/access/acl')]);
      return {
        found: true,
        enabled: user.enable !== 0,
        groups: user.groups ?? [],
        credentials: tokens.map((t) => t.tokenid),
        // Token ACLs disappear with the token, so only direct user ACLs need listing.
        grants: acl.filter((a) => a.type === 'user' && a.ugid === uid(u)).map((a) => `${a.path} → ${a.roleid}`),
      };
    },

    steps(phase, u, snap) {
      if (phase === 'silence') return [
        ...(snap.enabled ? [{ action: 'Disable account', target: uid(u), run: () => api('PUT', userPath(u), { enable: 0 }) }] : []),
        ...snap.credentials.map((id) => ({ action: 'Delete API token', target: id, run: () => api('DELETE', `${userPath(u)}/token/${encodeURIComponent(id)}`) })),
      ];
      return [
        ...(snap.groups.length ? [{ action: 'Remove from groups', target: snap.groups.join(', '), run: () => api('PUT', userPath(u), { groups: '' }) }] : []),
        ...snap.grants.map((g) => {
          const [path, roles] = g.split(' → ');
          return { action: 'Revoke ACL entry', target: g, run: () => api('PUT', '/access/acl', { path, roles, users: uid(u), delete: 1 }) };
        }),
      ];
    },
  };
}
