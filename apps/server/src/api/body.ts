import type { Context } from 'hono';
import { z } from 'zod';
import { ApiError, errorFields } from './errors.ts';
import type { ApiEnv } from './middleware/request.ts';

// The one JSON body reader (A§14). By the time a route calls it, the body cap has refused a
// Transfer-Encoding body with a byte (an empty one is body-less here) and any Content-Length over its cap
// (`bodyLimit`), and jsonOnly a non-JSON type. Here:
//   - no body (no Content-Length, or 0) → the schema sees `undefined`, so a route that needs a body
//     answers 400, and the fields name what is missing;
//   - the bytes read must equal the Content-Length (A§14: every route that reads a body counts what
//     it reads; the request log records a mismatch as `body: "mismatch"`, never the content);
//   - invalid JSON → 400 with `fields: []`; a schema failure → 400 with the failing paths only.

export async function readJson<S extends z.ZodType>(c: Context<ApiEnv>, schema: S): Promise<z.output<S>> {
  const declared = c.req.header('content-length');
  const expected = declared === undefined ? 0 : Number(declared.trim());
  let value: unknown;
  if (expected > 0) {
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (bytes.byteLength !== expected) {
      c.set('bodyMismatch', true);
      throw new ApiError('bad_request', []);
    }
    try {
      value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      throw new ApiError('bad_request', []);
    }
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ApiError('bad_request', errorFields(parsed.error));
  return parsed.data;
}

/**
 * readJson for the routes whose contract failures are 422s (P3c: `POST /reports`, `POST /appeals`, A§14): invalid
 * JSON, a length mismatch or a body that is no object is a 400; a missing or refused field is a 422 naming the
 * failing paths, except that an ALTCHA payload alone at fault is a 400 `["altcha"]`, as everywhere else. An
 * unknown key names no path (a 422 with no fields).
 */
export async function readStrict<S extends z.ZodType>(c: Context<ApiEnv>, schema: S): Promise<z.output<S>> {
  const raw = await readJson(c, z.unknown());
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new ApiError('bad_request', []);
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const fields = errorFields(parsed.error);
  throw fields.join() === 'altcha' ? new ApiError('bad_request', fields) : new ApiError('invalid', fields);
}
