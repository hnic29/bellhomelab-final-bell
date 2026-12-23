import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const GENESIS = '0'.repeat(64);

// Append-only JSONL log. Each entry's hash covers the previous hash, so edits and deletions are detectable.
export class Ledger {
  constructor(file) {
    this.file = file;
    mkdirSync(dirname(file), { recursive: true });
  }

  entries() {
    if (!existsSync(this.file)) return [];
    return readFileSync(this.file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  }

  append(body) {
    const all = this.entries();
    const prev = all.at(-1)?.hash ?? GENESIS;
    const entry = { seq: all.length + 1, ts: new Date().toISOString(), ...body, prev };
    entry.hash = sha256(JSON.stringify(entry));
    appendFileSync(this.file, JSON.stringify(entry) + '\n');
    return entry;
  }

  verify() {
    let prev = GENESIS;
    let entries;
    try { entries = this.entries(); } catch { return { ok: false, brokenAt: 0, count: 0 }; }
    for (const [i, e] of entries.entries()) {
      const { hash, ...rest } = e;
      if (e.seq !== i + 1 || e.prev !== prev || sha256(JSON.stringify(rest)) !== hash) return { ok: false, brokenAt: i + 1, count: entries.length };
      prev = hash;
    }
    return { ok: true, count: entries.length };
  }
}
