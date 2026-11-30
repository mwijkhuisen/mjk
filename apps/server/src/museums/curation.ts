import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import { formatInstant, parseDate, parseInstantMs, startOfDayMs, todayAmsterdam } from '../admin/dates.ts';
import { writeAudit } from '../audit.ts';
import type { Db } from '../db/kysely.ts';
import type { DB } from '../db/types.ts';
import { isPriceFresh } from '../passport/savings.ts';
import { enqueueStats } from '../reviews/stats-queue.ts';
import { escapeCell, readCsv, unescapeCell, writeCsv } from './csv.ts';
import { MUSEUMKAART_STATUSES, PHOTO_POLICIES, PINNABLE_FIELDS, QID } from './fields.ts';
import { uniqueSlug } from './slug.ts';

// The owner's curation of the museum catalogue (A§7.5, plan §2.6): the Museumkaart flag, the price,
// the bulk CSV and the frozen list. Everything here writes as `mjk_api` on the caller's transaction (the CLI
// and the admin routes share it: P3c PR 3), every changed column leaves a `museum_change` row (origin 'admin',
// state 'applied', `decided_by` the actor) and each call writes exactly one `audit_log` row of codes and counts.

export const EXIT_USAGE = 64;
export const EXIT_DATA = 65;
export const EXIT_NOT_FOUND = 66;

/** A failure with a fixed code and the exit code the CLI maps it to. The message is the code. */
export class AdminError extends Error {
  readonly code: string;
  readonly exit: number;
  constructor(exit: number, code: string) {
    super(code);
    this.exit = exit;
    this.code = code;
  }
}

export type Trx = Transaction<DB>;

/** Who curates: the CLI is `{ id: null, kind: 'admin' }`, a route the signed-in staff member. */
export type CurationActor = { id: string | null; kind: 'admin' | 'moderator' };
export const CLI_ACTOR: CurationActor = { id: null, kind: 'admin' };

/** The call's one audit row: a fixed code, the target's id and counts or codes in `detail` (never a typed value). */
export const auditAs = (
  trx: Trx,
  actor: CurationActor,
  action: string,
  targetKind: string | null,
  targetId: string | null,
  detail: Readonly<Record<string, string | number | boolean | null>> = {},
): Promise<void> => writeAudit(trx, { actorId: actor.id, actorKind: actor.kind, action, targetKind, targetId, detail });

/** The editable curated columns, in CSV order. Timestamps are milliseconds, dates `YYYY-MM-DD`. */
export const EDITABLE = [
  'museumkaart_status',
  'mk_since',
  'mk_until',
  'mk_last_verified_at',
  'admission_adult_cents',
  'price_verified_at',
  'photo_policy',
  'closed_on',
  'temp_closed',
  'temp_closed_until',
  'hidden',
] as const;
export type Editable = (typeof EDITABLE)[number];

export type Curated = {
  museumkaart_status: string;
  mk_since: string | null;
  mk_until: string | null;
  mk_last_verified_at: number | null;
  admission_adult_cents: number | null;
  price_verified_at: number | null;
  photo_policy: string;
  closed_on: string | null;
  temp_closed: boolean;
  temp_closed_until: string | null;
  hidden: boolean;
};

export type MuseumRow = { id: string; wikidata_qid: string | null; slug: string; name: string; cur: Curated };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

type DbRow = {
  id: string;
  wikidata_qid: string | null;
  slug: string;
  name: string;
  museumkaart_status: string;
  mk_since: string | null;
  mk_until: string | null;
  mk_last_verified_at: Date | null;
  admission_adult_cents: number | null;
  price_verified_at: Date | null;
  photo_policy: string;
  closed_on: string | null;
  temp_closed: boolean;
  temp_closed_until: string | null;
  hidden: boolean;
};

