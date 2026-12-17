import { z } from "zod";
import { submit } from "./applications.js";
import type { Application } from "../../src/application.js";
import { batch, tracking } from "../../src/events.js";

export type Sql = {
  query<T = Record<string, unknown>>(
    text: string,
    params?: unknown[],
  ): Promise<{ rows: T[]; affectedRows?: number }>;
};
export type Db = Sql & {
  transaction<T>(fn: (t: Sql) => Promise<T>): Promise<T>;
};
export type Reply = { status: number; body: unknown };

export const paging = z.strictObject({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  size: z.coerce.number().int().min(1).max(100).default(20),
});
const invalid = (e: z.ZodError): Reply => ({
  status: 422,
  body: { fields: e.issues.map((i) => i.path.join(".")) },
});

// Every public query runs as the least-privilege role, even on an admin connection.
function asPublic<T>(db: Db, fn: (t: Sql) => Promise<T>) {
  return db.transaction(async (t) => {
    await t.query("SET LOCAL ROLE seechina_public");
    return fn(t);
  });
}

type Stored = Omit<Application, "request_id" | "privacy_version">;
export async function submitApplication(
  db: Db,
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
    (data) =>
      asPublic(db, async (t) => {
        const { request_id, privacy_version, ...form } = data;
        const row = (
          await t.query<{
            created: boolean;
            form: Stored;
            privacy_version: string;
          }>(
            "SELECT created, form, privacy_version FROM seechina.submit_application($1,$2,$3)",
            [request_id, JSON.stringify(form), privacy_version],
          )
        ).rows[0];
        return {
          created: row.created,
          original: {
            ...row.form,
            request_id,
            privacy_version: row.privacy_version,
          },
        };
      }),
    privacyVersion,
  );
  // Analytics failures must never undo or hide a stored application.
  if (result.status === 201 && analytics)
    await asPublic(db, (t) =>
      t.query(
        `INSERT INTO seechina.events(event_id,event_name,visitor_id,session_id,request_id)
VALUES(gen_random_uuid(),'form_success',$1,$2,$3) ON CONFLICT DO NOTHING`,
        [analytics.visitor_id, analytics.session_id, result.request_id],
      ),
    ).catch(() => warn("analytics unavailable"));
  return { status: result.status, body: result };
}

export async function recordEvents(db: Db, body: unknown): Promise<Reply> {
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
  try {
    const accepted = await asPublic(db, async (t) => {
      let count = 0;
      for (const e of events) {
        const row: Record<string, unknown> = { ...context, ...e };
        // Keys come only from the strict schemas in src/events.ts.
        const keys = Object.keys(row).filter((k) => row[k] !== undefined);
        count +=
          (
            await t.query(
              `INSERT INTO seechina.events(${keys.join(",")}) VALUES(${keys.map((_, i) => `$${i + 1}`).join(",")}) ON CONFLICT DO NOTHING`,
              keys.map((k) => row[k]),
            )
          ).affectedRows ?? 0;
      }
      return count;
    });
    return { status: 200, body: { accepted } };
  } catch (err) {
    if (["23503", "23514"].includes((err as { code?: string }).code ?? ""))
      return { status: 422, body: { error: "invalid_reference" } };
    throw err;
  }
}

export async function listVideos(db: Db, query: unknown): Promise<Reply> {
  const parsed = paging.safeParse(query);
  if (!parsed.success) return invalid(parsed.error);
  const { page, size } = parsed.data;
  const rows = await asPublic(db, (t) =>
    t.query(
      `SELECT id,title,author,author_url,cover_path,media_path,subtitle_path,view_count::float8 AS view_count,view_source,sort_order
FROM seechina.public_videos ORDER BY sort_order,id LIMIT $1 OFFSET $2`,
      [size, (page - 1) * size],
    ),
  );
  return { status: 200, body: rows.rows };
}
