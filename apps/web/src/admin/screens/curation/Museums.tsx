import {
  type AdminMuseumDetail,
  AdminMuseumDetail as AdminMuseumDetailSchema,
  type AdminMuseumItem,
  AdminMuseumList,
  type AdminMuseumPatch,
  CATEGORIES,
  MUSEUMKAART_STATUSES,
  PHOTO_POLICIES,
  PINNABLE,
  type Pinnable,
} from '@mjk/contracts';
import { type FormEvent, useState } from 'react';
import { Field } from '../../../components/auth/fields.tsx';
import { sendJson } from '../../../lib/api.ts';
import { m } from '../../../paraglide/messages.js';
import { AdminLink } from '../../Layout.tsx';
import { adminNavigate } from '../../router.ts';
import type { ScreenProps } from '../index.ts';
import { ErrorLine, Loaded, Paged, Select, useDo, useLoad, usePaged, when } from '../lib.tsx';
import { fieldLabel, POLICY, STATUS } from './labels.ts';

// Museums (K6; admins): search, the curation form, the pins and a museum by hand. Names and places are text nodes.

const CATEGORY = {
  art: m.category_art,
  history: m.category_history,
  natural_history: m.category_natural_history,
  science_technology: m.category_science_technology,
  ethnology: m.category_ethnology,
  other: m.category_other,
} as const;

export function MuseumRow({ item }: { item: AdminMuseumItem }) {
  return (
    <li>
      <AdminLink to={{ page: 'museum', id: item.id }}>{item.name}</AdminLink>
      {item.place === null ? null : <> · {item.place}</>} · {STATUS[item.museumkaart_status]()}
      {item.hidden ? ` · ${m.admin_cur_hidden()}` : null}
    </li>
  );
}

const orNull = (s: string): string | null => (s.trim() === '' ? null : s.trim());

type Draft = {
  status: string;
  since: string;
  until: string;
  cents: string;
  policy: string;
  closedOn: string;
  tempClosed: boolean;
  tempUntil: string;
  hidden: boolean;
};

const draftOf = (d: AdminMuseumDetail): Draft => ({
  status: d.museumkaart_status,
  since: d.mk_since ?? '',
  until: d.mk_until ?? '',
  cents: d.admission_adult_cents === null ? '' : String(d.admission_adult_cents),
  policy: d.photo_policy,
  closedOn: d.closed_on ?? '',
  tempClosed: d.temp_closed,
  tempUntil: d.temp_closed_until ?? '',
  hidden: d.hidden,
});

/** Only the fields the admin changed (the patch's keys are the CHECK-checked ones). */
export function patchOf(d: AdminMuseumDetail, x: Draft): AdminMuseumPatch {
  const was = draftOf(d);
  const p: Record<string, unknown> = {};
  if (x.status !== was.status) p.museumkaart_status = x.status;
  if (x.since !== was.since) p.mk_since = orNull(x.since);
  if (x.until !== was.until) p.mk_until = orNull(x.until);
  if (x.cents !== was.cents) p.admission_adult_cents = orNull(x.cents) === null ? null : Number(x.cents);
  if (x.policy !== was.policy) p.photo_policy = x.policy;
  if (x.closedOn !== was.closedOn) p.closed_on = orNull(x.closedOn);
  if (x.tempClosed !== was.tempClosed) p.temp_closed = x.tempClosed;
  if (x.tempUntil !== was.tempUntil) p.temp_closed_until = orNull(x.tempUntil);
  if (x.hidden !== was.hidden) p.hidden = x.hidden;
  return p as AdminMuseumPatch;
}

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="cluster">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /> {label}
    </label>
  );
}

function PinSection({ detail, onChanged }: { detail: AdminMuseumDetail; onChanged: () => void }) {
  const free = PINNABLE.filter((f) => !detail.pinned_fields.includes(f));
  const [add, setAdd] = useState<Pinnable | ''>('');
  const { busy, fail, run } = useDo();
  const send = (pinned_fields: NonNullable<AdminMuseumPatch['pinned_fields']>) =>
    void run(() => sendJson('PATCH', `/api/admin/museums/${detail.id}`, { pinned_fields })).then(
      (ok) => ok && onChanged(),
    );
  return (
    <section className="stack">
      <h2>{m.admin_cur_pins()}</h2>
      {detail.pinned_fields.length === 0 ? (
        <p>{m.admin_cur_pins_none()}</p>
      ) : (
        <ul>
          {detail.pinned_fields.map((f) => (
            <li key={f} className="cluster">
              {fieldLabel(f)}
              <button type="button" className="button" disabled={busy} onClick={() => send({ remove: [f] })}>
                {m.admin_cur_unpin()}
              </button>
            </li>
          ))}
        </ul>
      )}
      <ErrorLine fail={fail} />
      {free.length === 0 ? null : (
        <div className="cluster">
          <Select
            label={m.admin_cur_pin_field()}
            value={add}
            onChange={(e) => setAdd(free.find((f) => f === e.target.value) ?? '')}
          >
            <option value="">{m.admin_cur_choose()}</option>
            {free.map((f) => (
              <option key={f} value={f}>
                {fieldLabel(f)}
              </option>
            ))}
          </Select>
          <button
            type="button"
            className="button"
            disabled={busy || add === ''}
            onClick={() => add !== '' && send({ add: [add] })}
          >
            {m.admin_cur_pin()}
          </button>
        </div>
      )}
    </section>
  );
}