const toRow = (r: DbRow): MuseumRow => ({
  id: r.id,
  wikidata_qid: r.wikidata_qid,
  slug: r.slug,
  name: r.name,
  cur: {
    museumkaart_status: r.museumkaart_status,
    mk_since: r.mk_since,
    mk_until: r.mk_until,
    mk_last_verified_at: r.mk_last_verified_at?.getTime() ?? null,
    admission_adult_cents: r.admission_adult_cents,
    price_verified_at: r.price_verified_at?.getTime() ?? null,
    photo_policy: r.photo_policy,
    closed_on: r.closed_on,
    temp_closed: r.temp_closed,
    temp_closed_until: r.temp_closed_until,
    hidden: r.hidden,
  },
});

const selectMuseums = (trx: Trx) =>
  trx
    .selectFrom('museum')
    .select([
      'id',
      'wikidata_qid',
      'slug',
      'name',
      'museumkaart_status',
      'mk_since',
      'mk_until',
      'mk_last_verified_at',
      'admission_adult_cents',
      'price_verified_at',
      'photo_policy',
      'closed_on',
      'temp_closed',
      'temp_closed_until',
      'hidden',
    ]);

/** A QID, a uuid or a slug. The shape is checked before SQL, so a bad reference never reaches a cast. */
export async function findMuseum(trx: Trx, ref: string): Promise<MuseumRow> {
  const column = QID.test(ref) ? 'wikidata_qid' : UUID.test(ref) ? 'id' : SLUG.test(ref) ? 'slug' : undefined;
  if (column === undefined) throw new AdminError(EXIT_NOT_FOUND, 'museum_not_found');
  const row = await selectMuseums(trx).where(column, '=', ref).forUpdate().executeTakeFirst();
  if (row === undefined) throw new AdminError(EXIT_NOT_FOUND, 'museum_not_found');
  return toRow(row);
}

// --- patches -------------------------------------------------------------------------------------

const asJson = (field: Editable, v: string | number | boolean | null): string | number | boolean | null =>
  field === 'mk_last_verified_at' || field === 'price_verified_at'
    ? v === null
      ? null
      : new Date(v as number).toISOString()
    : v;

/** The table's CHECKs, repeated so that a dry run and the report can name them. */
function checkFailed(c: Curated): boolean {
  if (c.mk_since !== null && c.mk_until !== null && c.mk_until < c.mk_since) return true;
  if (c.museumkaart_status === 'left' && c.mk_until === null) return true;
  if (c.temp_closed_until !== null && !c.temp_closed) return true;
  if (c.admission_adult_cents !== null && (c.admission_adult_cents < 0 || c.admission_adult_cents > 20000)) return true;
  return false;
}

/** The columns of `patch` that differ from `before`. */
export const diffPatch = (before: Curated, patch: Partial<Curated>): Editable[] =>
  EDITABLE.filter((f) => patch[f] !== undefined && patch[f] !== before[f]);

/** Writes the changed columns and one museum_change per column. Returns the changed fields. */
export async function applyPatch(
  trx: Trx,
  actor: CurationActor,
  id: string,
  before: Curated,
  patch: Partial<Curated>,
): Promise<Editable[]> {
  const changed = diffPatch(before, patch);
  if (changed.length === 0) return changed;
  if (checkFailed({ ...before, ...patch })) throw new AdminError(EXIT_DATA, 'check_failed');
  const set: Record<string, unknown> = {};
  for (const f of changed) {
    const v = patch[f] as string | number | boolean | null;
    set[f] = (f === 'mk_last_verified_at' || f === 'price_verified_at') && v !== null ? new Date(v as number) : v;
  }
  try {
    await trx.updateTable('museum').set(set).where('id', '=', id).execute();
    // m and the public scores leave hidden museums out (P3a): a hide or unhide queues the recompute.
    if (changed.includes('hidden')) await enqueueStats(trx);
    for (const f of changed) {
      const json = (v: string | number | boolean | null) => (v === null ? null : sql`${JSON.stringify(v)}::jsonb`);
      await trx
        .insertInto('museum_change')
        .values({
          museum_id: id,
          field: f,
          old: json(asJson(f, before[f])) as never,
          new: json(asJson(f, patch[f] as string | number | boolean | null)) as never,
          origin: 'admin',
          state: 'applied',
          decided_by: actor.id,
          decided_at: sql<Date>`now()`,
        })
        .execute();
    }
  } catch (err) {
    if ((err as { code?: unknown }).code === '23514') throw new AdminError(EXIT_DATA, 'check_failed');
    throw err;
  }
  return changed;
}

