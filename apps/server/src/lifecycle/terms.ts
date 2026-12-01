import { TERMS_VERSION } from '@mjk/contracts';
import { z } from 'zod';
import { settingsOf } from '../auth/me.ts';
import type { Db } from '../db/kysely.ts';
import { enqueueMailTermsChanged } from '../mail/payloads.ts';
import { enqueueIn } from '../worker/queue.ts';
import type { JobHandler } from '../worker/types.ts';

// The terms announcement (P3d, owner Q8; A§13.1 Art. 14): `admin terms announce` queues one `terms_announce` job.
// Each run mails the next BATCH active members who have not accepted the current version (by id, after the cursor
// in its payload), one `mail_terms_changed` job each, then queues itself again an hour later with the new cursor
// until none are left: at most BATCH mails an hour, so a large membership never floods the month's mail budget.

export const TERMS_ANNOUNCE_JOB = 'terms_announce';
export const BATCH = 10;
export const NEXT_RUN_MS = 3_600_000;

const Payload = z.strictObject({ after: z.uuid().optional() });

/** How many active members have not accepted the current terms. */
export async function countUnaccepted(db: Db): Promise<number> {
  const r = await db
    .selectFrom('app_user')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where('status', '=', 'active')
    .where('terms_version', '<>', TERMS_VERSION)
    .executeTakeFirstOrThrow();
  return Number(r.n);
}

export function termsAnnounceJob(db: Db): JobHandler {
  return async (payload) => {
    const p = Payload.safeParse(payload);
    const after = p.success ? p.data.after : undefined;
    await db.transaction().execute(async (trx) => {
      let q = trx
        .selectFrom('app_user')
        .select(['id', 'settings'])
        .where('status', '=', 'active')
        .where('terms_version', '<>', TERMS_VERSION)
        .orderBy('id')
        .limit(BATCH);
      if (after !== undefined) q = q.where('id', '>', after);
      const rows = await q.execute();
      for (const r of rows) {
        await enqueueMailTermsChanged(trx, { userId: r.id, locale: settingsOf(r.settings).locale });
      }
      const last = rows.at(-1);
      // A short batch is the last one; a full one may be followed by more, and the next run finds out.
      if (last !== undefined && rows.length === BATCH) {
        await enqueueIn(trx, TERMS_ANNOUNCE_JOB, { after: last.id }, { runAt: new Date(Date.now() + NEXT_RUN_MS) });
      }
    });
    return 'consumed';
  };
}
