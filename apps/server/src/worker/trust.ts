import type { Db } from '../db/kysely.ts';
import type { Logger } from '../lib/log.ts';
import { promoteTrusted } from '../moderation/trust.ts';
import type { JobHandler } from './types.ts';

/** The daily trust rule (P3c, A§13.1; owner Q3): the database's function decides and audits; the log has the count. */
export const TRUST_PROMOTE_JOB = 'trust_promote';

export function trustPromoteJob(db: Db, logger: Logger): JobHandler {
  return async () => {
    logger.info({ promoted: await promoteTrusted(db, null) }, 'trust_promote');
  };
}