export type Summary = { slug: string; name: string; changed: Editable[] };

const summary = (m: MuseumRow, changed: Editable[]): Summary => ({ slug: m.slug, name: m.name, changed });

/** `verified` is a `YYYY-MM-DD` already validated; the default is now. */
const verifiedMs = (verified: string | undefined): number =>
  verified === undefined ? Date.now() : startOfDayMs(verified);

export type FlagOptions = { since?: string; until?: string; verified?: string };

/** The flag's rules as a patch: the status, its verification stamp and the dates. */
function flagPatch(
  cur: Curated,
  status: string,
  since: string | null | undefined,
  until: string | null | undefined,
  verifiedAt: number,
): Partial<Curated> {
  const patch: Partial<Curated> = { museumkaart_status: status, mk_last_verified_at: verifiedAt };
  if (since !== undefined) patch.mk_since = since;
  if (until !== undefined) patch.mk_until = until;
  // A museum that rejoins (or goes back to unknown) no longer has an end date, unless one is given.
  else if (status !== 'left') patch.mk_until = null;
  const final = { ...cur, ...patch };
  if (final.mk_since !== null && final.mk_until !== null && final.mk_until < final.mk_since) {
    throw new AdminError(EXIT_DATA, 'until_before_since');
  }
  return patch;
}

/** The flag's rules on a locked museum, no audit row: `flagMuseum` and the application of a member's report share it. */
export const flagCore = (trx: Trx, actor: CurationActor, m: MuseumRow, status: string, opts: FlagOptions) =>
  applyPatch(trx, actor, m.id, m.cur, flagPatch(m.cur, status, opts.since, opts.until, verifiedMs(opts.verified)));

/** The checks that need no database: the CLI runs them before it opens a connection (exit 64 before any query). */
export function checkFlag(status: string, opts: FlagOptions): void {
  if (!(MUSEUMKAART_STATUSES as readonly string[]).includes(status)) throw new AdminError(EXIT_USAGE, 'bad_status');
  if (status === 'left' && opts.until === undefined) throw new AdminError(EXIT_USAGE, 'left_needs_until');
  for (const d of [opts.since, opts.until, opts.verified]) {
    if (d !== undefined && parseDate(d) === undefined) throw new AdminError(EXIT_USAGE, 'bad_date');
  }
}

export async function flagMuseum(
  trx: Trx,
  actor: CurationActor,
  ref: string,
  status: string,
  opts: FlagOptions,
): Promise<Summary> {
  checkFlag(status, opts);
  const m = await findMuseum(trx, ref);
  const changed = await flagCore(trx, actor, m, status, opts);
  await auditAs(trx, actor, 'museum.flag', 'museum', m.id, { status, changed: changed.length });
  return summary(m, changed);
}

export const MAX_PRICE_CENTS = 20000;

const pricePatch = (price: number | null, verifiedAt: number): Partial<Curated> => ({
  admission_adult_cents: price,
  price_verified_at: verifiedAt,
});

/** The price and its verification stamp on a locked museum, no audit row (see flagCore). */
export const priceCore = (trx: Trx, actor: CurationActor, m: MuseumRow, price: number | null, verified?: string) =>
  applyPatch(trx, actor, m.id, m.cur, pricePatch(price, verifiedMs(verified)));

export function checkPrice(price: number | null, verified?: string): void {
  if (price !== null && (!Number.isInteger(price) || price < 0 || price > MAX_PRICE_CENTS)) {
    throw new AdminError(EXIT_DATA, 'bad_price');
  }
  if (verified !== undefined && parseDate(verified) === undefined) throw new AdminError(EXIT_USAGE, 'bad_date');
}

