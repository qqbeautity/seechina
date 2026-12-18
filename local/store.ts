import {
  applicationColumns,
  historyColumns,
  managedVideoColumns,
  mediaBucket,
  videoColumns,
  type AdminStore,
  type ApplicationRow,
  type HistoryRow,
  type Report,
  type Row,
  type Store,
  type Stored,
  type VideoChanges,
  type VideoRow,
} from "../cloudbase/functions/store.js";

const editable: (keyof VideoChanges)[] = [
  "title",
  "author",
  "author_url",
  "sort_order",
  "media_path",
  "cover_path",
  "subtitle_path",
  "status",
];

export type Sql = {
  query<T = Row>(
    text: string,
    params?: unknown[],
  ): Promise<{ rows: T[]; affectedRows?: number }>;
};
export type Db = Sql & {
  transaction<T>(fn: (t: Sql) => Promise<T>): Promise<T>;
};

// Local stand-in for the CloudBase gateway: each call runs as the role its
// credential maps to, so grants and RLS are exercised as in the cloud.
function as<T>(
  db: Db,
  role: "service_role" | "authenticated",
  fn: (t: Sql) => Promise<T>,
  uid?: string,
) {
  return db.transaction(async (t) => {
    await t.query(`SET LOCAL ROLE ${role}`);
    if (uid !== undefined)
      await t.query("SELECT set_config('request.jwt.claim.sub',$1,true)", [
        uid,
      ]);
    return fn(t);
  });
}

export function sqlStore(db: Db): Store {
  const run = <T>(fn: (t: Sql) => Promise<T>) => as(db, "service_role", fn);
  return {
    async saveApplication(row) {
      try {
        await run((t) =>
          t.query(
            "INSERT INTO applications(request_id,form,privacy_version) VALUES($1,$2,$3)",
            [row.request_id, JSON.stringify(row.form), row.privacy_version],
          ),
        );
        return {
          created: true,
          form: row.form,
          privacy_version: row.privacy_version,
        };
      } catch (err) {
        if ((err as { code?: string }).code !== "23505") throw err;
        const existing = (
          await run((t) =>
            t.query<{ form: Stored; privacy_version: string }>(
              "SELECT form,privacy_version FROM applications WHERE request_id=$1",
              [row.request_id],
            ),
          )
        ).rows[0];
        if (!existing) throw err;
        return { created: false, ...existing };
      }
    },
    async saveEvents(rows) {
      if (!rows.length) return 0;
      // Keys come only from the strict schemas in src/events.ts.
      const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))].join(",");
      const inserted = await run((t) =>
        t.query(
          `INSERT INTO events(${cols}) SELECT ${cols} FROM json_populate_recordset(null::events,$1)
ON CONFLICT (event_id) DO NOTHING RETURNING event_id`,
          [JSON.stringify(rows)],
        ),
      );
      return inserted.rows.length;
    },
    async publishedVideos(limit, offset) {
      const cols = videoColumns.replace(
        "view_count",
        "view_count::float8 AS view_count",
      );
      return (
        await run((t) =>
          t.query(
            `SELECT ${cols} FROM published_videos ORDER BY sort_order,id LIMIT $1 OFFSET $2`,
            [limit, offset],
          ),
        )
      ).rows;
    },
    // The local server streams media itself, without expiring links.
    async mediaLinks(names) {
      return Object.fromEntries(
        names.map((n) => [n, `/api/videos/media/${encodeURIComponent(n)}`]),
      );
    },
  };
}

export function sqlAdminStore(db: Db, userId: string): AdminStore {
  const run = <T>(fn: (t: Sql) => Promise<T>) =>
    as(db, "authenticated", fn, userId);
  return {
    async ownRoles() {
      return (
        await run((t) =>
          t.query<{ role: string }>(
            "SELECT role FROM staff_roles WHERE enabled",
          ),
        )
      ).rows.map((r) => r.role);
    },
    async applications({ from, until, status, limit, offset }) {
      return (
        await run((t) =>
          t.query<ApplicationRow>(
            `SELECT ${applicationColumns} FROM applications
WHERE submitted_at >= $1::timestamptz AND submitted_at < $2::timestamptz
  AND ($3::text IS NULL OR status=$3)
ORDER BY submitted_at DESC,id LIMIT $4 OFFSET $5`,
            [from, until, status ?? null, limit, offset],
          ),
        )
      ).rows;
    },
    async application(id) {
      return (
        await run((t) =>
          t.query<ApplicationRow>(
            `SELECT ${applicationColumns} FROM applications WHERE id=$1`,
            [id],
          ),
        )
      ).rows[0];
    },
    async setStatus(id, to, from) {
      const changed = await run((t) =>
        t.query(
          "UPDATE applications SET status=$1 WHERE id=$2 AND ($3::text IS NULL OR status=$3) RETURNING id",
          [to, id, from ?? null],
        ),
      );
      return changed.rows.length > 0;
    },
    async history(kind, id) {
      return (
        await run((t) =>
          t.query<HistoryRow>(
            `SELECT ${historyColumns} FROM audit_logs
WHERE target_id=$1 AND action LIKE $2
ORDER BY occurred_at DESC,id DESC LIMIT 100`,
            [id, `${kind}.%`],
          ),
        )
      ).rows;
    },
    async videos(limit, offset) {
      return (
        await run((t) =>
          t.query<VideoRow>(
            `SELECT ${managedVideoColumns} FROM videos WHERE status<>'deleted'
ORDER BY sort_order,id LIMIT $1 OFFSET $2`,
            [limit, offset],
          ),
        )
      ).rows;
    },
    async video(id) {
      return (
        await run((t) =>
          t.query<VideoRow>(
            `SELECT ${managedVideoColumns} FROM videos WHERE id=$1 AND status<>'deleted'`,
            [id],
          ),
        )
      ).rows[0];
    },
    async addVideo({ title, author, author_url, sort_order }) {
      return (
        await run((t) =>
          t.query<VideoRow>(
            `INSERT INTO videos(title,author,author_url,sort_order) VALUES($1,$2,$3,$4)
RETURNING ${managedVideoColumns}`,
            [title, author, author_url, sort_order],
          ),
        )
      ).rows[0];
    },
    async editVideo(id, version, changes) {
      const keys = editable.filter((k) => k in changes);
      return (
        await run((t) =>
          t.query<VideoRow>(
            `UPDATE videos SET ${keys.map((k, i) => `${k}=$${i + 3}`).join(",")}
WHERE id=$1 AND version=$2 AND status<>'deleted' RETURNING ${managedVideoColumns}`,
            [id, version, ...keys.map((k) => changes[k])],
          ),
        )
      ).rows[0];
    },
    // Records the object as the storage API would; the bytes are not kept.
    async upload(name, file) {
      await run((t) =>
        t.query(
          "INSERT INTO storage.objects(bucket_id,name,owner_id,metadata) VALUES($1,$2,auth.uid(),$3)",
          [
            mediaBucket,
            name,
            JSON.stringify({ mimetype: file.type, size: file.size }),
          ],
        ),
      );
    },
    async previewUrl(name) {
      const found = await run((t) =>
        t.query(
          "SELECT 1 FROM storage.objects WHERE bucket_id=$1 AND name=$2",
          [mediaBucket, name],
        ),
      );
      return found.rows.length
        ? `/local-media/${encodeURIComponent(name)}`
        : undefined;
    },
    async analytics(from, until) {
      return (
        await run((t) =>
          t.query<{ report: Report }>(
            "SELECT analytics_report($1,$2) AS report",
            [from, until],
          ),
        )
      ).rows[0].report;
    },
  };
}
