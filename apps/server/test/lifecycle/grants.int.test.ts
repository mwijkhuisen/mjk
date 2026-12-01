import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMigratedDb, type TestDb } from '../db.ts';

// P3d (db/migrations/20261205000001_lifecycle.sql): who may do what with the lifecycle columns, per login.

let db: TestDb;
let admin: pg.Pool;
beforeAll(async () => {
  db = await createMigratedDb();
  admin = new pg.Pool({ connectionString: db.urls.admin, max: 2 });
}, 120_000);
afterAll(async () => {
  await admin.end();
  await db.drop();
});

const LOGINS = ['mjk_api', 'mjk_worker', 'mjk_ssr', 'mjk_migrator', 'mjk_backup'] as const;
const colHas = async (login: string, table: string, col: string, priv: string) =>
  (
    await admin.query<{ h: boolean }>('SELECT has_column_privilege($1, $2, $3, $4) AS h', [
      login,
      `public.${table}`,
      col,
      priv,
    ])
  ).rows[0]?.h;
const tabHas = async (login: string, table: string, priv: string) =>
  (await admin.query<{ h: boolean }>('SELECT has_table_privilege($1, $2, $3) AS h', [login, `public.${table}`, priv]))
    .rows[0]?.h;

describe('grants', () => {
  it('mjk_worker reads exactly the export columns, never the secrets', async () => {
    const reads: Record<string, string[]> = {
      notice: [
        'id',
        'target_kind',
        'target_id',
        'category',
        'explanation',
        'notifier_name',
        'notifier_email',
        'good_faith',
        'locale',
        'received_at',
        'decision',
        'decided_at',
      ],
      moderation_action: [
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
        'actor_id',
        'notice_id',
        'created_at',
      ],
      audit_log: ['id', 'at', 'action', 'actor_kind', 'actor_id', 'target_kind', 'target_id'],
      app_user: [
        'role',
        'trusted_at',
        'trust_hold_at',
        'profile_restricted_at',
        'banned_until',
        'ban_reason',
        'invite_id',
        'deletion_choice',
        'deleted_at',
      ],
      invite: ['id', 'created_by', 'created_at'],
      posting: ['changed_at', 'changed_by'],
      mk_list_version: ['published_by', 'published_on'],
      museum_change: [
        'decided_by',
        'decided_at',
        'reporter_id',
        'note',
        'field',
        'new',
        'state',
        'museum_id',
        'created_at',
      ],
    };
    for (const [t, cols] of Object.entries(reads))
      for (const c of cols) expect(await colHas('mjk_worker', t, c, 'SELECT'), `${t}.${c}`).toBe(true);
    for (const [t, c] of [
      ['moderation_action', 'removed_text'],
      ['audit_log', 'detail'],
      ['app_user', 'password_hash'],
      ['app_user', 'webauthn_user_id'],
    ] as const)
      expect(await colHas('mjk_worker', t, c, 'SELECT'), `${t}.${c}`).toBe(false);
  });

  it('mjk_worker purges the records only through retention_purge_records(): no DELETE on them, no UPDATE of the reporter', async () => {
    for (const t of ['notice', 'moderation_action', 'handle_reservation'])
      expect(await tabHas('mjk_worker', t, 'DELETE'), t).toBe(false);
    expect(await tabHas('mjk_worker', 'handle_reservation', 'SELECT')).toBe(true);
    for (const c of ['reporter_id', 'note', 'field'])
      expect(await colHas('mjk_worker', 'museum_change', c, 'UPDATE'), c).toBe(false);
    for (const p of ['INSERT', 'UPDATE']) expect(await tabHas('mjk_worker', 'handle_reservation', p), p).toBe(false);
    expect(await colHas('mjk_worker', 'handle_reservation', 'until', 'UPDATE')).toBe(false);
    expect(await tabHas('mjk_worker', 'app_user', 'DELETE')).toBe(false);
    for (const l of LOGINS) {
      const has = (
        await admin.query<{ h: boolean }>(
          "SELECT has_function_privilege($1, 'public.retention_purge_records()', 'EXECUTE') AS h",
          [l],
        )
      ).rows[0]?.h;
      expect(has, l).toBe(l === 'mjk_worker' || l === 'mjk_migrator');
    }
    const fn = (
      await admin.query<{ proconfig: string[]; prosecdef: boolean; owner: string }>(
        `SELECT proconfig, prosecdef, pg_get_userbyid(proowner) AS owner
           FROM pg_proc WHERE oid = 'public.retention_purge_records()'::regprocedure`,
      )
    ).rows[0];
    expect(fn).toEqual({
      proconfig: ['search_path=pg_catalog, pg_temp', 'TimeZone=UTC'],
      prosecdef: true,
      owner: 'mjk_migrator',
    });
  });

  it('mjk_api reads handle_reservation and updates the deletion and terms columns, never the handle', async () => {
    expect(await tabHas('mjk_api', 'handle_reservation', 'SELECT')).toBe(true);
    for (const p of ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'])
      expect(await tabHas('mjk_api', 'handle_reservation', p), p).toBe(false);
    for (const c of ['terms_version', 'terms_accepted_at', 'deletion_choice', 'deleted_at'])
      expect(await colHas('mjk_api', 'app_user', c, 'UPDATE'), c).toBe(true);
    expect(await colHas('mjk_api', 'app_user', 'handle', 'UPDATE')).toBe(false);
  });

  it('mjk_ssr has nothing on handle_reservation', async () => {
    for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'])
      expect(await tabHas('mjk_ssr', 'handle_reservation', p), p).toBe(false);
    expect(await colHas('mjk_ssr', 'handle_reservation', 'handle', 'SELECT')).toBe(false);
  });

  it('no login can UPDATE, DELETE or TRUNCATE audit_log, or TRUNCATE, REFERENCES or TRIGGER the new table', async () => {
    for (const l of LOGINS) {
      if (l === 'mjk_migrator') continue; // the owner
      for (const p of ['UPDATE', 'DELETE', 'TRUNCATE'])
        expect(await tabHas(l, 'audit_log', p), `${l} ${p}`).toBe(false);
      for (const c of ['at', 'detail', 'action'])
        expect(await colHas(l, 'audit_log', c, 'UPDATE'), `${l} ${c}`).toBe(false);
      for (const p of ['TRUNCATE', 'REFERENCES', 'TRIGGER'])
        expect(await tabHas(l, 'handle_reservation', p), `${l} ${p}`).toBe(false);
    }
  });
});

describe('constraints', () => {
  const user = async (status: string, choice: string | null, at: string | null) =>
    admin.query(
      `INSERT INTO app_user (email, email_verified_at, handle, display_name, status, deletion_choice, deleted_at,
         age_confirmed_at, terms_version, terms_accepted_at)
       VALUES ($1, now(), $2, 'x', $3, $4, $5, now(), 'v1', now())`,
      [
        `${Math.random().toString(36).slice(2)}@example.test`,
        `u${Math.random().toString(36).slice(2, 10)}`,
        status,
        choice,
        at,
      ],
    );

  it('app_user_deletion_state: the three go together', async () => {
    await expect(user('deleted', null, null)).rejects.toMatchObject({ code: '23514' });
    await expect(user('deleted', 'all', null)).rejects.toMatchObject({ code: '23514' });
    await expect(user('active', 'keep', new Date().toISOString())).rejects.toMatchObject({ code: '23514' });
    await expect(user('deleted', 'some', new Date().toISOString())).rejects.toMatchObject({ code: '23514' });
    await user('deleted', 'keep', new Date().toISOString());
    await user('active', null, null);
  });

  it('handle_reservation refuses a handle that fails the format', async () => {
    for (const h of ['ab', 'ABC_def', 'bad-handle', 'x'.repeat(31)])
      await expect(
        admin.query('INSERT INTO handle_reservation (handle, until) VALUES ($1, now())', [h]),
        h,
      ).rejects.toMatchObject({ code: '23514' });
    await admin.query("INSERT INTO handle_reservation (handle, until) VALUES ('good_one', now())");
  });
});