export async function priceMuseum(
  trx: Trx,
  actor: CurationActor,
  ref: string,
  price: number | null,
  verified?: string,
): Promise<Summary> {
  checkPrice(price, verified);
  const m = await findMuseum(trx, ref);
  const changed = await priceCore(trx, actor, m, price, verified);
  await auditAs(trx, actor, 'museum.price', 'museum', m.id, { changed: changed.length });
  return summary(m, changed);
}

/**
 * The route's edit (`PATCH /museums/:id`): any of the EDITABLE columns. A status takes the rules of `museum flag`
 * and a price those of `museum price` (stamped now; a status other than `left` clears `mk_until` unless the body
 * gives one), so the screen and the CLI leave the same row; a stamp the body sends wins. One applyPatch.
 */
export async function curateMuseum(
  trx: Trx,
  actor: CurationActor,
  ref: string,
  patch: Partial<Curated>,
): Promise<Summary> {
  const m = await findMuseum(trx, ref);
  const now = Date.now();
  const full: Partial<Curated> = {
    ...(patch.museumkaart_status === undefined
      ? {}
      : flagPatch(m.cur, patch.museumkaart_status, patch.mk_since, patch.mk_until, now)),
    ...(patch.admission_adult_cents === undefined ? {} : pricePatch(patch.admission_adult_cents, now)),
    ...patch,
  };
  const changed = await applyPatch(trx, actor, m.id, m.cur, full);
  await auditAs(trx, actor, 'museum.curate', 'museum', m.id, { changed: changed.length });
  return summary(m, changed);
}

export type NewMuseum = {
  name: string;
  place: string;
  municipality_code: string;
  lat: number;
  lon: number;
  website?: string | undefined;
  categories?: readonly string[] | undefined;
};

/**
 * A museum added by hand (no QID, no RCE id): a slug from its name that no museum has or ever had, the score
 * recompute queued, one `museum.add` row. A municipality code that is not in `municipality` or a value outside
 * a CHECK is `check_failed`.
 */
