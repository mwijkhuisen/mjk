import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { pgInterval, RETENTION } from '../packages/contracts/src/retention.ts';

// RETENTION is the one source of the periods; A§13.2's table is the document. They must list the same rows.

function docRows(): string[] {
  const text = readFileSync(fileURLToPath(new URL('../docs/plan/ARCHITECTURE.md', import.meta.url)), 'utf8');
  const lines = text.slice(text.indexOf('### 13.2 GDPR')).split('\n');
  const start = lines.findIndex((l) => l.startsWith('| Data | Kept | Then |'));
  expect(start).toBeGreaterThan(0);
  const rows: string[] = [];
  for (const l of lines.slice(start + 2)) {
    if (!l.startsWith('| ')) break;
    rows.push((l.slice(2).split(' | ')[0] ?? '').trim());
  }
  return rows;
}

it('RETENTION has one entry per row of A§13.2, in its order', () => {
  expect(Object.values(RETENTION).map((e) => e.doc)).toEqual(docRows());
});

it('pgInterval renders every unit, singular for one', () => {
  expect(pgInterval({ n: 24, unit: 'hour' })).toBe('24 hours');
  expect(pgInterval({ n: 30, unit: 'day' })).toBe('30 days');
  expect(pgInterval({ n: 6, unit: 'month' })).toBe('6 months');
  expect(pgInterval({ n: 3, unit: 'year' })).toBe('3 years');
  expect(pgInterval({ n: 1, unit: 'day' })).toBe('1 day');
});
