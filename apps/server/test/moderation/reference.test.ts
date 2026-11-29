import { describe, expect, it } from 'vitest';
import { hmac } from '../../src/auth/crypto.ts';
import { mintChallenge } from '../../src/auth/webauthn.ts';
import {
  APPEAL_WINDOW_MS,
  appealOpen,
  appealUntil,
  REFERENCE_CHARS,
  signReference,
  verifyReference,
} from '../../src/moderation/reference.ts';
import { makeTestKeys } from '../auth/test-keys.ts';

const keys = makeTestKeys();
const ID = '019a6b2e-7c3d-7f00-8a1b-2c3d4e5f6a7b';

/** A reference with this header and a tag made under `label` (to forge other uses' MACs). */
function forged(header: Buffer, label = 'reference'): string {
  return Buffer.concat([header, hmac(keys.altcha_hmac, label, header)]).toString('base64url');
}
const headerOf = (version: number, kind: number) =>
  Buffer.concat([Buffer.of(version, kind), Buffer.from(ID.replaceAll('-', ''), 'hex')]);

describe('signed references', () => {
  it('round-trips both kinds as 67 base64url characters', () => {
    for (const kind of ['action', 'notice'] as const) {
      const ref = signReference(keys, kind, ID);
      expect(ref).toMatch(/^[A-Za-z0-9_-]{67}$/);
      expect(ref).toHaveLength(REFERENCE_CHARS);
      expect(verifyReference(keys, ref)).toEqual({ kind, id: ID });
    }
    expect(signReference(keys, 'action', ID)).not.toBe(signReference(keys, 'notice', ID));
  });

  it('signs only a lowercase uuid', () => {
    expect(() => signReference(keys, 'action', ID.toUpperCase())).toThrow('reference_id');
    expect(() => signReference(keys, 'action', 'not-a-uuid')).toThrow('reference_id');
  });

  it('refuses every single-bit change of every byte', () => {
    const bytes = Buffer.from(signReference(keys, 'action', ID), 'base64url');
    for (let i = 0; i < bytes.length; i++) {
      for (let bit = 0; bit < 8; bit++) {
        const changed = Buffer.from(bytes);
        changed[i] = (changed[i] as number) ^ (1 << bit);
        expect(verifyReference(keys, changed.toString('base64url'))).toBeNull();
      }
    }
  });

  it('refuses another length, another alphabet and padding', () => {
    const ref = signReference(keys, 'notice', ID);
    expect(verifyReference(keys, ref.slice(0, -1))).toBeNull();
    expect(verifyReference(keys, `${ref}A`)).toBeNull();
    expect(verifyReference(keys, `${ref}=`)).toBeNull();
    expect(verifyReference(keys, `${ref.slice(0, 10)}+${ref.slice(11)}`)).toBeNull();
    expect(verifyReference(keys, `${ref.slice(0, 10)}/${ref.slice(11)}`)).toBeNull();
    expect(verifyReference(keys, ` ${ref}`)).toBeNull();
    expect(verifyReference(keys, '')).toBeNull();
  });

  it('refuses a second spelling of the same bytes (the spare bits of the last character)', () => {
    const ref = signReference(keys, 'action', ID);
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const last = alphabet.indexOf(ref.at(-1) as string);
    const variants = [1, 2, 3].map(
      (spare) => `${ref.slice(0, -1)}${alphabet[(last & ~3) | (((last & 3) ^ spare) & 3)]}`,
    );
    for (const v of variants) {
      expect(Buffer.from(v, 'base64url').equals(Buffer.from(ref, 'base64url'))).toBe(true);
      expect(verifyReference(keys, v)).toBeNull();
    }
  });

  it('refuses a reference under another key', () => {
    expect(verifyReference(makeTestKeys(), signReference(keys, 'action', ID))).toBeNull();
  });

  it('refuses an unknown version or kind even with a valid tag', () => {
    expect(verifyReference(keys, forged(headerOf(1, 1)))).toEqual({ kind: 'action', id: ID });
    expect(verifyReference(keys, forged(headerOf(2, 1)))).toBeNull();
    expect(verifyReference(keys, forged(headerOf(0, 2)))).toBeNull();
    expect(verifyReference(keys, forged(headerOf(1, 3)))).toBeNull();
    expect(verifyReference(keys, forged(headerOf(1, 0)))).toBeNull();
  });

  it('never accepts a MAC made for ALTCHA or WebAuthn under the same key', () => {
    for (const label of ['altcha', 'webauthn', ''])
      expect(verifyReference(keys, forged(headerOf(1, 1), label))).toBeNull();
    // A WebAuthn challenge is 54 bytes (72 characters): never a reference.
    const challenge = mintChallenge(keys, 'public', 'signin', [], Date.now() / 1000).toString('base64url');
    expect(verifyReference(keys, challenge)).toBeNull();
    expect(verifyReference(keys, challenge.slice(0, REFERENCE_CHARS))).toBeNull();
  });

  it('keeps an appeal open for 183 days from the row’s own time', () => {
    const at = new Date('2026-12-01T10:00:00Z');
    expect(APPEAL_WINDOW_MS).toBe(183 * 24 * 3600 * 1000);
    expect(appealUntil(at).toISOString()).toBe('2027-06-02T10:00:00.000Z');
    expect(appealOpen(at, new Date(at.getTime() + APPEAL_WINDOW_MS - 1))).toBe(true);
    expect(appealOpen(at, appealUntil(at))).toBe(false);
  });
});
