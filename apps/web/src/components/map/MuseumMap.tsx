import { MuseumPoints } from '@mjk/contracts';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { type Ref, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ApiFailure, getJson } from '../../lib/api.ts';
import { MapError } from '../../lib/map/errors.ts';
import {
  addMuseumLayers,
  type MapView,
  readColours,
  type SelectedMuseum,
  showMarks,
  wireMuseums,
} from '../../lib/map/museumLayer.ts';
import { hasWebGL2 } from '../../lib/map/webgl.ts';
import { useMarks } from '../../lib/member.ts';
import { museumName } from '../../lib/names.ts';
import { Link } from '../../lib/router.tsx';
import { apiPath, type Locale, pathOf, type Route } from '../../lib/routes.ts';
import { m } from '../../paraglide/messages.js';
import { MuseumkaartStatus } from '../museum/MuseumkaartStatus.tsx';
import { IconCross, IconLocate } from '../ui/icons.tsx';

// The museum map (A§15.3). Client only: MapPage mounts it from an effect after hydration, so the
// server never renders or imports it, and maplibre-gl, pmtiles and the style load as a lazy chunk
// (lib/map/createMap.ts) that only this component reaches, through a dynamic import.
//
// DOM contract for the e2e specs (apps/web/e2e):
//   section#museum-map-region   the map section; it exists only after hydration
//   div.map-frame               the map and its card, one box (the card overlays the map's bottom edge);
//                               `hidden` in the error state
//   div#museum-map              the container; `data-map-state` is "loading", "ready" or "error"
//                               (error: also `hidden`). Once "ready", the element property `mjkMap`
//                               is the MapLibre instance (read by the e2e specs; harmless: the CSP
//                               lets only our own scripts run). The basemap has loaded and the
//                               layers `museum-clusters`, `museum-cluster-count` and
//                               `museum-points` (source `museums`) are on it.
//   p#museum-map-status         role="status": the loading or error text; when ready, "Gekozen museum: <name>"
//                               while a card the URL opened is shown, else empty
//   aside#museum-map-card       the card of the chosen museum (tabIndex -1): an h3 with the name, the
//                               Museumkaart status, the button#museum-map-card-close (44 px icon) and a
//                               full-width link "Bekijk het museum". A tap on a marker takes focus into the
//                               card; a `?museum=` selection does not (the page opens centred on the museum
//                               at zoom 13, the marker panned above the card). Close and Escape clear the
//                               selection and focus the map's canvas.
//   div#museum-map-legend       role="group": the five marker shapes with their words, always shown
//                               (loading and ready), gone in the error state
//   button#near-me-map-button   near me's control in the map's top-right group, only when the page passes
//                               `locate` and the map is ready (a React portal into a MapLibre control)
// The list of the same museums is the MuseumResults list below the map (MapPage).

const CODES: Record<string, () => string> = {
  no_webgl: () => m.map_no_webgl(),
};

/** A museum opened by `?museum=` is shown from this zoom (a street level a visitor can read). */
const MUSEUM_ZOOM = 13;

/** MapLibre's own UI strings in the page language (read when the map is made). */
const mapLabels = (): Record<string, string> => ({
  'Map.Title': m.map_label(),
  'NavigationControl.ZoomIn': m.map_zoom_in(),
  'NavigationControl.ZoomOut': m.map_zoom_out(),
  'AttributionControl.ToggleAttribution': m.map_toggle_attribution(),
});

const codeOf = (err: unknown): string => {
  if (err instanceof MapError) return err.code;
  return err instanceof ApiFailure ? 'points_failed' : 'map_failed';
};

type State = { status: 'loading' } | { status: 'ready' } | { status: 'error'; code: string };

/** The card of a chosen museum: its name as text, the Museumkaart status, a close button and the link. */
export function MapCard({
  museum,
  locale,
  onClose,
  cardRef,
}: {
  museum: SelectedMuseum;
  locale: Locale;
  onClose: () => void;
  cardRef?: Ref<HTMLElement>;
}) {
  return (
    <aside
      id="museum-map-card"
      ref={cardRef}
      tabIndex={-1}
      aria-label={m.map_card_label()}
      className="map-card"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
      }}
    >
      <div className="map-card__head">
        <h3>{museum.name}</h3>
        <button
          id="museum-map-card-close"
          type="button"
          className="map-card__close"
          aria-label={m.map_card_close()}
          onClick={onClose}
        >
          <IconCross />
        </button>
      </div>
      <p className="map-card__status">
        <MuseumkaartStatus status={museum.status} locale={locale} />
      </p>
      <Link className="button map-card__view" href={pathOf({ page: 'museum', locale, slug: museum.slug })}>
        {m.map_card_view()}
      </Link>
    </aside>
  );
}

