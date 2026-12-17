import { z } from "zod";

// Shared by the HTTP function and the admin pages, so keep it browser-safe.
export type Reply = { status: number; body: unknown };

export const paging = z.strictObject({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  size: z.coerce.number().int().min(1).max(100).default(20),
});

export const invalid = (e: z.ZodError): Reply => ({
  status: 422,
  body: { fields: e.issues.map((i) => i.path.join(".")) },
});
