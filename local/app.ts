import Fastify from "fastify";
import rateLimit from "@fastify/rate-limit";
import { PGlite } from "@electric-sql/pglite";
import { z } from "zod";
import { canReadApplications } from "../cloudbase/functions/applications.js";
import {
  analyticsReport,
  getApplication,
  listApplications,
  updateApplicationStatus,
  type Identity,
} from "../cloudbase/functions/admin.js";
import {
  listVideos,
  recordEvents,
  submitApplication,
} from "../cloudbase/functions/public.js";
import { videos } from "./videos.js";
import { migrate } from "./migrate.js";
import { sqlAdminStore, sqlStore } from "./store.js";

export const paging = {
  page: z.coerce.number().int().min(1).max(100000).default(1),
  size: z.coerce.number().int().min(1).max(100).default(20),
};
// Simulates server-side session verification; never deploy.
function localIdentity(user: unknown): Identity {
  if (typeof user !== "string") return { kind: "anonymous" };
  if (user === "expired") return { kind: "expired" };
  return { kind: "user", userId: user, expiresAtMs: Date.now() + 60000 };
}
export async function createApp(path?: string) {
  const db = new PGlite(path);
  await migrate(db);
  const store = sqlStore(db);
  const operator = (userId: string) => sqlAdminStore(db, userId);
  await db.exec(`CREATE TABLE IF NOT EXISTS local_media(path text primary key,mime text not null,body bytea not null);
INSERT INTO staff_roles VALUES ('operator','applications.read',true),('operator','applications.manage',true),
('reader','applications.read',true),('disabled','applications.read',false),('editor','videos.manage',true),('analyst','analytics.read',true)
ON CONFLICT DO NOTHING`);
  const app = Fastify({ bodyLimit: 65536 });
  app.addHook("onClose", async () => db.close());
  await app.register(rateLimit, { max: 120, timeWindow: "1 minute" });
  app.setErrorHandler((err: Error & { statusCode?: number }, _, res) => {
    if (err instanceof z.ZodError)
      return res
        .code(422)
        .send({ fields: err.issues.map((i) => i.path.join(".")) });
    if (["23514", "23503"].includes((err as { code?: string }).code ?? ""))
      return res.code(422).send({ error: "invalid_reference_or_state" });
    res.code(err.statusCode ?? 500).send({ error: "request_failed" });
  });
  app.addHook("onRequest", async (req, res) => {
    res.header("Cache-Control", "no-store");
    if (
      req.headers.origin ||
      !["localhost", "127.0.0.1"].includes(req.hostname)
    )
      return res.code(403).send();
    if (!req.routeOptions.url?.startsWith("/api/admin/")) return;
    // Shared with the cloud function, which authorizes these itself.
    if (
      (["GET", "PATCH"].includes(req.method) &&
        req.routeOptions.url.startsWith("/api/admin/applications")) ||
      req.routeOptions.url === "/api/admin/analytics"
    )
      return;
    const user = req.headers["x-local-user"];
    if (typeof user !== "string" || user === "expired")
      return res.code(401).send();
    const roles = (
      await db.query<{ role: string }>(
        "SELECT role FROM staff_roles WHERE user_id=$1 AND enabled",
        [user],
      )
    ).rows.map((r) => r.role);
    const section = req.routeOptions.url?.split("/")[3];
    const allowed =
      section === "applications"
        ? canReadApplications({
            enabled: true,
            expiresAtMs: Date.now() + 60000,
            roles,
          }) &&
          (req.method === "GET" || roles.includes("applications.manage"))
        : section === "videos" && roles.includes("videos.manage");
    if (!allowed) return res.code(403).send();
  });
  app.post(
    "/api/applications",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (req, res) => {
      const result = await submitApplication(store, req.body, "demo", (m) =>
        req.log.warn(m),
      );
      return res.code(result.status).send(result.body);
    },
  );
  app.post("/api/events", async (req, res) => {
    const result = await recordEvents(store, req.body);
    return res.code(result.status).send(result.body);
  });
  app.get("/api/videos", async (req, res) => {
    const result = await listVideos(store, req.query);
    return res.code(result.status).send(result.body);
  });
  app.get("/api/admin/applications", async (req, res) => {
    const identity = localIdentity(req.headers["x-local-user"]);
    const result = await listApplications(operator, identity, req.query);
    return res.code(result.status).send(result.body);
  });
  app.get("/api/admin/applications/:id", async (req, res) => {
    const identity = localIdentity(req.headers["x-local-user"]);
    const { id } = req.params as { id: string };
    const result = await getApplication(operator, identity, id);
    return res.code(result.status).send(result.body);
  });
  app.patch("/api/admin/applications/:id", async (req, res) => {
    const identity = localIdentity(req.headers["x-local-user"]);
    const { id } = req.params as { id: string };
    const result = await updateApplicationStatus(
      operator,
      identity,
      id,
      req.body,
    );
    return res.code(result.status).send(result.body);
  });
  app.get("/api/admin/analytics", async (req, res) => {
    const identity = localIdentity(req.headers["x-local-user"]);
    const result = await analyticsReport(operator, identity, req.query);
    return res.code(result.status).send(result.body);
  });
  videos(app, db);
  return app;
}
