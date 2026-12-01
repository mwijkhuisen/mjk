import { sql } from 'kysely';
import { z } from 'zod';
import { ACCOUNT_DELETE_JOB, type DeletionChoice, requestDeletion } from '../lifecycle/deletion.ts';
import { AdminError, EXIT_USAGE } from '../museums/curation.ts';
import type { Command } from './cli.ts';

// `admin deletion replay` (A§13.5, A§17.6, P3d Q5): after a restore, re-applies every deletion made since the
// snapshot. The ids file (`<uuid>` or `<uuid> all|keep` per line, `#` comments) is built by the owner from
// production's audit_log or the deletion mails; it holds ids and choice codes only. Every account the restored
// database holds as `deleted` is re-queued too (the dump leaves `job` out). The worker does the work (this role has
// no R2 key and cannot run delete_account()); the replayed jobs send no mail. Exit 0 · 64 usage · 70 a job failed
// · 75 timeout.

export const EXIT_FAILED = 70;
export const EXIT_TIMEOUT = 75;
/** The polling interval of --wait; a test shortens it. */
export const waitPoll = { ms: 2000 };

const LINE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[ \t]+(all|keep))?$/i;

/** The ids of a file; a bad line is a usage error that names its number and nothing else. No choice means `all`. */
export function parseIds(text: string): { id: string; choice: DeletionChoice }[] {
  const seen = new Map<string, DeletionChoice>();
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] as string).trim();
    if (line === '' || line.startsWith('#')) continue;
    const m = LINE.exec(line);
    if (m === null) throw new AdminError(EXIT_USAGE, `bad_line_${i + 1}`);
    const id = (m[1] as string).toLowerCase();
    // The first line of an id wins; a later `all` for an id listed as `keep` does not widen it silently.
    if (!seen.has(id)) seen.set(id, m[2]?.toLowerCase() === 'keep' ? 'keep' : 'all');
  }
  return [...seen].map(([id, choice]) => ({ id, choice }));
}

const Seconds = z.string().regex(/^[1-9][0-9]{0,6}$/);

export const deletionReplay: Command['run'] = async (ctx) => {
  const file = ctx.flags.get('ids-file');
  const t = ctx.flags.get('timeout-s');
  const timeout = t === undefined ? 1800 : Seconds.safeParse(t).success ? Number(t) : undefined;
  if (timeout === undefined || file === true || (t !== undefined && !ctx.flags.has('wait'))) {
    throw new AdminError(EXIT_USAGE, 'usage');
  }
  let text = '';
  if (file !== undefined) {
    try {
      // `-` is stdin, so the runbook can pipe the file into `docker compose run -T`.
      text = await ctx.io.readFile(file === '-' ? '/dev/stdin' : file);
    } catch {
      throw new AdminError(EXIT_USAGE, 'ids_file_unreadable');
    }
  }
  const ids = parseIds(text);
  const started = (await sql<{ t: Date }>`SELECT now() AS t`.execute(ctx.db)).rows[0]?.t as Date;

  const counts = { requested: 0, queued: 0, absent: 0 };
  const done = new Set<string>();
  const run = async (userId: string, choice: DeletionChoice) => {
    done.add(userId);
    const r = await ctx.db
      .transaction()
      .execute((trx) => requestDeletion(trx, { userId, choice, actor: { kind: 'system' }, replay: true }));
    counts[r] += 1;
  };
  for (const { id, choice } of ids) await run(id, choice);
  // Accounts the restored database holds as `deleted` whose job is gone (the dump excludes `job`).
  const left = await sql<{ id: string }>`
    SELECT id FROM app_user u WHERE status = 'deleted' AND NOT EXISTS (
      SELECT 1 FROM job WHERE kind = ${ACCOUNT_DELETE_JOB} AND state IN ('queued', 'running') AND payload->>'user_id' = u.id::text)`.execute(
    ctx.db,
  );
  for (const { id } of left.rows) if (!done.has(id)) await run(id, 'all');
  ctx.io.out(JSON.stringify(counts));

  if (!ctx.flags.has('wait')) return 0;
  const deadline = Date.now() + timeout * 1000;
  for (;;) {
    const r = await sql<{ open: string; failed: string }>`
      SELECT count(*) FILTER (WHERE state IN ('queued', 'running')) AS open,
             count(*) FILTER (WHERE state = 'failed' AND finished_at >= ${started}) AS failed
      FROM job WHERE kind = ${ACCOUNT_DELETE_JOB}`.execute(ctx.db);
    const row = r.rows[0] as { open: string; failed: string };
    if (Number(row.open) === 0) return Number(row.failed) > 0 ? EXIT_FAILED : 0;
    if (Date.now() >= deadline) return EXIT_TIMEOUT;
    await new Promise((res) => setTimeout(res, waitPoll.ms));
  }
};