export async function addMuseum(
  trx: Trx,
  actor: CurationActor,
  input: NewMuseum,
): Promise<{ id: string; slug: string }> {
  const taken = new Set([
    ...(await trx.selectFrom('museum').select('slug').execute()).map((r) => r.slug),
    ...(await trx.selectFrom('museum_slug_redirect').select('old_slug').execute()).map((r) => r.old_slug),
  ]);
  const slug = uniqueSlug(input.name, input.place, taken);
  let id: string;
  try {
    const row = await trx
      .insertInto('museum')
      .values({
        slug,
        name: input.name,
        place: input.place,
        municipality_code: input.municipality_code,
        lat: input.lat,
        lon: input.lon,
        website: input.website ?? null,
        categories: [...(input.categories ?? [])],
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    id = row.id;
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    if (code === '23514' || code === '23503') throw new AdminError(EXIT_DATA, 'check_failed');
    if (code === '23505') throw new AdminError(EXIT_DATA, 'already_taken');
    throw err;
  }
  await enqueueStats(trx);
  await auditAs(trx, actor, 'museum.add', 'museum', id);
  return { id, slug };
}

// --- pinned fields -------------------------------------------------------------------------------

export type PinResult = { slug: string; name: string; changed: boolean; pinned: string[] };

const PINNABLE: readonly string[] = PINNABLE_FIELDS;

/**
 * The pin set of a locked museum, no audit row (see flagCore); `fields` are already checked. Adds fields to (or with
 * `unpin` removes them from) `pinned_fields`: the sync then leaves them as they are and counts them as `pinned`.
 * `lat` and `lon` go together (plan() pins the coordinates on either). Idempotent: an unchanged set writes nothing.
 * A change leaves one `museum_change` with both arrays.
 */
export async function pinCore(
  trx: Trx,
  actor: CurationActor,
  m: MuseumRow,
  fields: readonly string[],
  unpin: boolean,
): Promise<PinResult> {
  const named = new Set(fields);
  if (named.has('lat') || named.has('lon')) {
    named.add('lat');
    named.add('lon');
  }
  const row = await trx.selectFrom('museum').select('pinned_fields').where('id', '=', m.id).executeTakeFirstOrThrow();
  const before = row.pinned_fields;
  const set = new Set(before);
  for (const f of named) {
    if (unpin) set.delete(f);
    else set.add(f);
  }
  // In SOURCE_FIELDS order, so the same set is always the same array.
  const after = PINNABLE.filter((f) => set.has(f));
  const changed = after.length !== before.length || after.some((f, i) => before[i] !== f);
  if (changed) {
    await trx.updateTable('museum').set({ pinned_fields: after }).where('id', '=', m.id).execute();
    await trx
      .insertInto('museum_change')
      .values({
        museum_id: m.id,
        field: 'pinned_fields',
        // jsonb goes in as JSON text: pg would turn a JS array into a PostgreSQL array literal.
        old: JSON.stringify(before),
        new: JSON.stringify(after),
        origin: 'admin',
        state: 'applied',
        decided_by: actor.id,
        decided_at: sql<Date>`now()`,
      })
      .execute();
  }
  return { slug: m.slug, name: m.name, changed, pinned: after };
}

export function checkPins(fields: readonly string[]): void {
  if (fields.length === 0) throw new AdminError(EXIT_USAGE, 'usage');
  if (fields.some((f) => !PINNABLE.includes(f))) throw new AdminError(EXIT_DATA, 'not_pinnable');
}

export async function pinFields(
  trx: Trx,
  actor: CurationActor,
  ref: string,
  fields: readonly string[],
  unpin: boolean,
): Promise<PinResult> {
  checkPins(fields);
  const m = await findMuseum(trx, ref);
  const r = await pinCore(trx, actor, m, fields, unpin);
  await auditAs(trx, actor, 'museum.pin', 'museum', m.id, { unpin, changed: r.changed });
  return r;
}

// --- CSV export and import -----------------------------------------------------------------------

// `price_stale` is the owner's January re-check list (A§7.5): `yes` when a price exists that was never verified or
// was verified more than 18 months ago, which € saved then counts as no price. An import ignores it.
export const READ_ONLY_COLUMNS = ['id', 'wikidata_qid', 'slug', 'name', 'place', 'price_stale'] as const;
export const HEADER: readonly string[] = [...READ_ONLY_COLUMNS, ...EDITABLE];

const cellOf = (f: Editable, v: string | number | boolean | null): string => {
  if (v === null) return '';
  if (f === 'mk_last_verified_at' || f === 'price_verified_at') return formatInstant(v as number);
  return String(v);
};

const verifiedOn = (ms: number | null): string | null => (ms === null ? null : formatInstant(ms).slice(0, 10));

export async function exportRows(db: Db): Promise<string[][]> {
  const rows = await db.transaction().execute(async (trx) => {
    const list = await selectMuseums(trx).select('place').orderBy('slug').execute();
    return list.map((r) => ({ ...toRow(r), place: r.place }));
  });
  const today = todayAmsterdam();
  return [
    [...HEADER],
    ...rows.map((m) => [
      escapeCell(m.id),
      escapeCell(m.wikidata_qid ?? ''),
      escapeCell(m.slug),
      escapeCell(m.name),
      escapeCell(m.place ?? ''),
      m.cur.admission_adult_cents !== null && !isPriceFresh(verifiedOn(m.cur.price_verified_at), today) ? 'yes' : '',
      ...EDITABLE.map((f) => cellOf(f, m.cur[f])),
    ]),
  ];
}

export const exportCsv = async (db: Db): Promise<string> => writeCsv(await exportRows(db));

const empty = z.literal('').transform((): null => null);
const opt = <T extends z.ZodType>(s: T) => z.union([empty, s]);
const date = z.string().refine((s) => parseDate(s) !== undefined);
const instant = z
  .string()
  .refine((s) => parseInstantMs(s) !== undefined)
  .transform((s) => parseInstantMs(s) as number);
const cents = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,4})$/)
  .transform(Number)
  .refine((n) => n <= MAX_PRICE_CENTS);
