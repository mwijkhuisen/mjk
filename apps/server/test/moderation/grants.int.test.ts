import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPassportDb, type PassportDb } from '../passport/fixtures.ts';

// P3c WP1.1 (db/migrations/20261201000001_moderation.sql): who may do what with the moderation tables, per
// login and per column, and what is left of audit_log's INSERT.

const TABLES = ['notice', 'moderation_action'] as const;
const PRIVS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] as const;
const DENIED = '42501';

let p: PassportDb;
let backup: pg.Pool;
beforeAll(async () => {
  p = await openPassportDb();
  backup = new pg.Pool({ connectionString: p.tdb.urls.mjk_backup, max: 2 });
}, 120_000);
afterAll(async () => {
  await backup.end();
  await p.close();
});

const sorted = (xs: readonly string[]) => [...xs].sort();
const tablePrivs = async (login: string, rel: string) =>
  (
    await p.owner.query<{ priv: string; has: boolean }>(
      'SELECT x AS priv, has_table_privilege($1, $2, x) AS has FROM unnest($3::text[]) AS x',
      [login, `public.${rel}`, [...PRIVS]],
    )
  ).rows
    .filter((r) => r.has)
    .map((r) => r.priv);
/** The columns a login holds a privilege on, whether table-level (every column) or column-level. */
const colPrivs = async (login: string, table: string, privilege: 'SELECT' | 'INSERT' | 'UPDATE') =>
  (
    await p.owner.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.column_privileges
        WHERE table_schema = 'public' AND table_name = $1 AND grantee = $2 AND privilege_type = $3`,
      [table, login, privilege],
    )
  ).rows
    .map((r) => r.column_name)
    .sort();
const columnsOf = async (table: string) =>
  (
    await p.owner.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1",
      [table],
    )
  ).rows.map((r) => r.column_name);
const denied = (pool: pg.Pool, sql: string) => expect(pool.query(sql), sql).rejects.toMatchObject({ code: DENIED });

describe('the new tables', () => {
  it('mjk_api reads both, never DELETE, TRUNCATE, REFERENCES or TRIGGER; mjk_worker and mjk_ssr hold no table-level privilege, mjk_backup only SELECT', async () => {
    for (const t of TABLES) {
      expect(sorted(await tablePrivs('mjk_api', t)), `api ${t}`).toEqual(['SELECT']);
      expect(await tablePrivs('mjk_worker', t), `worker ${t}`).toEqual([]);
      expect(await tablePrivs('mjk_ssr', t), `ssr ${t}`).toEqual([]);
      expect(await tablePrivs('mjk_backup', t), `backup ${t}`).toEqual(['SELECT']); // pg_read_all_data
    }
  });

  it('column grants: notice', async () => {
    const all = sorted(await columnsOf('notice'));
    expect(await colPrivs('mjk_api', 'notice', 'SELECT')).toEqual(all);
    expect(await colPrivs('mjk_api', 'notice', 'INSERT')).toEqual(
      sorted([
        'target_kind',
        'target_id',
        'category',
        'explanation',
        'notifier_name',
        'notifier_email',
        'good_faith',
        'locale',
      ]),
    );
    expect(await colPrivs('mjk_api', 'notice', 'UPDATE')).toEqual(sorted(['decision', 'decided_at']));
    const readable = sorted([
      'id',
      'target_kind',
      'target_id',
      'category',
      'notifier_email',
      'locale',
      'received_at',
      'ack_sent_at',
      'decision',
      'decided_at',
      'decision_sent_at',
    ]);
    expect(await colPrivs('mjk_worker', 'notice', 'SELECT')).toEqual(readable);
    expect(readable).not.toContain('explanation');
    expect(readable).not.toContain('notifier_name');
    expect(await colPrivs('mjk_worker', 'notice', 'INSERT')).toEqual([]);
    expect(await colPrivs('mjk_worker', 'notice', 'UPDATE')).toEqual(sorted(['ack_sent_at', 'decision_sent_at']));
    for (const priv of ['SELECT', 'INSERT', 'UPDATE'] as const)
      expect(await colPrivs('mjk_ssr', 'notice', priv), `ssr ${priv}`).toEqual([]);
  });

  it('column grants: moderation_action', async () => {
    const all = sorted(await columnsOf('moderation_action'));
    expect(await colPrivs('mjk_api', 'moderation_action', 'SELECT')).toEqual(all);
    expect(await colPrivs('mjk_api', 'moderation_action', 'INSERT')).toEqual(
      sorted([
        'target_kind',
        'target_id',
        'affected_user_id',
        'type',
        'ground_kind',
        'ground_ref',
        'facts',
        'removed_text',
        'automated',
        'until',
        'actor_id',
        'notice_id',
      ]),
    );
    expect(await colPrivs('mjk_api', 'moderation_action', 'UPDATE')).toEqual([]);
    const readable = sorted([
      'id',
      'target_kind',
      'target_id',
      'affected_user_id',
      'type',
      'ground_kind',
      'ground_ref',
      'facts',
      'automated',
      'until',
      'notice_id',
      'sor_sent_at',
      'created_at',
    ]);
    expect(await colPrivs('mjk_worker', 'moderation_action', 'SELECT')).toEqual(readable);
    expect(readable).not.toContain('removed_text');
    expect(readable).not.toContain('actor_id');
    expect(await colPrivs('mjk_worker', 'moderation_action', 'INSERT')).toEqual([]);
    expect(await colPrivs('mjk_worker', 'moderation_action', 'UPDATE')).toEqual(['sor_sent_at']);
    for (const priv of ['SELECT', 'INSERT', 'UPDATE'] as const)
      expect(await colPrivs('mjk_ssr', 'moderation_action', priv), `ssr ${priv}`).toEqual([]);
  });

  it('a login cannot read or write what it holds no grant on', async () => {
    await denied(p.pools.worker, 'SELECT explanation FROM notice');
    await denied(p.pools.worker, 'SELECT notifier_name FROM notice');
    await denied(p.pools.worker, 'SELECT * FROM notice');
    await denied(p.pools.worker, 'SELECT removed_text FROM moderation_action');
    await denied(p.pools.worker, 'SELECT actor_id FROM moderation_action');
    await denied(p.pools.worker, 'SELECT * FROM moderation_action');
    await denied(p.pools.worker, 'UPDATE notice SET decision = decision WHERE false');
    await denied(p.pools.worker, 'UPDATE moderation_action SET type = type WHERE false');
    await denied(p.pools.worker, 'DELETE FROM notice');
    await denied(p.pools.api, 'UPDATE notice SET ack_sent_at = ack_sent_at WHERE false');
    await denied(p.pools.api, 'UPDATE notice SET explanation = explanation WHERE false');
    await denied(p.pools.api, 'UPDATE moderation_action SET sor_sent_at = sor_sent_at WHERE false');
    await denied(p.pools.api, 'UPDATE moderation_action SET facts = facts WHERE false');
    await denied(p.pools.api, 'DELETE FROM notice');
    await denied(p.pools.api, 'DELETE FROM moderation_action');
    await denied(p.pools.api, 'TRUNCATE notice');
    // The columns that are not an input: the sent times, the decision, the id and the clock.
    await denied(
      p.pools.api,
      "INSERT INTO notice (target_kind, target_id, category, explanation, locale, decision) VALUES ('review', gen_random_uuid(), 'csam', 'x', 'nl', NULL)",
    );
    await denied(
      p.pools.api,
      "INSERT INTO notice (id, target_kind, target_id, category, explanation, locale) VALUES (gen_random_uuid(), 'review', gen_random_uuid(), 'csam', 'x', 'nl')",
    );
    await denied(
      p.pools.api,
      "INSERT INTO moderation_action (target_kind, target_id, type, sor_sent_at) VALUES ('media', gen_random_uuid(), 'approve', now())",
    );
    await denied(
      p.pools.api,
      "INSERT INTO moderation_action (target_kind, target_id, type, created_at) VALUES ('media', gen_random_uuid(), 'approve', now())",
    );
  });

  it('mjk_ssr reads nothing of them', async () => {
    for (const t of TABLES) await denied(p.pools.ssr, `SELECT 1 FROM ${t}`);
  });

  it('what mjk_api and mjk_worker may do works', async () => {
    const r = await p.pools.api
      .query<{ id: string }>(
        `INSERT INTO notice (target_kind, target_id, category, explanation, notifier_name, notifier_email, good_faith, locale)
       VALUES ('review', gen_random_uuid(), 'terms', 'x', 'n', 'n@example.org', true, 'nl') RETURNING id`,
      )
      .catch((e: { code?: string }) => e);
    // RETURNING needs SELECT on the returned column: the api holds SELECT on notice, so it works.
    expect(r).toHaveProperty('rows');
    const id = (r as { rows: { id: string }[] }).rows[0]?.id as string;
    await p.pools.worker.query('UPDATE notice SET ack_sent_at = now() WHERE id = $1', [id]);
    await p.pools.api.query("UPDATE notice SET decision = 'no_action', decided_at = now() WHERE id = $1", [id]);
    await p.pools.worker.query('UPDATE notice SET decision_sent_at = now() WHERE id = $1', [id]);
    const a = await p.pools.api.query<{ id: string }>(
      `INSERT INTO moderation_action (target_kind, target_id, type, ground_kind, ground_ref, facts, notice_id)
       VALUES ('media', gen_random_uuid(), 'reject', 'terms', 'portrait', 'f', $1) RETURNING id`,
      [id],
    );
    const aid = a.rows[0]?.id as string;
    await p.pools.worker.query('UPDATE moderation_action SET sor_sent_at = now() WHERE id = $1', [aid]);
    const seen = await p.pools.worker.query('SELECT id, notifier_email, decision FROM notice WHERE id = $1', [id]);
    expect(seen.rows[0]).toMatchObject({ notifier_email: 'n@example.org', decision: 'no_action' });
  });
});

describe('the other grants of the migration', () => {
  it('mjk_api: review.state, review_revision, blocked_hash, app_user.profile_restricted_at', async () => {
    expect(await colPrivs('mjk_api', 'review', 'UPDATE')).toContain('state');
    expect(await colPrivs('mjk_api', 'review', 'UPDATE')).not.toContain('user_id');
    expect(sorted(await tablePrivs('mjk_api', 'review_revision'))).toEqual(['INSERT', 'SELECT']);
    expect(await colPrivs('mjk_api', 'review_revision', 'UPDATE')).toEqual([]);
    expect(sorted(await tablePrivs('mjk_api', 'blocked_hash'))).toEqual(['INSERT', 'SELECT']);
    expect(await colPrivs('mjk_api', 'app_user', 'UPDATE')).toContain('profile_restricted_at');
    expect(await colPrivs('mjk_worker', 'app_user', 'UPDATE')).toEqual([]);
    expect(await colPrivs('mjk_worker', 'app_user', 'SELECT')).not.toContain('profile_restricted_at');
    expect(await colPrivs('mjk_ssr', 'app_user', 'SELECT')).toEqual([]);
    await denied(p.pools.api, 'UPDATE review_revision SET body = body WHERE false');
    await denied(p.pools.api, 'DELETE FROM blocked_hash');
    await denied(p.pools.api, 'UPDATE blocked_hash SET reason = reason WHERE false');
    await denied(
      p.pools.worker,
      "INSERT INTO blocked_hash (sha256, reason) VALUES (decode(repeat('ab', 32), 'hex'), 'x')",
    );
  });

  it('the public objects keep their grants after CREATE OR REPLACE', async () => {
    for (const v of ['pub_profile', 'pub_media'])
      for (const login of ['mjk_api', 'mjk_ssr'])
        expect(await tablePrivs(login, v), `${login} ${v}`).toEqual(['SELECT']);
    const fn = await p.owner.query<{ proname: string; acl: string[]; owner: string }>(
      `SELECT p.proname, p.proacl::text[] AS acl, pg_get_userbyid(p.proowner) AS owner
         FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
          AND p.proname IN ('pub_visit_log', 'pub_wishlist_of', 'pub_review', 'pub_reviews_of_museum', 'pub_reviews_of_user')`,
    );
    expect(fn.rows).toHaveLength(5);
    for (const r of fn.rows) {
      expect(r.owner, r.proname).toBe('mjk_migrator');
      expect(
        r.acl.some((a) => a.startsWith('=')),
        `${r.proname} PUBLIC`,
      ).toBe(false);
      expect(sorted(r.acl.map((a) => a.split('=')[0] as string)), r.proname).toEqual(
        sorted(['mjk_migrator', 'mjk_api', 'mjk_ssr']),
      );
    }
  });
});

describe('audit_log', () => {
  const COLUMNS = ['actor_id', 'actor_kind', 'action', 'target_kind', 'target_id', 'detail'];

  it('mjk_api and mjk_worker hold INSERT on six columns only, no table-level INSERT', async () => {
    for (const login of ['mjk_api', 'mjk_worker']) {
      expect(await tablePrivs(login, 'audit_log'), `${login} table`).toEqual(login === 'mjk_api' ? ['SELECT'] : []);
      expect(await colPrivs(login, 'audit_log', 'INSERT'), `${login} insert`).toEqual(sorted(COLUMNS));
      expect(await colPrivs(login, 'audit_log', 'UPDATE'), `${login} update`).toEqual([]);
    }
    expect(await colPrivs('mjk_api', 'audit_log', 'SELECT')).toEqual(sorted(await columnsOf('audit_log')));
    expect(await colPrivs('mjk_worker', 'audit_log', 'SELECT')).toEqual([]);
  });

  it('nobody can UPDATE, DELETE or TRUNCATE audit_log', async () => {
    const pools = { mjk_api: p.pools.api, mjk_ssr: p.pools.ssr, mjk_worker: p.pools.worker, mjk_backup: backup };
    for (const [login, pool] of Object.entries(pools)) {
      await expect(
        pool.query("UPDATE audit_log SET action = 'x' WHERE false"),
        `${login} UPDATE`,
      ).rejects.toMatchObject({ code: DENIED });
      await expect(pool.query('DELETE FROM audit_log'), `${login} DELETE`).rejects.toMatchObject({ code: DENIED });
      await expect(pool.query('TRUNCATE audit_log'), `${login} TRUNCATE`).rejects.toMatchObject({ code: DENIED });
    }
  });

  it('an INSERT that names at is refused, one that does not works', async () => {
    for (const [login, pool] of [
      ['mjk_api', p.pools.api],
      ['mjk_worker', p.pools.worker],
    ] as const) {
      await expect(
        pool.query(
          "INSERT INTO audit_log (at, actor_kind, action) VALUES (now() - interval '5 years', 'system', 'x.y')",
        ),
        `${login} at`,
      ).rejects.toMatchObject({ code: DENIED });
      await expect(
        pool.query("INSERT INTO audit_log (actor_kind, action) VALUES ('system', 'x.y')"),
        login,
      ).resolves.toBeDefined();
      await expect(
        pool.query(
          `INSERT INTO audit_log (actor_id, actor_kind, action, target_kind, target_id, detail)
           VALUES (gen_random_uuid(), 'moderator', 'review.remove', 'review', gen_random_uuid(), '{"k":1}')`,
        ),
        `${login} all six`,
      ).resolves.toBeDefined();
    }
  });

  it('mjk_ssr and mjk_backup hold nothing on audit_log to write', async () => {
    for (const login of ['mjk_ssr', 'mjk_backup']) {
      expect(await colPrivs(login, 'audit_log', 'INSERT'), login).toEqual([]);
      expect(await colPrivs(login, 'audit_log', 'UPDATE'), login).toEqual([]);
    }
    await denied(p.pools.ssr, "INSERT INTO audit_log (actor_kind, action) VALUES ('system', 'x.y')");
    await denied(backup, "INSERT INTO audit_log (actor_kind, action) VALUES ('system', 'x.y')");
  });
});
