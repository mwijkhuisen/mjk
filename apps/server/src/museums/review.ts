import { MuseumReport } from '@mjk/contracts';
import { sql } from 'kysely';
import { z } from 'zod';
import { parseDate, todayAmsterdam } from '../admin/dates.ts';
import type { Db } from '../db/kysely.ts';
import { enqueueStats } from '../reviews/stats-queue.ts';
import {
  AdminError,
  applyPatch,
  auditAs,
  type CurationActor,
  EXIT_DATA,
  EXIT_NOT_FOUND,
  EXIT_USAGE,
  findMuseum,
  flagCore,
  pinCore,
  priceCore,
  type Trx,
} from './curation.ts';
import { fieldsFromSources } from './diff.ts';
import { CATEGORIES, CBS_CODE, CHANGE_FIELDS, LIMITS, POSTCODE, QID, SOURCES, type Source } from './fields.ts';
import { uniqueSlug } from './slug.ts';
import {
  commonsFile,
  date,
  lat,
  lon,
  museumnl,
  opt,
  RCE_ID,
  rcePayload,
  text,
  website,
  wikidataPayload,
} from './sources/payload.ts';
import type { RceRow, WikidataRow } from './sources/types.ts';

// The owner's two queues (plan §2.4, §2.6): which museum a source row is (`match …`), and field news
// about a museum we hold (`change …`). Each call runs on the caller's transaction as `mjk_api` (the CLI and the
// admin routes share it) and writes one `audit_log` row; every museum write leaves a `museum_change` (origin
// 'admin', state 'applied', `decided_by` the actor). Results are data; cli.ts prints them.

export const MATCH_REASONS = ['no_candidate', 'ambiguous', 'qid_conflict', 'qid_link', 'duplicate'] as const;
export type QueueReason = (typeof MATCH_REASONS)[number];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const fail = (exit: number, code: string): never => {
  throw new AdminError(exit, code);
};

/** The database's integrity errors, mapped to fixed codes. Anything else is rethrown. */
function mapDbError(err: unknown): never {
  const code = (err as { code?: unknown }).code;
  if (code === '23514' || code === '23503') throw new AdminError(EXIT_DATA, 'check_failed');
  if (code === '23505') throw new AdminError(EXIT_DATA, 'already_taken');
  throw err;
}

async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    return mapDbError(err);
  }
}

// jsonb values go in as JSON text (as apply.ts does): pg would turn a JS array into an array literal.
const json = (v: unknown): string | null => (v === undefined || v === null ? null : JSON.stringify(v));

async function record(
  trx: Trx,
  actor: CurationActor,
  c: { museumId: string; field: string; old: unknown; new: unknown; source?: Source; externalId?: string },
): Promise<void> {
  await trx
    .insertInto('museum_change')
    .values({
      museum_id: c.museumId,
      field: c.field,
      old: json(c.old),
      new: json(c.new),
      origin: 'admin',
      state: 'applied',
      source: c.source ?? null,
      external_id: c.externalId ?? null,
      decided_by: actor.id,
      decided_at: sql<Date>`now()`,
    })
    .execute();
}

// --- the match queue -----------------------------------------------------------------------------

export type SourceRef = { source: Source; externalId: string };

/** `wikidata:Q123` or `rce:<id>`, or undefined. */
export function parseSourceRef(text: string): SourceRef | undefined {
  const i = text.indexOf(':');
  const source = text.slice(0, i);
  const externalId = text.slice(i + 1);
  if (source === 'wikidata' && QID.test(externalId)) return { source, externalId };
  if (source === 'rce' && RCE_ID.test(externalId)) return { source, externalId };
  return undefined;
}

export type QueuedRow = {
  source: string;
  externalId: string;
  reason: string | null;
  name: string;
  postcode: string;
  place: string;
  candidates: string[];
};

