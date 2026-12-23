# 🔔 Final Bell

**One-click account offboarding for a Proxmox + Synology homelab, with tamper-evident audit evidence mapped to NIST SP 800-53 Rev 5.**

*A BellHomelab project.*

![Node](https://img.shields.io/badge/Node-24-3c873a) ![Dependencies](https://img.shields.io/badge/runtime%20dependencies-0-e3ac45) ![Framework](https://img.shields.io/badge/NIST-SP%20800--53%20Rev%205-72d8ab) ![Self-hosted](https://img.shields.io/badge/cloud-none-93a9ff)

When a housemate moves out or a contractor finishes a job, their accounts tend to linger: a Proxmox login here, an API token there, a NAS share nobody remembers granting. Final Bell finds every account a person holds across the lab, shuts them all down in one pass, checks that it worked, and leaves behind evidence an auditor could follow.

It runs entirely on your own hardware. No cloud account, no SaaS, no runtime dependencies.

![The roster: one person's accounts, groups, credentials and access across seven systems](docs/roster.jpg)

*Screenshots are from the built-in demo lab. Every person, account and token name in them is fictional.*

## Try it in 30 seconds

```bash
git clone https://github.com/hnic29/bellhomelab-final-bell.git
cd bellhomelab-final-bell
npm start
```

Open <http://127.0.0.1:8787>. With no configuration it starts a **simulated lab** (Proxmox, Synology, Authentik, Nextcloud, Gitea, Jellyfin, Vaultwarden) populated with fictional people, so you can ring bells freely. **Reset lab** puts everyone back.

Requires Node 22.9 or newer. There is nothing to install.

## How a run works

Every run goes through four phases. Each one is shown live in the UI and recorded in the evidence file.

```mermaid
flowchart LR
    A([Ring the bell]) --> B[1 · Silence<br/>disable sign-in<br/>revoke tokens]
    B --> C[2 · Strip<br/>remove groups,<br/>ACLs and shares]
    C --> D[3 · Seal<br/>re-inspect, write<br/>hashed evidence]
    D --> E[4 · Sound<br/>ledger entry<br/>+ alert]
    B -.-> P[(Proxmox VE)]
    B -.-> S[(Synology DSM)]
    C -.-> P
    C -.-> S
    D --> N[/NAS share:<br/>evidence JSON/]
    E --> L[/Hash-chained<br/>ledger/]
    E --> T{{ntfy / webhook}}
```

| Phase | What happens | Controls supported |
|---|---|---|
| **Silence** | Accounts are disabled and API tokens, app passwords and keys revoked. | AC-2, AC-2(3), IA-4, IA-5, PS-4 |
| **Strip** | Group memberships, ACL entries and share access are removed. | AC-3, AC-6, PS-4 |
| **Seal** | Each system is inspected again to confirm nothing is left, then a before/after evidence file is written and hashed. | AU-11, SI-12, SC-28 (inherited) |
| **Sound** | The run is appended to the ledger and an alert is pushed. | AU-2, AU-9, AU-12, PS-4(2) |

The **Controls** tab in the app explains each mapping, and marks which ones depend on how you deploy rather than on the code.

![A finished run: the four phases, each action's outcome, and the sealed evidence](docs/run.jpg)

![The hash-chained ledger](docs/ledger.jpg)

### Design choices worth knowing

- **Disable, never delete.** Accounts stay as disabled shells so the identifier cannot be quietly reissued (IA-4) and the action is reversible.
- **Dry run is enforced by the engine.** Connectors only *describe* steps; the engine decides whether to execute them. A dry run cannot change anything, even if a connector has a bug.
- **Verified, not assumed.** A run is only `complete` if every system, re-read afterwards, shows the account disabled with no groups, credentials or grants. Anything else is reported as `partial`.
- **Tamper-evident ledger.** Each ledger line includes the SHA-256 of the previous one, and each evidence file's hash is stored in the ledger. Edit or delete a line and verification fails from that point.
- **Guard rails.** `root`, `admin`, the owner account and Final Bell's own service accounts are refused. Live mode will not start without an admin token, defaults every run to dry-run, and asks you to type the username before a real one.
- **No AI in the revocation path.** The workflow is deterministic. Revoking access is a place for predictable code.

## Going live

Copy `.env.example` to `.env`, set `MODE=live`, and fill in the systems you want. Leave a system's URL blank to skip it.

### Proxmox VE

Create a dedicated user with a role that can manage users and ACLs and nothing else, plus an API token that inherits that role:

```bash
pveum role add FinalBell -privs "User.Modify Permissions.Modify Sys.Audit"
pveum user add finalbell@pve --comment "Final Bell service account"
pveum acl modify / --users finalbell@pve --roles FinalBell
pveum user token add finalbell@pve offboard --privsep 0
```

Put the token ID (`finalbell@pve!offboard`) and secret in `.env`. Final Bell only acts on users in one realm (`PVE_REALM`, default `pve`), so `root@pam` is out of its reach.

### Synology DSM

Create a local administrator used only by Final Bell, without 2FA, and set `DSM_URL`, `DSM_USER` and `DSM_PASS`. Final Bell deactivates the departing account and removes it from every group except the built-in `users` group.

### Evidence on the NAS

Point `DATA_DIR` (or the compose volume) at an **encrypted Synology shared folder** with snapshots enabled. That is what satisfies SC-28 and gives the ledger an off-box copy.

### Alerts

Set `NTFY_URL` to an ntfy topic and/or `WEBHOOK_URL` to a Discord or Slack-style webhook.

## Deploy with Docker

```bash
cp .env.example .env   # edit it
docker compose up -d --build
```

The same `compose.yaml` works as a Project in Synology Container Manager and in Docker on a Proxmox LXC or VM. The container runs as a non-root user with a read-only filesystem and all capabilities dropped. Put it behind your reverse proxy for TLS; it is meant for your LAN or VPN, not the internet.

## Project layout

```
server.js                  HTTP API + static UI (Node built-ins only)
src/engine.js              the four-phase workflow and evidence report
src/ledger.js              hash-chained append-only log
src/controls.js            NIST SP 800-53 mapping
src/notify.js              ntfy / webhook alerts
src/connectors/proxmox.js  Proxmox VE API
src/connectors/synology.js Synology DSM Web API
src/connectors/demo.js     the simulated lab
public/                    the UI (no build step)
test/                      node --test suite
```

### Adding another app

A connector is one small object. `src/connectors/demo.js` is the shortest example:

```js
{
  id, name, kind,
  listUsers(),                    // [{ username, display?, note? }]
  inspect(username),              // { found, enabled, groups[], credentials[], grants[] }
  steps(phase, username, snapshot) // [{ action, target, run() }] for 'silence' and 'strip'
}
```

Add it to the `connectors` array in `server.js` and it shows up in the roster, the run and the evidence.

## Tests

```bash
npm test
```

Covers a full run and its verified end state, dry-run immutability, partial-failure reporting, ledger tamper detection, and the exact API calls the Proxmox and Synology connectors issue (against mocked responses).

## Status and limits

- The demo lab, engine, ledger, API and UI are tested end to end.
- The **Proxmox and Synology connectors are tested against mocked API responses, not yet against real hardware.** Run a dry run against your own systems first and read the plan before ringing for real.
- Synology does not publish its user-management API; the connector follows community documentation and does not enumerate per-user share permissions (group-granted shares are covered).
- Apps other than Proxmox and Synology exist only in the simulated lab until a connector is written for them.

## Background

Final Bell is a ground-up homelab take on the idea behind [OffboardIQ](https://github.com/joserodriguezthe1/offboardiq), which automates IAM offboarding on AWS. This project shares no code with it: it swaps the cloud services for self-hosted equivalents, adds end-state verification, dry runs and a hash-chained ledger, and ships with a UI.

## License

MIT
