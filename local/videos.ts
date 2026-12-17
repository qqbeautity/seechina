import type { FastifyInstance } from "fastify";
import type { PGlite } from "@electric-sql/pglite";
import { z } from "zod";
import { paging } from "./app.js";
const text = z.string().trim().min(1).max(200);
const fields = z.strictObject({
  title: text,
  author: text,
  sort_order: z.int32().default(0),
  author_url: z.url().startsWith("https://").optional(),
});
const patch = fields.partial().extend({
  status: z.enum(["published", "offline"]).optional(),
  media_path: z.uuid().optional(),
  cover_path: z.uuid().optional(),
  subtitle_path: z.uuid().optional(),
});
const idOf = (params: unknown) => z.object({ id: z.uuid() }).parse(params).id;
export function videos(app: FastifyInstance, db: PGlite) {
  const path = "/api/admin/videos";
  app.addContentTypeParser(
    ["video/mp4", "image/jpeg", "image/png", "text/vtt"],
    { parseAs: "buffer" },
    (_, body, done) => done(null, body),
  );
  app.post(
    path + "/media",
    { bodyLimit: 16 * 1024 * 1024 },
    async (req, res) => {
      const b = req.body,
        mime = req.headers["content-type"];
      if (!Buffer.isBuffer(b) || b.length < 8) return res.code(422).send();
      const valid =
        mime === "video/mp4"
          ? b.toString("ascii", 4, 8) === "ftyp"
          : mime === "image/png"
            ? b.toString("hex", 0, 8) === "89504e470d0a1a0a"
            : mime === "image/jpeg"
              ? b.toString("hex", 0, 3) === "ffd8ff"
              : mime === "text/vtt" && b.toString("utf8", 0, 6) === "WEBVTT";
      if (!valid) return res.code(422).send();
      const key = crypto.randomUUID();
      await db.query("INSERT INTO local_media VALUES($1,$2,$3)", [
        key,
        mime,
        b,
      ]);
      return { path: key };
    },
  );
  for (const prefix of [path, "/api/videos"]) {
    app.get(prefix + "/media/:id", async (req, res) => {
      const row = (
        await db.query<{ mime: string; body: Uint8Array }>(
          `SELECT mime,body FROM local_media WHERE path=$1 AND ($2 OR EXISTS (SELECT 1 FROM videos WHERE status='published' AND path IN(media_path,cover_path,subtitle_path)))`,
          [idOf(req.params), prefix === path],
        )
      ).rows[0];
      if (!row) return res.code(404).send();
      return res.type(row.mime).send(Buffer.from(row.body));
    });
  }
  // The public list lives in cloudbase/functions/public.ts.
  app.get(path, async (req) => {
    const { size, page } = z.strictObject(paging).parse(req.query);
    return (
      await db.query(
        `SELECT id,title,author,author_url,media_path,cover_path,subtitle_path,sort_order,version,status,view_count,view_source FROM videos WHERE status!='deleted' ORDER BY sort_order,id LIMIT $1 OFFSET $2`,
        [size, (page - 1) * size],
      )
    ).rows;
  });
  app.post(path, async (req) => {
    const v = fields.parse(req.body);
    return (
      await db.query(
        "INSERT INTO videos(title,author,author_url,sort_order) VALUES($1,$2,$3,$4) RETURNING *",
        [v.title, v.author, v.author_url ?? null, v.sort_order],
      )
    ).rows[0];
  });
  app.patch(path + "/:id", async (req, res) => {
    const v = patch.parse(req.body);
    const entries = Object.entries(v);
    if (!entries.length) return res.code(422).send();
    for (const [key, value] of entries) {
      if (!key.endsWith("_path")) continue;
      const expected =
        key === "media_path"
          ? "video/mp4"
          : key === "cover_path"
            ? "image/%"
            : "text/vtt";
      if (
        !(
          await db.query(
            "SELECT 1 FROM local_media WHERE path=$1 AND mime LIKE $2",
            [value, expected],
          )
        ).rows.length
      )
        return res.code(422).send();
    }
    const row = (
      await db.query(
        `UPDATE videos SET ${entries.map(([k], i) => `${k}=$${i + 2}`).join(",")},version=version+1 WHERE id=$1 AND status!='deleted' RETURNING *`,
        [idOf(req.params), ...Object.values(v)],
      )
    ).rows[0];
    return row ?? res.code(404).send();
  });
  app.delete(path + "/:id", async (req, res) => {
    z.strictObject({ confirm: z.literal(true) }).parse(req.body);
    const row = (
      await db.query(
        "UPDATE videos SET status='deleted',version=version+1 WHERE id=$1 AND status!='deleted' RETURNING id",
        [idOf(req.params)],
      )
    ).rows[0];
    return row ?? res.code(404).send();
  });
}