export async function listMatchQueue(db: Db, filter: { source?: string; reason?: string }): Promise<QueuedRow[]> {
  if (filter.source !== undefined && !(SOURCES as readonly string[]).includes(filter.source))
    fail(EXIT_USAGE, 'bad_source');
  if (filter.reason !== undefined && !(MATCH_REASONS as readonly string[]).includes(filter.reason)) {
    fail(EXIT_USAGE, 'bad_reason');
  }
  return db.transaction().execute(async (trx) => {
    let q = trx
      .selectFrom('museum_source_row')
      .select([
        'source',
        'external_id',
        'match_reason',
        'candidate_ids',
        sql<string>`coalesce(payload->>'name', '')`.as('name'),
        sql<string>`coalesce(payload->>'postcode', '')`.as('postcode'),
        sql<string>`coalesce(payload->>'place', '')`.as('place'),
      ])
      .where('match_state', 'in', ['new', 'ambiguous'])
      .where('gone_since_run_id', 'is', null);
    if (filter.source !== undefined) q = q.where('source', '=', filter.source);
    if (filter.reason !== undefined) q = q.where('match_reason', '=', filter.reason);
    const rows = await q.orderBy('source').orderBy('external_id').execute();
    const ids = [...new Set(rows.flatMap((r) => r.candidate_ids))];
    const slugs = new Map<string, string>();
    if (ids.length > 0) {
      for (const m of await trx.selectFrom('museum').select(['id', 'slug']).where('id', 'in', ids).execute()) {
        slugs.set(m.id, m.slug);
      }
    }
    return rows.map((r) => ({
      source: r.source,
      externalId: r.external_id,
      reason: r.match_reason,
      name: r.name,
      postcode: r.postcode,
      place: r.place,
      candidates: r.candidate_ids.map((id) => slugs.get(id) ?? '?'),
    }));
  });
}

export type ResolveAction =
  | { kind: 'museum'; museum: string; replaceQid: boolean }
  | { kind: 'new' }
  | { kind: 'ignore' };

export type ResolveResult = { slug: string | null; outcome: 'linked' | 'created' | 'ignored' };

export function resolveMatch(
  trx: Trx,
  actor: CurationActor,
  ref: SourceRef,
  action: ResolveAction,
): Promise<ResolveResult> {
  return guarded(async () => {
    const r = await resolveIn(trx, actor, ref, action);
    await auditAs(trx, actor, 'source_row.match', 'museum_source_row', null, {
      source: ref.source,
      external_id: ref.externalId,
      action: action.kind,
    });
    return r;
  });
}

