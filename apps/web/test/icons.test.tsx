import { readdirSync, readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import * as icons from '../src/components/ui/icons.tsx';

const SOURCE_DIR = new URL('../../../docs/design/assets/ui-icons/', import.meta.url);

const SOURCES: Record<string, string> = {
  IconSearch: 'search',
  IconCross: 'close',
  IconMapPin: 'pin',
  IconCheck: 'check',
  IconQuestion: 'question',
  IconExternal: 'external',
  IconGlobe: 'globe',
  IconChevronRight: 'right',
  IconInfo: 'info',
  IconClosed: 'closed',
  IconMenu: 'menu',
  IconLocate: 'locate',
  IconFilter: 'filter',
  IconChevronLeft: 'left',
  IconChevronDown: 'down',
  IconArrowUp: 'up',
  IconAlert: 'alert',
  IconBookmark: 'bookmark',
  IconStamp: 'stamp',
  IconStar: 'star',
  IconCalendar: 'calendar',
  IconCard: 'card',
  IconBuilding: 'building',
  IconUser: 'user',
  IconFlag: 'flag',
  IconComment: 'comment',
  IconPhoto: 'photo',
  IconMoon: 'moon',
  IconList: 'list',
  IconMap: 'map',
  IconPassport: 'passport',
  IconEdit: 'edit',
  IconTrash: 'trash',
  IconPlus: 'plus',
  IconSort: 'sort',
};

function elements(svg: string) {
  return [...svg.matchAll(/<(path|circle|rect)\b([^>]*)>/g)].map((m) => ({
    tag: m[1],
    attributes: Object.fromEntries([...(m[2] ?? '').matchAll(/(\w[\w-]*)="([^"]*)"/g)].map((a) => [a[1], a[2]])),
  }));
}

const all = Object.entries(icons);
const html = (Icon: (p: { className?: string }) => React.ReactNode) => renderToStaticMarkup(<Icon />);

describe('icons', () => {
  it('exports the 35 icons', () => expect(all).toHaveLength(35));

  it.each(all)('%s is decorative and style-free', (_name, Icon) => {
    const out = renderToStaticMarkup(<Icon className="x" />);
    expect(out).toContain('class="icon x"');
    expect(out).toContain('viewBox="0 0 24 24"');
    expect(out).toContain('stroke-width="2"');
    expect(out).toContain('stroke="currentColor"');
    expect(out).toContain('fill="none"');
    expect(out).toContain('aria-hidden="true"');
    expect(out).not.toContain('style=');
    expect(out).not.toMatch(/<title|aria-label|alt=/);
  });

  it('maps every source file exactly once', () => {
    const files = readdirSync(SOURCE_DIR)
      .filter((f) => f.endsWith('.svg'))
      .map((f) => f.slice(0, -4))
      .sort();
    expect(Object.keys(SOURCES).sort()).toEqual(Object.keys(icons).sort());
    expect(Object.values(SOURCES).sort()).toEqual(files);
  });

  it.each(Object.entries(SOURCES))('%s draws %s.svg', (name, file) => {
    const Icon = Object.fromEntries(all)[name];
    if (!Icon) throw new Error(`no export ${name}`);
    const source = readFileSync(new URL(`${file}.svg`, SOURCE_DIR), 'utf8');
    const drawn = elements(html(Icon));
    expect(drawn.length).toBeGreaterThan(0);
    expect(drawn).toEqual(elements(source));
  });

  it('keeps the card, the stamp and the building apart from the check', () => {
    const [card, stamp, building, check] = [icons.IconCard, icons.IconStamp, icons.IconBuilding, icons.IconCheck].map(
      html,
    );
    expect(new Set([card, stamp, building, check]).size).toBe(4);
  });
});
