import type { FastifyInstance } from "fastify";
import type { PGlite } from "@electric-sql/pglite";
import { z } from "zod";
import { dates, windowSQL } from "./app.js";
export function events(app: FastifyInstance, db: PGlite) {
  app.get("/api/admin/analytics", async (req) => {
    const { from, until } = z.strictObject(dates).parse(req.query);
    const range = `${windowSQL} AND occurred_at < $2::date::timestamp AT TIME ZONE 'Asia/Shanghai'`;
    const row = (
      await db.query<Record<string, number>>(
        `WITH sample AS (SELECT * FROM events WHERE occurred_at ${range})
SELECT
(SELECT count(*)::int FROM applications WHERE submitted_at ${range.replace("occurred_at", "submitted_at")}) AS applications,
count(*) FILTER(WHERE event_name='page_view')::int AS pv,
count(DISTINCT visitor_id) FILTER(WHERE event_name='page_view')::int AS uv,
count(DISTINCT (page_view_id,video_id)) FILTER(WHERE event_name='video_impression')::int AS impressions,
count(DISTINCT play_id) FILTER(WHERE event_name='video_start')::int AS starts,
count(DISTINCT play_id) FILTER(WHERE event_name='video_start' AND play_id IN (SELECT play_id FROM sample WHERE event_name='video_complete'))::int AS completed,
coalesce(sum(watched_seconds),0)::float8 AS seconds,
count(entry)::int AS clicks,
count(*) FILTER(WHERE entry='hero')::int AS hero,
count(*) FILTER(WHERE entry='footer')::int AS footer,
count(*) FILTER(WHERE entry='nav')::int AS nav,
count(*) FILTER(WHERE event_name='form_open')::int AS opens,
count(*) FILTER(WHERE event_name='form_submit')::int AS submits,
count(*) FILTER(WHERE event_name='form_submit' AND request_id IN (SELECT request_id FROM events WHERE event_name='form_success'))::int AS successes
FROM sample`,
        [from, until],
      )
    ).rows[0];
    return {
      ...row,
      completion_rate: row.starts ? row.completed / row.starts : null,
      success_rate: row.submits ? row.successes / row.submits : null,
    };
  });
}