async function resolveIn(
  trx: Trx,
  actor: CurationActor,
  ref: SourceRef,
  action: ResolveAction,
): Promise<ResolveResult> {
  const row = await trx
    .selectFrom('museum_source_row')
    .select(['payload', 'match_state', 'gone_since_run_id'])
    .where('source', '=', ref.source)
    .where('external_id', '=', ref.externalId)
    .forUpdate()
    .executeTakeFirst();
  if (row === undefined) return fail(EXIT_NOT_FOUND, 'row_not_found');
  if ((row.match_state !== 'new' && row.match_state !== 'ambiguous') || row.gone_since_run_id !== null) {
    return fail(EXIT_DATA, 'not_queued');
  }
  const link = (museumId: string) =>
    trx
      .updateTable('museum_source_row')
      .set({
        match_state: 'matched',
        match_rule: 'admin',
        matched_museum_id: museumId,
        candidate_ids: [],
        match_reason: null,
      })
      .where('source', '=', ref.source)
      .where('external_id', '=', ref.externalId)
      .execute();

  if (action.kind === 'ignore') {
    // The reason stays: the sync keeps an ignored row as it is, and the owner can still see why.
    await trx
      .updateTable('museum_source_row')
      .set({ match_state: 'ignored' })
      .where('source', '=', ref.source)
      .where('external_id', '=', ref.externalId)
      .execute();
    return { slug: null, outcome: 'ignored' };
  }

  if (action.kind === 'museum') {
    const m = await findMuseum(trx, action.museum);
    const keys = await trx.selectFrom('museum').select('rce_id').where('id', '=', m.id).executeTakeFirstOrThrow();
    if (ref.source === 'wikidata') {
      if (m.wikidata_qid !== ref.externalId) {
        if (m.wikidata_qid !== null && !action.replaceQid) return fail(EXIT_DATA, 'qid_conflict');
        await trx.updateTable('museum').set({ wikidata_qid: ref.externalId }).where('id', '=', m.id).execute();
        await record(trx, actor, {
          museumId: m.id,
          field: 'qid_link',
          old: m.wikidata_qid,
          new: ref.externalId,
          source: 'wikidata',
          externalId: ref.externalId,
        });
      }
    } else if (keys.rce_id !== ref.externalId) {
      if (keys.rce_id !== null) return fail(EXIT_DATA, 'rce_conflict');
      await trx.updateTable('museum').set({ rce_id: ref.externalId }).where('id', '=', m.id).execute();
      await record(trx, actor, {
        museumId: m.id,
        field: 'rce_id',
        old: null,
        new: ref.externalId,
        source: 'rce',
        externalId: ref.externalId,
      });
    }
    await link(m.id);
    return { slug: m.slug, outcome: 'linked' };
  }

  // --new
  const known = new Set((await trx.selectFrom('municipality').select('cbs_code').execute()).map((r) => r.cbs_code));
  const knownMunicipality = (code: string | null) => (code !== null && known.has(code) ? code : null);
  let fields: ReturnType<typeof fieldsFromSources>;
  let aliases: string[] = [];
  // The payload came from our own parser but is stored data: it is checked again (sources/payload.ts).
  if (ref.source === 'wikidata') {
    const parsed = wikidataPayload.safeParse(row.payload);
    if (!parsed.success || parsed.data.qid !== ref.externalId) return fail(EXIT_DATA, 'bad_payload');
    const w = parsed.data as WikidataRow;
    fields = fieldsFromSources(w, undefined, knownMunicipality);
    aliases = [...new Set(w.aliases)].filter((a) => a !== w.name);
  } else {
    const parsed = rcePayload.safeParse(row.payload);
    if (!parsed.success || parsed.data.rceId !== ref.externalId) return fail(EXIT_DATA, 'bad_payload');
    fields = fieldsFromSources(undefined, parsed.data as RceRow, knownMunicipality);
  }
  // A new museum never takes a current slug or an old one (an old slug answers 301 for good).
  const taken = new Set([
    ...(await trx.selectFrom('museum').select('slug').execute()).map((r) => r.slug),
    ...(await trx.selectFrom('museum_slug_redirect').select('old_slug').execute()).map((r) => r.old_slug),
  ]);
  const slug = uniqueSlug(fields.name, fields.place, taken);
  const created = await trx
    .insertInto('museum')
    .values({ slug, ...fields })
    .returning('id')
    .executeTakeFirstOrThrow();
  if (aliases.length > 0) {
    await trx
      .insertInto('museum_alias')
      .values(aliases.map((alias) => ({ museum_id: created.id, alias, source: 'wikidata' })))
      .execute();
  }
  await link(created.id);
  await enqueueStats(trx);
  await record(trx, actor, {
    museumId: created.id,
    field: 'new_museum',
    old: null,
    new: { source: ref.source, external_id: ref.externalId },
    source: ref.source,
    externalId: ref.externalId,
  });
  return { slug, outcome: 'created' };
}

// --- the change queue ----------------------------------------------------------------------------

export type PendingRow = { id: string; slug: string; field: string; old: unknown; new: unknown };

export async function listChanges(db: Db, filter: { field?: string; museum?: string }): Promise<PendingRow[]> {
  if (filter.field !== undefined && !(CHANGE_FIELDS as readonly string[]).includes(filter.field)) {
    fail(EXIT_USAGE, 'bad_field');
  }
  return db.transaction().execute(async (trx) => {
    let q = trx
      .selectFrom('museum_change as c')
      .innerJoin('museum as m', 'm.id', 'c.museum_id')
      .select(['c.id', 'm.slug', 'c.field', 'c.old', 'c.new'])
      .where('c.state', '=', 'pending');
    if (filter.field !== undefined) q = q.where('c.field', '=', filter.field);
    if (filter.museum !== undefined) q = q.where('c.museum_id', '=', (await findMuseum(trx, filter.museum)).id);
    return (await q.orderBy('c.id').execute()).map((r) => ({ ...r, old: r.old, new: r.new }));
  });
}

