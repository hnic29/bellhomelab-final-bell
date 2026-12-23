// A simulated homelab so the app runs (and can be tested) without touching real systems.
const SYSTEMS = [
  { id: 'pve', name: 'Proxmox VE', kind: 'Hypervisor' },
  { id: 'dsm', name: 'Synology DSM', kind: 'Storage' },
  { id: 'sso', name: 'Authentik', kind: 'Single sign-on' },
  { id: 'cloud', name: 'Nextcloud', kind: 'Files' },
  { id: 'git', name: 'Gitea', kind: 'Code' },
  { id: 'media', name: 'Jellyfin', kind: 'Media' },
  { id: 'vault', name: 'Vaultwarden', kind: 'Passwords' },
];

const acct = (groups = [], credentials = [], grants = []) => ({ enabled: true, groups, credentials, grants });

const seed = () => ({
  'labadmin': {
    display: 'Lab Admin', note: 'Owner account · protected',
    accounts: { pve: acct(['lab-admins'], [], ['/ → Administrator']), dsm: acct(['administrators']), sso: acct(['authentik Admins']) },
  },
  'dana.whitlock': {
    display: 'Dana Whitlock', note: 'Former housemate · moved out in November',
    accounts: {
      pve: acct(['lab-admins', 'vm-operators'], ['terraform', 'homepage-widget'], ['/vms/104 → PVEVMAdmin', '/storage/tank → PVEDatastoreUser']),
      dsm: acct(['administrators', 'media-rw', 'backups'], [], ['/volume1/homes/dana → rw', '/volume1/backups → rw']),
      sso: acct(['homelab-admins', 'vpn-users'], ['app password: rclone']),
      cloud: acct(['family'], ['app password: phone-sync'], ['Shared folder: House Docs']),
      git: acct(['infra-team'], ['SSH key: dana@thinkpad', 'PAT: ci-deploy'], ['repo: homelab-iac (write)']),
      media: acct([], ['device: Living Room TV'], ['Library: Movies', 'Library: Shows']),
      vault: acct(['Household'], [], ['Collection: Wi-Fi & Router', 'Collection: Streaming']),
    },
  },
  'theo.park': {
    display: 'Theo Park', note: 'Contractor · camera install finished',
    accounts: {
      pve: acct(['vm-operators'], ['frigate-setup'], ['/vms/210 → PVEVMUser']),
      dsm: acct(['surveillance'], [], ['/volume1/surveillance → rw']),
      sso: acct(['vpn-users']),
    },
  },
  'sam.rivera': {
    display: 'Sam Rivera', note: 'Lab buddy · borrowed a dev VM',
    accounts: {
      pve: acct(['vm-operators'], [], ['/vms/131 → PVEVMUser']),
      sso: acct(['developers']),
      git: acct(['developers'], ['SSH key: sam@framework'], ['repo: side-project (admin)']),
      cloud: acct([], [], ['Shared folder: Lab Notes']),
    },
  },
  'june.okafor': {
    display: 'June Okafor', note: 'Guest · media access only',
    accounts: {
      sso: acct(['media-viewers']),
      media: acct([], ['device: iPad', 'device: Bedroom Roku'], ['Library: Movies', 'Library: Shows', 'Library: Music']),
    },
  },
});

export function demoLab() {
  let people = seed();
  const drop = (list, item) => () => { list.splice(list.indexOf(item), 1); };
  const connectors = SYSTEMS.map((sys) => ({
    ...sys,
    async listUsers() {
      return Object.entries(people).filter(([, p]) => p.accounts[sys.id]).map(([username, p]) => ({ username, display: p.display, note: p.note }));
    },
    async inspect(u) {
      const a = people[u]?.accounts[sys.id];
      return a ? { found: true, enabled: a.enabled, groups: [...a.groups], credentials: [...a.credentials], grants: [...a.grants] } : { found: false };
    },
    steps(phase, u) {
      const a = people[u].accounts[sys.id];
      if (phase === 'silence') return [
        ...(a.enabled ? [{ action: 'Disable sign-in', target: u, run: () => { a.enabled = false; } }] : []),
        ...a.credentials.map((c) => ({ action: 'Revoke credential', target: c, run: drop(a.credentials, c) })),
      ];
      return [
        ...a.groups.map((g) => ({ action: 'Remove from group', target: g, run: drop(a.groups, g) })),
        ...a.grants.map((g) => ({ action: 'Revoke access', target: g, run: drop(a.grants, g) })),
      ];
    },
  }));
  return { connectors, reset: () => { people = seed(); } };
}
