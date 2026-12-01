import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import type { AdminStatus } from '@mjk/contracts';
import { DISK_FILE_MAX_AGE_MS, DISK_MIN_FREE_PCT } from '../media/limits.ts';

// The guard files for the admin status panel (P3c K5, owner Q8): `/srv/mjk/state/guard/{backup,drill,disk}`, which
// the host writes (mjk-mark, mjk-tick) and the api reads through its read-only mount. The rules are those of
// media/disk.ts: `O_NOFOLLOW`, a byte cap, strict `key=value` lines. Anything else is `unknown`, never an error and
// never text of the file: the panel shows codes and numbers only.

const MAX_BYTES = 1024;
/** An `at` or `checked` this far ahead still counts (the host's and the container's clocks are the same). */
const FUTURE_SLACK_MS = 5 * 60 * 1000;
const ISO_Z = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/;
const RESULT = /^(?:ok|[a-z_]{1,40})$/;

type Unknown = { known: false };
export type Mark = Extract<AdminStatus['backup'], { known: true }> | Unknown;
export type Disk = Extract<AdminStatus['disk'], { known: true }> | Unknown;

/** The lines of a guard file as a map, or null: unreadable, a link, too big, not a file, a bad line or a repeated key. */
async function readLines(guardDir: string, name: string): Promise<Map<string, string> | null> {
  let text: string;
  try {
    const fh = await open(join(guardDir, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!(await fh.stat()).isFile()) return null;
      const buf = Buffer.alloc(MAX_BYTES + 1);
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
      if (bytesRead > MAX_BYTES) return null;
      text = buf.subarray(0, bytesRead).toString('utf8');
    } finally {
      await fh.close();
    }
  } catch {
    return null;
  }
  const fields = new Map<string, string>();
  for (const line of text.split('\n')) {
    if (line === '') continue;
    const m = /^([a-z_]{1,20})=([^\n]{0,100})$/.exec(line);
    if (m === null || fields.has(m[1] as string)) return null;
    fields.set(m[1] as string, m[2] as string);
  }
  return fields;
}

/** An `<UTC ISO>Z` second the calendar knows and the clock has not passed yet; its milliseconds, or null. */
function stamp(value: string | undefined, nowMs: number): number | null {
  if (value === undefined || !ISO_Z.test(value)) return null;
  const ms = Date.parse(value);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 19) !== value.slice(0, 19)) return null;
  return ms - nowMs > FUTURE_SLACK_MS ? null : ms;
}

/** `guard/backup` or `guard/drill`: exactly `at=` and `result=` (`ok` or a fixed code). */
export async function readMark(guardDir: string, name: 'backup' | 'drill', nowMs: number = Date.now()): Promise<Mark> {
  const f = await readLines(guardDir, name);
  const at = f?.get('at');
  const result = f?.get('result');
  if (f === null || f.size !== 2 || stamp(at, nowMs) === null || result === undefined || !RESULT.test(result))
    return { known: false };
  return { known: true, at: at as string, result };
}

/** `guard/disk` (mjk-tick): `free_pct` and `checked` are required; a file older than 30 minutes counts as under the guard. */
export async function readDisk(guardDir: string, nowMs: number = Date.now()): Promise<Disk> {
  const f = await readLines(guardDir, 'disk');
  if (f === null) return { known: false };
  const pct = f.get('free_pct') ?? '';
  const checked = f.get('checked');
  const at = stamp(checked, nowMs);
  const extra = [...f.keys()].some((k) => !['free_pct', 'free_bytes', 'total_bytes', 'checked'].includes(k));
  const sizes = ['free_bytes', 'total_bytes'].every((k) => /^[0-9]{1,18}$/.test(f.get(k) ?? '0'));
  if (extra || !sizes || at === null || !/^[0-9]{1,3}$/.test(pct) || Number(pct) > 100) return { known: false };
  return {
    known: true,
    free_pct: Number(pct),
    checked: checked as string,
    under_guard: Number(pct) < DISK_MIN_FREE_PCT || nowMs - at > DISK_FILE_MAX_AGE_MS,
  };
}
