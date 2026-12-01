import { z } from 'zod';

// POST /me/deletion (A§13.5, D10): the fresh code mailed by POST /me/deletion/code, and what happens to the
// member's reviews and ratings: everything goes, or they stay (without photos) as "voormalig lid".
export const DeletionRequest = z.strictObject({
  code: z.string().regex(/^\d{6}$/),
  choice: z.enum(['all', 'keep']),
});
export type DeletionRequest = z.infer<typeof DeletionRequest>;
