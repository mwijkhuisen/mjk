import { timingSafeEqual } from 'node:crypto';
import { hmac } from '../auth/crypto.ts';
import type { AppKeys } from '../auth/keys.ts';

// The signed reference of an appeal (A§13.1, A§14; P3c D2). A statement of reasons and a notice's decision mail
// carry one, and `POST /appeals` takes it back. It names what is appealed (a moderation action or a notice) and
// nothing else: the 183-day window is checked against that row's own time, so rendering a reference again never
// extends it, and nothing is stored.
//
//   version(1) ‖ kind(1) ‖ id(16) ‖ tag(32)  →  base64url without padding, 67 characters
//   tag = HMAC(altcha_hmac, 'reference', version ‖ kind ‖ id)
//
// The key is `altcha_hmac` under its own label, as P2b's WebAuthn challenges are (owner, P3c N2): `hmac()`
// length-prefixes each part, so an input that starts with 'reference' can never equal ALTCHA's ('altcha', host)
// or WebAuthn's ('webauthn', …). The tag is compared, in constant time, before any byte of the header is read.

export type ReferenceKind = 'action' | 'notice';

const VERSION = 1;
const KIND_BYTE: Readonly<Record<ReferenceKind, number>> = { action: 1, notice: 2 };
const HEADER_BYTES = 18;
const TAG_BYTES = 32;
export const REFERENCE_CHARS = 67;
const SHAPE = /^[A-Za-z0-9_-]{67}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** How long an action or a decision can be appealed (owner, P3c Q5). */
export const APPEAL_WINDOW_MS = 183 * 86_400_000;

const tagOf = (keys: AppKeys, header: Buffer): Buffer => hmac(keys.altcha_hmac, 'reference', header);

/** The reference of an action or a notice (a lowercase uuid, as PostgreSQL returns it). */
export function signReference(keys: AppKeys, kind: ReferenceKind, id: string): string {
  if (!UUID.test(id)) throw new Error('reference_id');
  const header = Buffer.concat([Buffer.of(VERSION, KIND_BYTE[kind]), Buffer.from(id.replaceAll('-', ''), 'hex')]);
  return Buffer.concat([header, tagOf(keys, header)]).toString('base64url');
}

/** What a reference names when it is one of ours; null for anything else (one answer for every failure). */
export function verifyReference(keys: AppKeys, ref: string): { kind: ReferenceKind; id: string } | null {
  if (!SHAPE.test(ref)) return null;
  const bytes = Buffer.from(ref, 'base64url');
  // 67 characters carry 402 bits for 400: the round trip refuses spare low bits, so each reference has one spelling.
  if (bytes.length !== HEADER_BYTES + TAG_BYTES || bytes.toString('base64url') !== ref) return null;
  const header = bytes.subarray(0, HEADER_BYTES);
  if (!timingSafeEqual(bytes.subarray(HEADER_BYTES), tagOf(keys, header))) return null;
  if (header[0] !== VERSION) return null;
  const kind = header[1] === KIND_BYTE.action ? 'action' : header[1] === KIND_BYTE.notice ? 'notice' : null;
  if (kind === null) return null;
  const hex = header.subarray(2).toString('hex');
  return {
    kind,
    id: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`,
  };
}

/** Whether an appeal of something decided at `at` is still open at `now`. */
export const appealOpen = (at: Date, now: Date): boolean => now.getTime() < at.getTime() + APPEAL_WINDOW_MS;

/** When the appeal window of something decided at `at` closes (an appeal at that moment is refused). */
export const appealUntil = (at: Date): Date => new Date(at.getTime() + APPEAL_WINDOW_MS);
