// The deletion walk's helpers (P3d criteria 1 and 5, A§13.5): every place a user's id can sit, read from the schema.
// FK columns come from pg_catalog; the other uuid columns and the jsonb holders are committed lists. A uuid column
// that is in neither fails the walk test, so a later phase's table (P6's comments, votes, follows) must join it.

export type Queryable = { query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> };

export type OnDelete = 'CASCADE' | 'SET NULL' | 'RESTRICT';
export type Fk = { table: string; column: string; onDelete: OnDelete };

const ACTIONS: Record<string, OnDelete> = { c: 'CASCADE', n: 'SET NULL', r: 'RESTRICT' };

/** Every column of a public table with a foreign key to app_user(id), with its ON DELETE action. */
export async function fkColumns(client: Queryable): Promise<Fk[]> {
  const r = await client.query(
    `SELECT cl.relname AS t, a.attname AS c, k.confdeltype AS d
       FROM pg_constraint k
       JOIN pg_class cl ON cl.oid = k.conrelid
       JOIN pg_namespace n ON n.oid = cl.relnamespace AND n.nspname = 'public'
       JOIN LATERAL unnest(k.conkey) u(attnum) ON true
       JOIN pg_attribute a ON a.attrelid = cl.oid AND a.attnum = u.attnum
      WHERE k.contype = 'f' AND k.confrelid = 'public.app_user'::regclass
      ORDER BY 1, 2`,
  );
  return r.rows.map((x) => {
    const onDelete = ACTIONS[String(x.d)];
    if (onDelete === undefined) throw new Error(`ON DELETE ${String(x.d)} is not covered by the walk`);
    return { table: String(x.t), column: String(x.c), onDelete };
  });
}

/** Every uuid (or uuid[]) column of a public table, as `table.column`. */
export async function uuidColumns(client: Queryable): Promise<string[]> {
  const r = await client.query(
    `SELECT cl.relname || '.' || a.attname AS col
       FROM pg_attribute a
       JOIN pg_class cl ON cl.oid = a.attrelid AND cl.relkind IN ('r', 'p')
       JOIN pg_namespace n ON n.oid = cl.relnamespace AND n.nspname = 'public'
      WHERE a.attnum > 0 AND NOT a.attisdropped AND a.atttypid IN ('uuid'::regtype, 'uuid[]'::regtype)
      ORDER BY 1`,
  );
  return r.rows.map((x) => String(x.col));
}

/** 'user': a bare user id. 'polymorphic': a user's id for some kinds of target. */
export const USER_COLUMNS: Record<string, 'user' | 'polymorphic'> = {
  'audit_log.actor_id': 'user',
  'audit_log.target_id': 'polymorphic',
  'moderation_action.target_id': 'polymorphic',
  'notice.target_id': 'polymorphic',
  'content_ip_log.target_id': 'polymorphic',
};

/** Every other uuid column: a primary key or the id of another kind of row. */
export const NOT_USER_COLUMNS = [
  'app_user.id',
  'app_user.invite_id',
  'auth_challenge.id',
  'blocked_hash.moderation_action_id',
  'content_ip_log.id',
  'data_export.id',
  'email_code.id',
  'invite.id',
  'media.id',
  'media.museum_id',
  'media.review_id',
  'media_chunk.media_id',
  'media_variant.media_id',
  'mk_list_member.list_version_id',
  'mk_list_member.museum_id',
  'mk_list_version.id',
  'moderation_action.id',
  'moderation_action.notice_id',
  'museum.id',
  'museum_alias.id',
  'museum_alias.museum_id',
  'museum_change.id',
  'museum_change.museum_id',
  'museum_image.museum_id',
  'museum_slug_redirect.museum_id',
  'museum_source_row.candidate_ids',
  'museum_source_row.matched_museum_id',
  'museum_stats.museum_id',
  'notice.id',
  'passkey.ref',
  'review.id',
  'review.museum_id',
  'review.visit_id',
  'review_revision.id',
  'review_revision.review_id',
  'session.ref',
  'visit.id',
  'visit.museum_id',
  'visit_import.id',
  'wishlist.museum_id',
];

/**
 * Every foreign key to app_user(id) and its ON DELETE action: CASCADE for the member's own rows, SET NULL for the
 * records about others' actions (they stay, without the id), RESTRICT for media.user_id (the job deletes the photos
 * first: their files and keys live outside the database).
 */
export const FK_ACTIONS: Record<string, OnDelete> = {
  'content_ip_log.user_id': 'SET NULL',
  'data_export.user_id': 'CASCADE',
  'invite.created_by': 'SET NULL',
  'media.decided_by': 'SET NULL',
  'media.user_id': 'RESTRICT',
  'mk_list_version.published_by': 'SET NULL',
  'moderation_action.actor_id': 'SET NULL',
  'moderation_action.affected_user_id': 'SET NULL',
  'museum_change.decided_by': 'SET NULL',
  'museum_change.reporter_id': 'SET NULL',
  'passkey.user_id': 'CASCADE',
  'posting.changed_by': 'SET NULL',
  'review.user_id': 'CASCADE',
  'session.user_id': 'CASCADE',
  'visit.user_id': 'CASCADE',
  'visit_import.user_id': 'CASCADE',
  'wishlist.user_id': 'CASCADE',
};

/** UUID_COLUMNS: every uuid column that is not a foreign key to app_user, classified. */
export const UUID_COLUMNS: Record<string, 'user' | 'polymorphic' | 'not_user'> = {
  ...USER_COLUMNS,
  ...Object.fromEntries(NOT_USER_COLUMNS.map((c) => [c, 'not_user' as const])),
};

/** Columns that may hold a user id inside json. */
export const JSONB_HOLDERS = ['job.payload', 'email_code.pending', 'audit_log.detail'];

/** The walk's columns: the FKs, the bare and polymorphic user ids, the jsonb holders. */
export const WALK_COLUMNS = [
  ...Object.keys(FK_ACTIONS),
  ...Object.entries(UUID_COLUMNS)
    .filter(([, k]) => k !== 'not_user')
    .map(([c]) => c),
  ...JSONB_HOLDERS,
].sort();

export type Reference = { table: string; column: string; count: number };

/** Every column where the id appears: an FK column, a user/polymorphic column, or (by text) a jsonb holder. */
export async function references(client: Queryable, userId: string): Promise<Reference[]> {
  const cols: { table: string; column: string; text: boolean }[] = [];
  for (const f of await fkColumns(client)) cols.push({ table: f.table, column: f.column, text: false });
  for (const [c, kind] of Object.entries(UUID_COLUMNS))
    if (kind !== 'not_user') cols.push({ ...split(c), text: false });
  for (const c of JSONB_HOLDERS) cols.push({ ...split(c), text: true });
  const found: Reference[] = [];
  for (const c of cols) {
    // Names come from the catalogue and the committed lists above, never from input.
    const where = c.text ? `strpos("${c.column}"::text, $1) > 0` : `"${c.column}" = $1::uuid`;
    const r = await client.query(`SELECT count(*) AS n FROM public."${c.table}" WHERE ${where}`, [userId]);
    const count = Number(r.rows[0]?.n ?? 0);
    if (count > 0) found.push({ table: c.table, column: c.column, count });
  }
  return found.sort((a, b) => `${a.table}.${a.column}`.localeCompare(`${b.table}.${b.column}`));
}

function split(c: string): { table: string; column: string } {
  const [table, column] = c.split('.');
  return { table: table as string, column: column as string };
}