/** The value a column accepts, per field. `coordinates` and `presence` are handled apart. */
const COLUMN_VALUE: Record<string, z.ZodType> = {
  rce_id: opt(z.string().regex(RCE_ID)),
  name: text(LIMITS.label),
  name_en: opt(text(LIMITS.label)),
  description_nl: opt(text(LIMITS.description)),
  description_en: opt(text(LIMITS.description)),
  website: opt(website),
  street: opt(text(LIMITS.street)),
  house_number: opt(text(LIMITS.houseNumber)),
  postcode: opt(z.string().regex(POSTCODE)),
  place: opt(text(LIMITS.place)),
  municipality_code: opt(z.string().regex(CBS_CODE)),
  registered: z.boolean(),
  museumnl_url: opt(museumnl),
  categories: z.array(z.enum(CATEGORIES)).max(CATEGORIES.length),
  closed_on: opt(date),
  commons_file: opt(commonsFile),
};
const coordinates = opt(z.strictObject({ lat, lon }));

export type PresenceChoice = { keep?: boolean; hide?: boolean; close?: string };
export type ApplyResult = { id: string; slug: string; field: string; origin: string; outcome: 'applied' | 'rejected' };

/** A pending change and its locked museum. A member's report is never decided by its own reporter (a moderator who
 * files one would otherwise curate the field alone); the CLI's actor has no id, so it is never the reporter. */
async function pendingChange(trx: Trx, actor: CurationActor, id: string) {
  if (!UUID.test(id)) return fail(EXIT_NOT_FOUND, 'change_not_found');
  const c = await trx
    .selectFrom('museum_change')
    .select(['id', 'museum_id', 'field', 'old', 'new', 'state', 'origin', 'reporter_id'])
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst();
  if (c === undefined || c.museum_id === null) return fail(EXIT_NOT_FOUND, 'change_not_found');
  if (c.state !== 'pending') return fail(EXIT_DATA, 'not_pending');
  if (c.origin === 'report' && actor.id !== null && c.reporter_id === actor.id) return fail(EXIT_DATA, 'self');
  const m = await trx
    .selectFrom('museum')
    .selectAll()
    .where('id', '=', c.museum_id)
    .forUpdate()
    .executeTakeFirstOrThrow();
  return { id: c.id, field: c.field, old: c.old, value: c.new, origin: c.origin, museum: m };
}

const decide = (trx: Trx, actor: CurationActor, id: string, state: 'applied' | 'rejected') =>
  trx
    .updateTable('museum_change')
    .set({ state, decided_by: actor.id, decided_at: sql<Date>`now()` })
    .where('id', '=', id)
    .execute();

/**
 * A member's report (origin `report`, K2): the field and value are checked again against the contract the report
 * came in under, then applied through the same code as the CLI command for that field. A source-fed field
 * (`website`, `closed_on`) is also pinned, so the next sync does not revert a decision of ours.
 */
async function applyReport(
  trx: Trx,
  actor: CurationActor,
  c: { id: string; field: string; old: unknown; value: unknown; museum: Record<string, unknown> & { id: string } },
) {
  const parsed = MuseumReport.safeParse({ field: c.field, value: c.value });
  if (!parsed.success) return fail(EXIT_DATA, 'bad_value');
  const report = parsed.data;
  // The value the report saw (its `old`, the route's JSON of the column) must still be the museum's: a later
  // curation of the field is never overwritten by an older claim. Each report field is the column of that name.
  if (JSON.stringify(c.museum[report.field] ?? null) !== JSON.stringify(c.old ?? null)) return fail(EXIT_DATA, 'stale');
  const m = await findMuseum(trx, c.museum.id); // the museum row is already locked by pendingChange
  // The field is decided now: any other news for it that waits (a sync proposal) would undo this decision later.
  await trx
    .updateTable('museum_change')
    .set({ state: 'superseded', decided_at: sql<Date>`now()` })
    .where('museum_id', '=', m.id)
    .where('field', '=', report.field)
    .where('state', '=', 'pending')
    .where('id', '<>', c.id)
    .execute();
  switch (report.field) {
    case 'museumkaart_status':
      // `left` needs the end date the CHECKs ask for: the museum's own, else the day a moderator applies it.
      await flagCore(
        trx,
        actor,
        m,
        report.value,
        report.value === 'left' ? { until: m.cur.mk_until ?? todayAmsterdam() } : {},
      );
      return;
    case 'admission_adult_cents':
      await priceCore(trx, actor, m, report.value);
      return;
    case 'photo_policy':
      await applyPatch(trx, actor, m.id, m.cur, { photo_policy: report.value });
      return;
    case 'temp_closed':
      await applyPatch(trx, actor, m.id, m.cur, {
        temp_closed: report.value,
        ...(report.value ? {} : { temp_closed_until: null }),
      });
      return;
    case 'website':
    case 'closed_on':
      await trx
        .updateTable('museum')
        .set({ [report.field]: report.value })
        .where('id', '=', m.id)
        .execute();
      await pinCore(trx, actor, m, [report.field], false);
      return;
  }
}