const bool = z.enum(['true', 'false']).transform((s) => s === 'true');

const rowSchema = z.strictObject({
  id: z.string().regex(UUID),
  wikidata_qid: opt(z.string().regex(QID)),
  slug: z.string(),
  name: z.string(),
  place: z.string(),
  price_stale: z.string(),
  museumkaart_status: z.enum(MUSEUMKAART_STATUSES),
  mk_since: opt(date),
  mk_until: opt(date),
  mk_last_verified_at: opt(instant),
  admission_adult_cents: opt(cents),
  price_verified_at: opt(instant),
  photo_policy: z.enum(PHOTO_POLICIES),
  closed_on: opt(date),
  temp_closed: bool,
  temp_closed_until: opt(date),
  hidden: bool,
});

export type ImportIssue = { row: number; column: string; code: string };
export type ImportReport = { rows: number; changedRows: number; counts: Partial<Record<Editable, number>> };

/** Every issue of a refused file, in file order. The cell values are never part of it. */
export class ImportRefused extends AdminError {
  readonly issues: readonly ImportIssue[];
  constructor(issues: readonly ImportIssue[]) {
    super(EXIT_DATA, 'import_refused');
    this.issues = issues;
  }
}

const MAX_ISSUES = 50;

/**
 * Parses and checks the whole file, then writes only the changed cells and one `museum.import` row (counts) on the
 * caller's transaction. Any issue refuses the file and nothing is written. With `dryRun` nothing is written, and
 * the CLI hands it a READ ONLY transaction.
 */
export async function importCsv(trx: Trx, actor: CurationActor, text: string, dryRun: boolean): Promise<ImportReport> {
  const parsed = readCsv(text);
  if (!parsed.ok) throw new ImportRefused([{ row: parsed.line, column: '', code: parsed.code }]);
  const [header, ...body] = parsed.rows;
  if (header === undefined || header.length !== HEADER.length || header.some((h, i) => h !== HEADER[i])) {
    throw new ImportRefused([{ row: 1, column: '', code: 'bad_header' }]);
  }
  const issues: ImportIssue[] = [];
  const parsedRows: { row: number; value: z.output<typeof rowSchema> }[] = [];
  const seen = new Set<string>();
  body.forEach((cells, i) => {
    const row = i + 2;
    if (cells.length !== HEADER.length) {
      issues.push({ row, column: '', code: 'bad_row_length' });
      return;
    }
    const raw: Record<string, string> = {};
    HEADER.forEach((col, j) => {
      const cell = cells[j] as string;
      raw[col] = (READ_ONLY_COLUMNS as readonly string[]).includes(col) ? unescapeCell(cell) : cell;
    });
    const result = rowSchema.safeParse(raw);
    if (!result.success) {
      const cols = new Set(result.error.issues.map((is) => String(is.path[0] ?? '')));
      for (const column of cols) issues.push({ row, column, code: 'invalid' });
      return;
    }
    if (seen.has(result.data.id)) {
      issues.push({ row, column: 'id', code: 'duplicate_id' });
      return;
    }
    seen.add(result.data.id);
    parsedRows.push({ row, value: result.data });
  });
  if (issues.length > 0) throw new ImportRefused(issues.slice(0, MAX_ISSUES));

  const counts: Partial<Record<Editable, number>> = {};
  let changedRows = 0;
  const work = async () => {
    const ids = parsedRows.map((r) => r.value.id);
    const found = new Map<string, MuseumRow>();
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      for (const r of await selectMuseums(trx).where('id', 'in', chunk).execute()) found.set(r.id, toRow(r));
    }
    const plan: { m: MuseumRow; patch: Partial<Curated> }[] = [];
    for (const { row, value } of parsedRows) {
      const m = found.get(value.id);
      if (m === undefined) {
        issues.push({ row, column: 'id', code: 'unknown_id' });
        continue;
      }
      // The id and the QID must belong to the same row: a shifted row fails here.
      if (m.wikidata_qid !== value.wikidata_qid) {
        issues.push({ row, column: 'wikidata_qid', code: 'qid_mismatch' });
        continue;
      }
      const patch: Partial<Curated> = {};
      for (const f of EDITABLE) (patch as Record<string, unknown>)[f] = value[f];
      if (checkFailed({ ...m.cur, ...patch })) {
        issues.push({ row, column: '', code: 'check_failed' });
        continue;
      }
      plan.push({ m, patch });
    }
    if (issues.length > 0) throw new ImportRefused(issues.slice(0, MAX_ISSUES));
    for (const { m, patch } of plan) {
      const changed = dryRun ? diffPatch(m.cur, patch) : await applyPatch(trx, actor, m.id, m.cur, patch);
      if (changed.length > 0) changedRows++;
      for (const f of changed) counts[f] = (counts[f] ?? 0) + 1;
    }
  };
  await work();
  if (!dryRun)
    await auditAs(trx, actor, 'museum.import', null, null, { rows: parsedRows.length, changed_rows: changedRows });
  return { rows: parsedRows.length, changedRows, counts };
}

