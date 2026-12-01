import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readDisk, readMark } from '../../src/status/guard.ts';

// P3c K5: the readers of guard/{backup,drill,disk} on fixtures in a scratch directory.

const NOW = Date.parse('2026-11-30T12:00:00Z');
let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'mjk-guard-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const put = (name: string, text: string) => writeFileSync(join(dir, name), text);

describe('readMark', () => {
  it('reads at= and result=', async () => {
    put('backup', 'at=2026-11-30T01:50:12Z\nresult=ok\n');
    expect(await readMark(dir, 'backup', NOW)).toEqual({ known: true, at: '2026-11-30T01:50:12Z', result: 'ok' });
    put('drill', 'at=2026-11-01T09:00:00Z\nresult=failed\n');
    expect(await readMark(dir, 'drill', NOW)).toEqual({ known: true, at: '2026-11-01T09:00:00Z', result: 'failed' });
  });

  it('a missing file is unknown', async () => {
    expect(await readMark(join(dir, 'nowhere'), 'backup', NOW)).toEqual({ known: false });
  });

  it.each([
    ['empty', ''],
    ['no result', 'at=2026-11-30T01:50:12Z\n'],
    ['an extra key', 'at=2026-11-30T01:50:12Z\nresult=ok\nnote=x\n'],
    ['a repeated key', 'at=2026-11-30T01:50:12Z\nat=2026-11-30T01:50:13Z\nresult=ok\n'],
    ['a line without =', 'at=2026-11-30T01:50:12Z\nresult=ok\ngarbage\n'],
    ['a bad timestamp', 'at=yesterday\nresult=ok\n'],
    ['an offset instead of Z', 'at=2026-11-30T01:50:12+01:00\nresult=ok\n'],
    ['a date that does not exist', 'at=2026-02-30T01:50:12Z\nresult=ok\n'],
    ['a result with a digit', 'at=2026-11-30T01:50:12Z\nresult=exit1\n'],
    ['an upper-case result', 'at=2026-11-30T01:50:12Z\nresult=OK\n'],
    ['a result that is a sentence', 'at=2026-11-30T01:50:12Z\nresult=it broke\n'],
    ['a result over 40 characters', `at=2026-11-30T01:50:12Z\nresult=${'a'.repeat(41)}\n`],
    ['CRLF line ends', 'at=2026-11-30T01:50:12Z\r\nresult=ok\r\n'],
    ['over the byte cap', `at=2026-11-30T01:50:12Z\nresult=ok\n${'#'.repeat(2000)}`],
  ])('%s is unknown', async (_name, text) => {
    put('backup', text);
    expect(await readMark(dir, 'backup', NOW)).toEqual({ known: false });
  });

  it('a timestamp in the future is unknown, a few minutes ahead still counts', async () => {
    put('backup', 'at=2026-11-30T12:03:00Z\nresult=ok\n');
    expect((await readMark(dir, 'backup', NOW)).known).toBe(true);
    put('backup', 'at=2026-11-30T12:06:00Z\nresult=ok\n');
    expect(await readMark(dir, 'backup', NOW)).toEqual({ known: false });
  });

  it('a symbolic link and a directory are unknown', async () => {
    put('real', 'at=2026-11-30T01:50:12Z\nresult=ok\n');
    rmSync(join(dir, 'drill'), { force: true });
    symlinkSync(join(dir, 'real'), join(dir, 'drill'));
    expect(await readMark(dir, 'drill', NOW)).toEqual({ known: false });
    rmSync(join(dir, 'drill'));
    mkdirSync(join(dir, 'drill'));
    expect(await readMark(dir, 'drill', NOW)).toEqual({ known: false });
    rmSync(join(dir, 'drill'), { recursive: true });
  });
});

describe('readDisk', () => {
  const file = (pct: string, checked: string) =>
    `free_pct=${pct}\nfree_bytes=5000000000\ntotal_bytes=20000000000\nchecked=${checked}\n`;

  it('reads the percentage and whether the guard holds', async () => {
    put('disk', file('42', '2026-11-30T11:55:00Z'));
    expect(await readDisk(dir, NOW)).toEqual({
      known: true,
      free_pct: 42,
      checked: '2026-11-30T11:55:00Z',
      under_guard: false,
    });
    put('disk', file('9', '2026-11-30T11:55:00Z'));
    expect((await readDisk(dir, NOW)) as { under_guard: boolean }).toMatchObject({ free_pct: 9, under_guard: true });
    put('disk', file('10', '2026-11-30T11:55:00Z'));
    expect((await readDisk(dir, NOW)) as { under_guard: boolean }).toMatchObject({ under_guard: false });
  });

  it('a file older than 30 minutes is under the guard', async () => {
    put('disk', file('80', '2026-11-30T11:20:00Z'));
    expect(await readDisk(dir, NOW)).toMatchObject({ known: true, free_pct: 80, under_guard: true });
  });

  it.each([
    ['missing checked', 'free_pct=40\n'],
    ['missing free_pct', 'checked=2026-11-30T11:55:00Z\n'],
    ['free_pct over 100', file('101', '2026-11-30T11:55:00Z')],
    ['free_pct not a number', file('lots', '2026-11-30T11:55:00Z')],
    ['an unknown key', `${file('40', '2026-11-30T11:55:00Z')}path=/srv/mjk\n`],
    ['free_bytes not a number', 'free_pct=40\nfree_bytes=many\nchecked=2026-11-30T11:55:00Z\n'],
    ['a future checked', file('40', '2026-11-30T13:00:00Z')],
    ['a bad checked', file('40', 'now')],
    ['over the byte cap', `${file('40', '2026-11-30T11:55:00Z')}${'#'.repeat(2000)}`],
  ])('%s is unknown', async (_name, text) => {
    put('disk', text);
    expect(await readDisk(dir, NOW)).toEqual({ known: false });
  });

  it('what mjk-tick writes parses', async () => {
    put('disk', 'free_pct=37\nfree_bytes=7400000000\ntotal_bytes=20000000000\nchecked=2026-11-30T11:57:01Z\n');
    expect((await readDisk(dir, NOW)).known).toBe(true);
  });
});