export function MuseumView({ detail, onChanged }: { detail: AdminMuseumDetail; onChanged: () => void }) {
  const [x, setX] = useState<Draft>(draftOf(detail));
  const [saved, setSaved] = useState(false);
  const { busy, fail, run } = useDo();
  const set = (patch: Partial<Draft>) => {
    setSaved(false);
    setX({ ...x, ...patch });
  };
  const body = patchOf(detail, x);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() => sendJson('PATCH', `/api/admin/museums/${detail.id}`, body)).then((ok) => {
      if (ok) {
        setSaved(true);
        onChanged();
      }
    });
  };
  const f = fail?.fields ?? {};
  return (
    <div className="stack">
      <p>
        {detail.place === null ? null : <>{detail.place} · </>}
        {detail.wikidata_qid ?? m.admin_cur_no_qid()} ·{' '}
        {m.admin_cur_counts({ reviews: String(detail.review_count), changes: String(detail.pending_changes) })}
      </p>
      {detail.pending_changes > 0 ? (
        <p>
          <AdminLink to={{ page: 'changes' }}>{m.admin_cur_nav_changes()}</AdminLink>
        </p>
      ) : null}
      {detail.mk_last_verified_at === null ? null : (
        <p className="muted">{m.admin_cur_verified({ date: when(detail.mk_last_verified_at) })}</p>
      )}
      <form method="post" className="stack" onSubmit={submit}>
        <Select
          label={fieldLabel('museumkaart_status')}
          value={x.status}
          error={f.museumkaart_status}
          onChange={(e) => set({ status: e.target.value })}
        >
          {MUSEUMKAART_STATUSES.map((s) => (
            <option key={s} value={s}>
              {STATUS[s]()}
            </option>
          ))}
        </Select>
        <Field
          type="date"
          label={fieldLabel('mk_since')}
          value={x.since}
          error={f.mk_since}
          onChange={(e) => set({ since: e.target.value })}
        />
        <Field
          type="date"
          label={fieldLabel('mk_until')}
          value={x.until}
          error={f.mk_until}
          onChange={(e) => set({ until: e.target.value })}
        />
        <Field
          type="number"
          label={m.admin_cur_price_label()}
          min={0}
          max={20000}
          step={1}
          value={x.cents}
          error={f.admission_adult_cents}
          onChange={(e) => set({ cents: e.target.value })}
        />
        <Select
          label={fieldLabel('photo_policy')}
          value={x.policy}
          error={f.photo_policy}
          onChange={(e) => set({ policy: e.target.value })}
        >
          {PHOTO_POLICIES.map((p) => (
            <option key={p} value={p}>
              {POLICY[p]()}
            </option>
          ))}
        </Select>
        <Field
          type="date"
          label={fieldLabel('closed_on')}
          value={x.closedOn}
          error={f.closed_on}
          onChange={(e) => set({ closedOn: e.target.value })}
        />
        <Check label={fieldLabel('temp_closed')} checked={x.tempClosed} onChange={(v) => set({ tempClosed: v })} />
        <Field
          type="date"
          label={fieldLabel('temp_closed_until')}
          value={x.tempUntil}
          error={f.temp_closed_until}
          onChange={(e) => set({ tempUntil: e.target.value })}
        />
        <Check label={fieldLabel('hidden')} checked={x.hidden} onChange={(v) => set({ hidden: v })} />
        <ErrorLine fail={fail} />
        {saved ? <p role="status">{m.admin_cur_saved()}</p> : null}
        <p>
          <button type="submit" className="button" disabled={busy || Object.keys(body).length === 0}>
            {m.admin_cur_save()}
          </button>
        </p>
      </form>
      <PinSection detail={detail} onChanged={onChanged} />
    </div>
  );
}

