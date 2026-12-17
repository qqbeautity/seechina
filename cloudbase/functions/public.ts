import { randomUUID } from "node:crypto";
import { z } from "zod";
import { submit } from "./applications.js";
import type { Store } from "./store.js";
import { batch, tracking } from "../../src/events.js";

export type Reply = { status: number; body: unknown };

export const paging = z.strictObject({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  size: z.coerce.number().int().min(1).max(100).default(20),
});
const invalid = (e: z.ZodError): Reply => ({
  status: 422,
  body: { fields: e.issues.map((i) => i.path.join(".")) },
});

export async function submitApplication(
  store: Store,
  body: unknown,
  privacyVersion: string,
  warn: (message: string) => void = () => {},
): Promise<Reply> {
  const envelope = z
    .object({ analytics: z.unknown().optional() })
    .passthrough()
    .safeParse(body);
  if (!envelope.success) return invalid(envelope.error);
  const { analytics: raw, ...input } = envelope.data;
  const analytics = tracking.safeParse(raw).data;
  const result = await submit(
    input,
    async (data) => {
      const { request_id, privacy_version, ...form } = data;
      const row = await store.saveApplication({
        request_id,
        form,
        privacy_version,
      });
      return {
        created: row.created,
        original: {
          ...row.form,
          request_id,
          privacy_version: row.privacy_version,
        },
      };
    },
    privacyVersion,
  );
  // Analytics failures must never undo or hide a stored application.
  if (result.status === 201 && analytics)
    await store
      .saveEvents([
        {
          event_id: randomUUID(),
          event_name: "form_success",
          visitor_id: analytics.visitor_id,
          session_id: analytics.session_id,
          request_id: result.request_id,
        },
      ])
      .catch(() => warn("analytics unavailable"));
  return { status: result.status, body: result };
}

export async function recordEvents(
  store: Store,
  body: unknown,
): Promise<Reply> {
  const parsed = batch.safeParse(body);
  if (!parsed.success) return invalid(parsed.error);
  const {
    events,
    visitor_id,
    session_id,
    source_code,
    medium_code,
    campaign_code,
  } = parsed.data;
  const context = {
    visitor_id,
    session_id,
    source_code,
    medium_code,
    campaign_code,
  };
  // Keys come only from the strict schemas in src/events.ts.
  const rows = events.map((e) =>
    Object.fromEntries(
      Object.entries({ ...context, ...e }).filter(([, v]) => v !== undefined),
    ),
  );
  try {
    return { status: 200, body: { accepted: await store.saveEvents(rows) } };
  } catch (err) {
    if (["23503", "23514"].includes((err as { code?: string }).code ?? ""))
      return { status: 422, body: { error: "invalid_reference" } };
    throw err;
  }
}

export async function listVideos(store: Store, query: unknown): Promise<Reply> {
  const parsed = paging.safeParse(query);
  if (!parsed.success) return invalid(parsed.error);
  const { page, size } = parsed.data;
  return {
    status: 200,
    body: await store.publishedVideos(size, (page - 1) * size),
  };
}