// --- the frozen Museumkaart list -----------------------------------------------------------------

export type PublishResult = { n: number; publishedOn: string };

/** The list date's checks, before any query: a valid date, not in the future (the CLI runs it first). */
export function checkPublishDate(date?: string): string {
  if (date !== undefined && parseDate(date) === undefined) throw new AdminError(EXIT_USAGE, 'bad_date');
  // A version is never removed, so a wrong date would stand for good: no future date, and only a newer one
  // (the view shows the newest version, so an older date would be published but never shown).
  const today = todayAmsterdam();
  const publishedOn = date ?? today;
  if (publishedOn > today) throw new AdminError(EXIT_DATA, 'list_in_future');
  return publishedOn;
}

/** Copies the participating, visible museums into a new version. N is later the count of its members. */
export async function publishList(trx: Trx, actor: CurationActor, date?: string): Promise<PublishResult> {
  const publishedOn = checkPublishDate(date);
  const existing = await trx
    .selectFrom('mk_list_version')
    .select('id')
    .where('published_on', '=', publishedOn)
    .executeTakeFirst();
  if (existing !== undefined) throw new AdminError(EXIT_DATA, 'list_exists');
  const newest = await trx
    .selectFrom('mk_list_version')
    .select(sql<string | null>`max(published_on)::text`.as('d'))
    .executeTakeFirst();
  if (newest !== undefined && newest.d !== null && publishedOn <= newest.d)
    throw new AdminError(EXIT_DATA, 'list_not_newest');
  let versionId: string;
  try {
    const v = await trx
      .insertInto('mk_list_version')
      .values({ published_on: publishedOn, published_by: actor.id })
      .returning('id')
      .executeTakeFirstOrThrow();
    versionId = v.id;
  } catch (err) {
    if ((err as { code?: unknown }).code === '23505') throw new AdminError(EXIT_DATA, 'list_exists');
    throw err;
  }
  // N is the number of members this statement copies; an empty list rolls the version back.
  const copied = await sql`insert into mk_list_member (list_version_id, museum_id)
    select ${versionId}::uuid, id from museum where museumkaart_status = 'participating' and not hidden`.execute(trx);
  const n = Number(copied.numAffectedRows ?? 0n);
  if (n === 0) throw new AdminError(EXIT_DATA, 'list_empty');
  await auditAs(trx, actor, 'list.publish', 'mk_list_version', versionId, { n });
  return { n, publishedOn };
}

/** N and its date from the view, or undefined when nothing has been published. */
export async function showList(db: Db): Promise<PublishResult | undefined> {
  const row = await db.selectFrom('mk_list').select(['n', 'published_on']).executeTakeFirst();
  if (row === undefined || row.n === null || row.published_on === null) return undefined;
  return { n: Number(row.n), publishedOn: row.published_on };
}