/** The check that needs no database (the CLI runs it before it opens a connection). */
export function checkChoice(choice: PresenceChoice): void {
  if (choice.close !== undefined && parseDate(choice.close) === undefined) fail(EXIT_USAGE, 'bad_date');
}

export function applyChange(trx: Trx, actor: CurationActor, id: string, choice: PresenceChoice): Promise<ApplyResult> {
  checkChoice(choice);
  return guarded(async () => {
    const r = await applyIn(trx, actor, id, choice);
    await auditAs(
      trx,
      actor,
      r.outcome === 'rejected' ? 'museum_change.reject' : 'museum_change.apply',
      'museum_change',
      r.id,
      { field: r.field, origin: r.origin },
    );
    return r;
  });
}

async function applyIn(trx: Trx, actor: CurationActor, id: string, choice: PresenceChoice): Promise<ApplyResult> {
  const c = await pendingChange(trx, actor, id);
  const m = c.museum;
  const chosen = [choice.keep, choice.hide, choice.close].filter((x) => x !== undefined).length;
  if (c.field === 'presence') {
    if (chosen !== 1) return fail(EXIT_USAGE, 'presence_needs_choice');
    if (choice.keep === true) {
      await decide(trx, actor, c.id, 'rejected');
      return { id: c.id, slug: m.slug, field: c.field, origin: c.origin, outcome: 'rejected' };
    }
    if (choice.hide === true) {
      await trx.updateTable('museum').set({ hidden: true }).where('id', '=', m.id).execute();
      if (!m.hidden) {
        await record(trx, actor, { museumId: m.id, field: 'hidden', old: m.hidden, new: true });
        await enqueueStats(trx);
      }
    } else {
      const closedOn = choice.close as string;
      await trx.updateTable('museum').set({ closed_on: closedOn }).where('id', '=', m.id).execute();
      await record(trx, actor, { museumId: m.id, field: 'closed_on', old: m.closed_on, new: closedOn });
    }
    await decide(trx, actor, c.id, 'applied');
    return { id: c.id, slug: m.slug, field: c.field, origin: c.origin, outcome: 'applied' };
  }
  if (chosen > 0) return fail(EXIT_USAGE, 'choice_only_for_presence');

  if (c.origin === 'report') {
    await applyReport(trx, actor, c);
  } else if (c.field === 'coordinates') {
    const parsed = coordinates.safeParse(c.value);
    if (!parsed.success) return fail(EXIT_DATA, 'bad_value');
    const next = parsed.data;
    await trx
      .updateTable('museum')
      .set({ lat: next?.lat ?? null, lon: next?.lon ?? null })
      .where('id', '=', m.id)
      .execute();
  } else {
    const schema = Object.hasOwn(COLUMN_VALUE, c.field) ? COLUMN_VALUE[c.field] : undefined;
    if (schema === undefined) return fail(EXIT_DATA, 'unsupported_field');
    const parsed = schema.safeParse(c.value);
    if (!parsed.success) return fail(EXIT_DATA, 'bad_value');
    await trx
      .updateTable('museum')
      .set({ [c.field]: parsed.data } as never)
      .where('id', '=', m.id)
      .execute();
  }
  await decide(trx, actor, c.id, 'applied');
  return { id: c.id, slug: m.slug, field: c.field, origin: c.origin, outcome: 'applied' };
}

export function rejectChange(trx: Trx, actor: CurationActor, id: string): Promise<ApplyResult> {
  return guarded(async () => {
    const c = await pendingChange(trx, actor, id);
    await decide(trx, actor, c.id, 'rejected');
    await auditAs(trx, actor, 'museum_change.reject', 'museum_change', c.id, { field: c.field, origin: c.origin });
    return { id: c.id, slug: c.museum.slug, field: c.field, origin: c.origin, outcome: 'rejected' };
  });
}
