import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The self-hosted font binaries (ADR-0019): any change to their bytes fails here until SHA256SUMS and the ADR's
// line are updated with it, so a swap is never a silent binary diff.

const dir = new URL('../src/assets/fonts/', import.meta.url);

describe('the font files', () => {
  it('match SHA256SUMS, and SHA256SUMS lists every font file', () => {
    const sums = Object.fromEntries(
      readFileSync(new URL('SHA256SUMS', dir), 'utf8')
        .trim()
        .split('\n')
        .map((line) => {
          const [hash, file] = line.split(/\s+/);
          return [file, hash];
        }),
    );
    const files = readdirSync(dir).filter((f) => /\.(woff2?|ttf|otf)$/i.test(f));
    expect(Object.keys(sums).sort()).toEqual(files.sort());
    for (const file of files) {
      expect(
        createHash('sha256')
          .update(readFileSync(new URL(file, dir)))
          .digest('hex'),
        file,
      ).toBe(sums[file]);
    }
  });
});