export function MuseumScreen({ route }: ScreenProps) {
  const id = route.page === 'museum' ? route.id : '';
  const load = useLoad(`/api/admin/museums/${id}`, AdminMuseumDetailSchema);
  return (
    <>
      <h1>{m.admin_cur_h_museum()}</h1>
      <Loaded load={load}>
        {(d, reload) => (
          <>
            <h2>{d.name}</h2>
            <MuseumView key={d.id} detail={d} onChanged={reload} />
          </>
        )}
      </Loaded>
    </>
  );
}

/** A museum by hand: no QID, no RCE id. */
export function CreateForm({ onCreated }: { onCreated: (id: string) => void }) {
  const [name, setName] = useState('');
  const [place, setPlace] = useState('');
  const [code, setCode] = useState('');
  const [lat, setLat] = useState('');
  const [lon, setLon] = useState('');
  const [website, setWebsite] = useState('');
  const [cats, setCats] = useState<string[]>([]);
  const { busy, fail, run } = useDo();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const body = {
        name: name.trim(),
        place: place.trim(),
        municipality_code: code.trim(),
        lat: Number(lat),
        lon: Number(lon),
        ...(website.trim() === '' ? {} : { website: website.trim() }),
        ...(cats.length === 0 ? {} : { categories: cats }),
      };
      onCreated((await sendJson('POST', '/api/admin/museums', body, AdminMuseumDetailSchema)).id);
    });
  };
  const f = fail?.fields ?? {};
  return (
    <form method="post" className="stack" onSubmit={submit}>
      <Field
        label={m.admin_cur_f_name()}
        required
        maxLength={200}
        value={name}
        error={f.name}
        onChange={(e) => setName(e.target.value)}
      />
      <Field
        label={m.admin_cur_f_place()}
        required
        maxLength={100}
        value={place}
        error={f.place}
        onChange={(e) => setPlace(e.target.value)}
      />
      <Field
        label={m.admin_cur_f_municipality_code()}
        required
        hint={m.admin_cur_cbs_hint()}
        value={code}
        error={f.municipality_code}
        onChange={(e) => setCode(e.target.value)}
      />
      <Field
        type="number"
        step="any"
        label={m.admin_cur_f_lat()}
        required
        value={lat}
        error={f.lat}
        onChange={(e) => setLat(e.target.value)}
      />
      <Field
        type="number"
        step="any"
        label={m.admin_cur_f_lon()}
        required
        value={lon}
        error={f.lon}
        onChange={(e) => setLon(e.target.value)}
      />
      <Field
        type="url"
        label={m.admin_cur_f_website()}
        value={website}
        error={f.website}
        onChange={(e) => setWebsite(e.target.value)}
      />
      <fieldset>
        <legend>{m.admin_cur_f_categories()}</legend>
        {CATEGORIES.map((c) => (
          <Check
            key={c}
            label={CATEGORY[c]()}
            checked={cats.includes(c)}
            onChange={(v) => setCats(v ? [...cats, c] : cats.filter((x) => x !== c))}
          />
        ))}
      </fieldset>
      <ErrorLine fail={fail} />
      <p>
        <button type="submit" className="button" disabled={busy}>
          {m.admin_cur_create()}
        </button>
      </p>
    </form>
  );
}

export function MuseumsScreen(_: ScreenProps) {
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [adding, setAdding] = useState(false);
  const path = term === '' ? '/api/admin/museums' : `/api/admin/museums?q=${encodeURIComponent(term)}`;
  const paged = usePaged(path, AdminMuseumList, (p) => p.next_cursor, 'cursor');
  return (
    <>
      <h1>{m.admin_cur_nav_museums()}</h1>
      <form
        method="post"
        className="cluster"
        onSubmit={(e) => {
          e.preventDefault();
          setTerm(q.trim());
        }}
      >
        <Field
          type="search"
          label={m.admin_cur_search()}
          maxLength={100}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <button type="submit" className="button">
          {m.admin_cur_search_do()}
        </button>
      </form>
      <Paged paged={paged} empty={m.admin_cur_museums_empty()}>
        <ul className="stack">
          {paged.items.map((item) => (
            <MuseumRow key={item.id} item={item} />
          ))}
        </ul>
      </Paged>
      <p>
        <button type="button" className="button" onClick={() => setAdding(!adding)}>
          {m.admin_cur_add()}
        </button>
      </p>
      {adding ? <CreateForm onCreated={(id) => adminNavigate(`/musea/${id}`)} /> : null}
    </>
  );
}
