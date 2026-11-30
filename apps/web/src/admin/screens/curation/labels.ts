import type { ChangeValue } from '@mjk/contracts';
import { m } from '../../../paraglide/messages.js';

// Names by name maps (never `m[key]`): the fields, statuses, origins and outcomes the curation screens show.

const FIELD = {
  museumkaart_status: m.admin_cur_f_museumkaart_status,
  admission_adult_cents: m.admin_cur_f_admission_adult_cents,
  photo_policy: m.admin_cur_f_photo_policy,
  website: m.admin_cur_f_website,
  closed_on: m.admin_cur_f_closed_on,
  temp_closed: m.admin_cur_f_temp_closed,
  temp_closed_until: m.admin_cur_f_temp_closed_until,
  mk_since: m.admin_cur_f_mk_since,
  mk_until: m.admin_cur_f_mk_until,
  hidden: m.admin_cur_f_hidden,
  presence: m.admin_cur_f_presence,
  name: m.admin_cur_f_name,
  name_en: m.admin_cur_f_name_en,
  description_nl: m.admin_cur_f_description_nl,
  description_en: m.admin_cur_f_description_en,
  lat: m.admin_cur_f_lat,
  lon: m.admin_cur_f_lon,
  street: m.admin_cur_f_street,
  house_number: m.admin_cur_f_house_number,
  postcode: m.admin_cur_f_postcode,
  place: m.admin_cur_f_place,
  municipality_code: m.admin_cur_f_municipality_code,
  registered: m.admin_cur_f_registered,
  museumnl_url: m.admin_cur_f_museumnl_url,
  categories: m.admin_cur_f_categories,
  commons_file: m.admin_cur_f_commons_file,
  rce_id: m.admin_cur_f_rce_id,
  wikidata_qid: m.admin_cur_f_wikidata_qid,
} as const;

/** A field's name; a code this build does not know is shown as it came (a fixed code, never user text). */
export const fieldLabel = (field: string): string =>
  Object.hasOwn(FIELD, field) ? FIELD[field as keyof typeof FIELD]() : field;

export const STATUS = {
  participating: m.admin_cur_status_participating,
  left: m.admin_cur_status_left,
  unknown: m.admin_cur_status_unknown,
} as const;

export const POLICY = {
  allowed: m.admin_cur_policy_allowed,
  no_flash: m.admin_cur_policy_no_flash,
  forbidden: m.admin_cur_policy_forbidden,
  unknown: m.admin_cur_policy_unknown,
} as const;

export const ORIGIN = {
  sync: m.admin_cur_origin_sync,
  admin: m.admin_cur_origin_admin,
  report: m.admin_cur_origin_report,
} as const;
export const SOURCE = { wikidata: m.admin_cur_source_wikidata, rce: m.admin_cur_source_rce } as const;

export const REASON = {
  no_candidate: m.admin_cur_reason_no_candidate,
  ambiguous: m.admin_cur_reason_ambiguous,
  qid_conflict: m.admin_cur_reason_qid_conflict,
  qid_link: m.admin_cur_reason_qid_link,
  duplicate: m.admin_cur_reason_duplicate,
} as const;

export const OUTCOME = {
  applied: m.admin_cur_outcome_applied,
  refused: m.admin_cur_outcome_refused,
  failed: m.admin_cur_outcome_failed,
} as const;

const euros = (cents: number) => `€ ${(cents / 100).toFixed(2).replace('.', ',')}`;

/** A change's old or new value as one text (the caller renders it as a text node). */
export function valueText(field: string, v: ChangeValue): string {
  if (v === null) return m.admin_cur_none();
  if (typeof v === 'boolean') return v ? m.admin_cur_yes() : m.admin_cur_no();
  if (typeof v === 'number') return field === 'admission_adult_cents' ? euros(v) : String(v);
  if (Array.isArray(v)) return v.join(', ');
  if (field === 'museumkaart_status' && Object.hasOwn(STATUS, v)) return STATUS[v as keyof typeof STATUS]();
  if (field === 'photo_policy' && Object.hasOwn(POLICY, v)) return POLICY[v as keyof typeof POLICY]();
  return v;
}
