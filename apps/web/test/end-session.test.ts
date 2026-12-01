import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ApiFailure, endSession, getJson, reopenSession } from '../src/lib/api.ts';

// Sign-out never races the account page's own reads (P3c PR 3, CI): a read in flight finishes before the sign-out
// is sent, and a member read that starts meanwhile is refused without a request (a 401 the browser would log).

const Any = z.unknown();

describe('endSession', () => {
  it('waits for the reads in flight, then refuses new member reads until reopened', async () => {
    let answer: (r: Response) => void = () => {};
    const slow = () => new Promise<Response>((r) => (answer = r));
    const sent: string[] = [];
    const counting: typeof fetch = async (input) => {
      sent.push(String(input));
      return new Response('{}', { status: 200 });
    };

    const read = getJson('/api/v1/me/passkeys', Any, slow as typeof fetch);
    const order: string[] = [];
    const out = endSession(async () => {
      order.push('signout');
    });
    await Promise.resolve();
    expect(order).toEqual([]); // still waiting for the read
    answer(new Response('{"items":[]}', { status: 200 }));
    await read;
    await out;
    expect(order).toEqual(['signout']);

    await expect(getJson('/api/v1/me/sessions', Any, counting)).rejects.toEqual(new ApiFailure(401));
    expect(sent).toEqual([]);
    // A public read is not a member read.
    await getJson('/api/v1/museums', Any, counting);
    reopenSession();
    await getJson('/api/v1/me/sessions', Any, counting);
    expect(sent).toEqual(['/api/v1/museums', '/api/v1/me/sessions']);
  });

  it('a failed sign-out lets the member reads through again', async () => {
    const counting: typeof fetch = async () => new Response('{}', { status: 200 });
    await expect(
      endSession(async () => {
        throw new Error('reauth_required');
      }),
    ).rejects.toThrow('reauth_required');
    await expect(getJson('/api/v1/me/sessions', Any, counting)).resolves.toEqual({});
  });
});
