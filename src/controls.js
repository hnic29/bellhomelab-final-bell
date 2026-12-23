// NIST SP 800-53 Rev 5 mapping. "inherited" = satisfied by how you deploy, not by this code.
export const CONTROLS = {
  'AC-2': { title: 'Account Management', how: 'Every account the person holds is found and disabled in a single pass, so nothing is left orphaned.' },
  'AC-2(3)': { title: 'Disable Accounts', how: 'Accounts are disabled the moment the bell is rung instead of waiting for a manual sweep.' },
  'AC-3': { title: 'Access Enforcement', how: 'Group memberships, ACL entries and share permissions are removed so a re-enabled account starts with nothing.' },
  'AC-6': { title: 'Least Privilege', how: 'Each connector uses a dedicated service identity scoped to user administration only.' },
  'IA-4': { title: 'Identifier Management', how: 'Accounts are disabled, never deleted, so a departed identifier cannot be silently reissued.' },
  'IA-5': { title: 'Authenticator Management', how: 'API tokens, app passwords and keys are revoked along with interactive sign-in.' },
  'PS-4': { title: 'Personnel Termination', how: 'Access is revoked across all connected systems and re-checked afterwards.' },
  'PS-4(2)': { title: 'Automated Actions', how: 'The workflow is automated end to end and pushes an alert when it finishes.' },
  'AU-2': { title: 'Event Logging', how: 'Every run, including dry runs and partial failures, lands in the ledger.' },
  'AU-9': { title: 'Protection of Audit Information', how: 'Ledger entries are SHA-256 hash-chained; any edit or deletion breaks verification.' },
  'AU-11': { title: 'Audit Record Retention', how: 'Evidence files are written to a dated folder meant to live on a NAS share.' },
  'AU-12': { title: 'Audit Record Generation', how: 'Each action is recorded with system, target, outcome and timestamp.' },
  'SI-12': { title: 'Information Management and Retention', how: 'A before-snapshot of the account footprint is preserved prior to any change.' },
  'SC-28': { title: 'Protection of Information at Rest', how: 'Point the evidence folder at an encrypted Synology shared folder.', inherited: true },
};

export const PHASES = [
  { id: 'silence', name: 'Silence', blurb: 'Disable sign-in, revoke tokens', controls: ['AC-2', 'AC-2(3)', 'IA-4', 'IA-5', 'PS-4'] },
  { id: 'strip', name: 'Strip', blurb: 'Remove groups, roles and shares', controls: ['AC-3', 'AC-6', 'PS-4'] },
  { id: 'seal', name: 'Seal', blurb: 'Verify, snapshot and hash the evidence', controls: ['AU-11', 'SI-12', 'SC-28'] },
  { id: 'sound', name: 'Sound', blurb: 'Write the ledger, send the alert', controls: ['AU-2', 'AU-9', 'AU-12', 'PS-4(2)'] },
];
