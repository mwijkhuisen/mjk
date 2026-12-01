import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { writeZip, zipSize } from '../../src/lib/zip.ts';
import { readZip } from './zip-reader.ts';

const dir = mkdtempSync(join(tmpdir(), 'mjk-zip-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const entry = (name: string, data: Buffer | undefined) => ({
  name,
  size: data?.length ?? 0,
  read: () => Promise.resolve(data),
});

describe('writeZip', () => {
  it('writes a few buffers a reader gets back with their names, sizes and CRCs', async () => {
    const a = Buffer.from('hello');
    const b = Buffer.alloc(100_000, 7);
    const path = join(dir, 'a.zip');
    await writeZip(path, [
      entry('a.jpg', a),
      entry('gone.png', undefined),
      entry('b-2.webp', b),
      entry('e.png', Buffer.alloc(0)),
    ]);
    expect(readZip(readFileSync(path))).toEqual([
      { name: 'a.jpg', data: a },
      { name: 'b-2.webp', data: b },
      { name: 'e.png', data: Buffer.alloc(0) },
    ]);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(path).size).toBe(
      zipSize([entry('a.jpg', a), entry('b-2.webp', b), entry('e.png', Buffer.alloc(0))]),
    );
  });

  it('an empty archive is the 22-byte end record', async () => {
    const path = join(dir, 'empty.zip');
    await writeZip(path, []);
    expect(readFileSync(path).length).toBe(22);
    expect(readZip(readFileSync(path))).toEqual([]);
  });

  it('refuses a name that is not plain ASCII, and anything that would need ZIP64', async () => {
    await expect(writeZip(join(dir, 'n.zip'), [entry('../x.jpg', Buffer.from('x'))])).rejects.toThrow('zip_bad_name');
    await expect(writeZip(join(dir, 'u.zip'), [entry('é.jpg', Buffer.from('x'))])).rejects.toThrow('zip_bad_name');
    // 4 GiB of untouched zero pages: the size check comes before the CRC.
    const big = Buffer.alloc(0xffffffff);
    await expect(writeZip(join(dir, 'big.zip'), [entry('big.png', big)])).rejects.toThrow('zip_too_big');
  });
});