// The legend's shapes follow `markerImage` (museumLayer.ts) on a 24 px box; their colours are classes of
// styles.css (`--color-map-*`), never attributes or `style`.
const SAMPLE_COUNT = 9;

/** The five marker shapes with their words: shape plus word, never colour alone. Shown always. */
export function MapLegend() {
  const items = [
    { cls: 'mk', word: m.map_legend_mk(), shape: <path d="M12 1.5L22.5 12L12 22.5L1.5 12z" /> },
    { cls: 'other', word: m.map_legend_other(), shape: <circle cx="12" cy="12" r="10" /> },
    { cls: 'visited', word: m.marks_visited(), shape: <rect x="3" y="3" width="18" height="18" /> },
    { cls: 'wishlist', word: m.page_wishlist(), shape: <path d="M12 2L22.5 22H1.5z" /> },
    {
      cls: 'cluster',
      word: m.map_legend_cluster(),
      shape: (
        <>
          <circle cx="12" cy="12" r="10.5" />
          <text x="12" y="16.5" textAnchor="middle">
            {SAMPLE_COUNT}
          </text>
        </>
      ),
    },
  ];
  return (
    // biome-ignore lint/a11y/useSemanticElements: a <fieldset> is a form control group; this is a labelled group of text
    <div id="museum-map-legend" role="group" aria-label={m.map_legend()} className="map-legend">
      <ul className="map-legend__list">
        {items.map(({ cls, word, shape }) => (
          <li key={cls}>
            <svg
              className={`map-legend__swatch map-legend__swatch--${cls}`}
              viewBox="0 0 24 24"
              width="24"
              height="24"
              aria-hidden="true"
              focusable="false"
            >
              {shape}
            </svg>
            {word}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function MuseumMap({
  route,
  onView,
  locate,
}: {
  route: Extract<Route, { page: 'map' }>;
  /** The map once it is ready (for near me to centre it), null when it goes away. */
  onView: (view: MapView | null) => void;
  /** Near me's button in the map's own controls (omit it for none; never pass `undefined`). */
  locate?: { busy: boolean; press: () => void };
}) {
  const { locale, museum: museumSlug } = route;
  // The effect keys on the points path, which ignores the pager's cursor.
  // ponytail: App's Boundary is keyed on the whole path, so a pager step still remounts the page and
  // the map returns to the national view; key the Boundary without `cursor` on the map page if that annoys.
  const pointsPath = apiPath.points(route.query);
  const container = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLElement>(null);
  const [state, setState] = useState<State>({ status: 'loading' });
  const [selected, setSelected] = useState<SelectedMuseum | null>(null);
  // A card the URL opened takes no focus, so the status line names it instead.
  const [fromUrl, setFromUrl] = useState(false);
  const [locateSlot, setLocateSlot] = useState<HTMLElement | null>(null);
  const marks = useMarks();
  const drawn = useRef<{ map: MapLibreMap; points: MuseumPoints } | null>(null);
  // What the next card does when it opens: a tap takes focus, a `?museum=` selection pans the marker above it.
  const onOpen = useRef({ focus: false, pan: false });
  const hasLocate = locate !== undefined;

  // Near me's control: a MapLibre control whose div React fills through a portal. Declared before the map's
  // own effect, so its cleanup (the slot first) runs before the map is disposed.
  useEffect(() => {
    if (import.meta.env.SSR) return;
    const map = drawn.current?.map;
    if (!hasLocate || state.status !== 'ready' || map === undefined) return;
    let cancelled = false;
    let remove: (() => void) | undefined;
    // Already loaded by the map's own effect; the control's classes live in the lazy chunk (see createMap.ts).
    void import('../../lib/map/createMap.ts').then(({ addControlSlot }) => {
      if (cancelled) return;
      const slot = addControlSlot(map, 'top-right');
      remove = slot.remove;
      setLocateSlot(slot.element);
    });
    return () => {
      cancelled = true;
      setLocateSlot(null);
      remove?.();
    };
  }, [hasLocate, state.status]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: onView is the page's stable setState
  useEffect(() => {
    // Effects never run on the server; the constant lets the SSR build drop the map chunk too.
    if (import.meta.env.SSR) return;
    const el = container.current as (HTMLDivElement & { mjkMap?: MapLibreMap | undefined }) | null;
    if (el === null) return;
    const abort = new AbortController();
    const { signal } = abort;
    let created: { map: MapLibreMap; dispose(): void } | undefined;
    let unwire: (() => void) | undefined;
    setState({ status: 'loading' });
    setSelected(null);
    setFromUrl(false);
    const run = async () => {
      if (!hasWebGL2()) throw new MapError('no_webgl');
      const colours = readColours(document.documentElement);
      // The points are fetched with the chunk: never from `mjk-state`, always for this query.
      const pointsRequest = getJson(pointsPath, MuseumPoints, (input, init) => fetch(input, { ...init, signal }));
      pointsRequest.catch(() => undefined);
      const chunk = import('../../lib/map/createMap.ts');
      chunk.catch(() => undefined);
      // The card and the labels show the page language's name, as the list cards do.
      const nameAll = (data: MuseumPoints) => ({
        items: data.items.map((p) => ({ ...p, name: museumName(p, locale) })),
      });
      // Only a `?museum=` view needs the points before the map (its centre); otherwise both load at once.
      const early = museumSlug === undefined ? undefined : nameAll(await pointsRequest);
      // A slug that is not among these points (unknown, moved, hidden, filtered out): the national view, no card.
      const target = early?.items.find((p) => p.slug === museumSlug);
      const { createMap } = await chunk;
      const made = await createMap(el, {
        lang: locale,
        labels: mapLabels(),
        signal,
        ...(target === undefined ? {} : { view: { center: [target.lon, target.lat], zoom: MUSEUM_ZOOM } }),
      });
      created = made;
      if (signal.aborted) return made.dispose();
      const named = early ?? nameAll(await pointsRequest);
      if (signal.aborted) return;
      addMuseumLayers(made.map, named, colours);
      drawn.current = { map: made.map, points: named };
      unwire = wireMuseums(made.map, (museum) => {
        onOpen.current = { focus: true, pan: false };
        setFromUrl(false);
        setSelected(museum);
      });
      el.mjkMap = made.map;
      onView(made.map);
      if (target !== undefined) {
        onOpen.current = { focus: false, pan: true };
        setFromUrl(true);
        setSelected({ slug: target.slug, name: target.name, status: target.museumkaart_status });
      }
      setState({ status: 'ready' });
    };
    run().catch((err: unknown) => {
      if (signal.aborted) return;
      created?.dispose();
      setState({ status: 'error', code: codeOf(err) });
    });
    return () => {
      abort.abort();
      unwire?.();
      el.mjkMap = undefined;
      drawn.current = null;
      onView(null);
      created?.dispose();
    };
  }, [locale, pointsPath, museumSlug]);

  // A member's marks arrive after the map, or before it: either way they are drawn once it is ready.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `state.status` re-runs this when the map becomes ready
  useEffect(() => {
    if (marks !== undefined && drawn.current !== null) showMarks(drawn.current.map, drawn.current.points, marks);
  }, [marks, state.status]);

  // A tapped museum's card takes focus. A museum chosen by the URL does not (the visitor has done nothing
  // yet); its marker is moved above the card instead, once the card is on screen: on a phone the card covers
  // the lower half of the map, centre included. A one-off pan with no animation, never the map's `padding`
  // (that would shift near me's later `easeTo`).
  useEffect(() => {
    if (selected === null) return;
    const { focus, pan } = onOpen.current;
    onOpen.current = { focus: false, pan: false };
    if (focus) card.current?.focus();
    const map = drawn.current?.map;
    const frame = container.current;
    const box = card.current?.getBoundingClientRect();
    if (!pan || map === undefined || frame === null || box === undefined) return;
    const area = frame.getBoundingClientRect();
    const middle = area.left + area.width / 2;
    // The card at the bottom-left of a wide map does not reach the centre.
    if (box.left > middle || box.right < middle) return;
    map.panBy([0, (area.bottom - box.top) / 2], { duration: 0 });
  }, [selected]);

  const close = () => {
    setSelected(null);
    setFromUrl(false);
    drawn.current?.map.getCanvas().focus();
  };

  const error = state.status === 'error';
  const text =
    state.status === 'loading'
      ? m.map_loading()
      : error
        ? (CODES[state.code]?.() ?? m.map_unavailable())
        : fromUrl && selected !== null
          ? m.map_card_announce({ name: selected.name })
          : '';
  return (
    <section id="museum-map-region" className="map-region" aria-labelledby="museum-map-heading">
      <h2 id="museum-map-heading" className="visually-hidden">
        {m.map_label()}
      </h2>
      <p id="museum-map-status" role="status" className="muted">
        {text}
      </p>
      <div className="map-frame" hidden={error}>
        <div
          id="museum-map"
          ref={container}
          className="map-region__canvas"
          data-map-state={state.status}
          hidden={error}
        />
        {selected === null ? null : <MapCard museum={selected} locale={locale} onClose={close} cardRef={card} />}
      </div>
      {error ? null : <MapLegend />}
      {locateSlot === null || locate === undefined
        ? null
        : createPortal(
            <button
              id="near-me-map-button"
              type="button"
              aria-label={m.near_button()}
              disabled={locate.busy}
              onClick={locate.press}
            >
              <IconLocate />
            </button>,
            locateSlot,
          )}
    </section>
  );
}
