import { expect, it } from 'vitest';
import { parseIds } from '../../src/admin/deletion.ts';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

it('reads ids with an optional choice, skipping blanks and comments; no choice means all', () => {
  const text = `# since the snapshot\n\n${A}\n  ${B.toUpperCase()}\tkeep \r\n${A} keep\n`;
  expect(parseIds(text)).toEqual([
    { id: A, choice: 'all' },
    { id: B, choice: 'keep' },
  ]);
});

it.each([
  ['bad_line_2', `${A}\nnot-a-uuid`],
  ['bad_line_1', `${A} everything`],
  ['bad_line_3', `# c\n\n${A} all extra`],
  ['bad_line_1', 'ann@example.org'],
])('a bad line exits 64 and names its number only (%s)', (code, text) => {
  expect(() => parseIds(text)).toThrowError(expect.objectContaining({ exit: 64, code }));
});
