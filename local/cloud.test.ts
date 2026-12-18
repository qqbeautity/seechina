import { expect, test } from "vitest";
import { createServer, request, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { migrate } from "./migrate.js";
import { createHandler } from "../cloudbase/functions/http.js";
import { serverConfig } from "../cloudbase/functions/config.js";
import type { Store } from "../cloudbase/functions/store.js";
import { sqlStore } from "./store.js";
import { sample } from "../src/sample.js";

const origin = "https://seechina.example";
type Reply = { status: number; headers: IncomingHttpHeaders; json: unknown };
type Call = { body?: unknown; headers?: Record<string, string | undefined> };

async function serve(store: Store, log: Record<string, unknown>[] = []) {
  const server = createServer(
    createHandler(store, { origins: [origin], privacyVersion: "demo" }, (e) =>
      log.push(e),
    ),
  );
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  const call = (
    method: string,
    path: string,
    { body, headers = {} }: Call = {},
  ) =>
    new Promise<Reply>((resolve, reject) => {
      const all: Record<string, string | undefined> = {
        origin,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      };
      const req = request(
        {
          host: "127.0.0.1",
          port,
          method,
          path,
          headers: Object.fromEntries(
            Object.entries(all).filter(([, v]) => v !== undefined),
          ),
        },
        (res) => {
          let data = "";
          res.setEncoding("utf8");
          res.on("data", (c) => (data += c));
          res.on("end", () =>
            resolve({
              status: res.statusCode!,
              headers: res.headers,
              json: data ? JSON.parse(data) : undefined,
            }),
          );
        },
      );
      req.on("error", reject);
      req.end(
        body === undefined
          ? undefined
          : typeof body === "string"
            ? body
            : JSON.stringify(body),
      );
    });
  return { call, close: () => new Promise((r) => server.close(r)) };
}

test("public HTTP function: receipts, CORS, limits and privacy-safe errors", async () => {
  const db = new PGlite();
  await migrate(db);
  const { call, close } = await serve(sqlStore(db));
  try {
    const first = await call("POST", "/api/applications", { body: sample });
    expect(first.status).toBe(201);
    expect(first.json).toEqual({ status: 201, request_id: sample.request_id });
    expect(first.headers).toMatchObject({
      "access-control-allow-origin": origin,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    expect(first.headers["x-request-ref"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(
      (await call("POST", "/api/applications", { body: sample })).status,
    ).toBe(200);
    expect(
      (
        await call("POST", "/api/applications", {
          body: { ...sample, name: "Changed" },
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await call("POST", "/api/applications", {
          body: { ...sample, privacy_version: "old" },
        })
      ).status,
    ).toBe(422);

    const analytics = {
      consent: true,
      visitor_id: crypto.randomUUID(),
      session_id: crypto.randomUUID(),
    };
    const request_id = crypto.randomUUID();
    expect(
      (
        await call("POST", "/api/applications", {
          body: { ...sample, request_id, analytics },
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await db.query(
          "SELECT 1 FROM events WHERE event_name='form_success' AND request_id=$1",
          [request_id],
        )
      ).rows,
    ).toHaveLength(1);

    const event = {
      event_id: crypto.randomUUID(),
      event_name: "page_view",
      page: "/",
    };
    const events = await call("POST", "/api/events", {
      body: { ...analytics, source_code: "instagram", events: [event] },
    });
    expect(events.json).toEqual({ accepted: 1 });
    expect(
      (
        await db.query<{ source_code: string }>(
          "SELECT source_code FROM events WHERE event_id=$1",
          [event.event_id],
        )
      ).rows[0].source_code,
    ).toBe("instagram");
    for (const bad of [
      { ...event, event_id: crypto.randomUUID(), event_name: "form_success" },
      {
        event_id: crypto.randomUUID(),
        event_name: "video_start",
        video_id: crypto.randomUUID(),
        play_id: crypto.randomUUID(),
      },
    ])
      expect(
        (
          await call("POST", "/api/events", {
            body: { ...analytics, events: [bad] },
          })
        ).status,
      ).toBe(422);
    expect(
      (
        await call("POST", "/api/events", {
          body: { ...analytics, source_code: "Bad Code", events: [event] },
        })
      ).status,
    ).toBe(422);

    await db.query(
      `INSERT INTO videos(title,author,media_path,cover_path,status,view_count,view_source,sort_order)
VALUES('Draft','A','m0','c0','draft',NULL,NULL,0),('Live','B','m1','c1','published',1234,'YouTube',1)`,
    );
    const list = await call("GET", "/api/videos?page=1&size=3", {
      headers: { origin: undefined },
    });
    expect(list.headers["cache-control"]).toBe("public, max-age=30");
    expect(list.json).toEqual([
      expect.objectContaining({
        title: "Live",
        view_count: 1234,
        view_source: "YouTube",
        media_url: "/api/videos/media/m1",
        cover_url: "/api/videos/media/c1",
        subtitle_url: null,
      }),
    ]);
    expect(list.json).not.toEqual([
      expect.objectContaining({ status: expect.anything() }),
    ]);
    expect((await call("GET", "/api/videos?size=101")).status).toBe(422);

    expect(
      (
        await call("GET", "/api/videos", {
          headers: { origin: "https://evil.example" },
        })
      ).status,
    ).toBe(403);
    const preflight = await call("OPTIONS", "/api/applications");
    expect(preflight.status).toBe(204);
    expect(preflight.headers["access-control-allow-methods"]).toBe("GET, POST");
    expect(
      (
        await call("POST", "/api/applications", {
          body: "{}",
          headers: { "content-type": "text/plain" },
        })
      ).status,
    ).toBe(415);
    expect(
      (await call("POST", "/api/applications", { body: "{oops" })).status,
    ).toBe(400);
    expect(
      (await call("POST", "/api/events", { body: "x".repeat(70000) })).status,
    ).toBe(413);
    expect((await call("GET", "/api/admin/applications")).status).toBe(404);
    expect((await call("DELETE", "/api/applications")).status).toBe(404);
  } finally {
    await close();
    await db.close();
  }
}, 30000);

test("unexpected failures return a reference without logging personal data", async () => {
  const fail = async () => {
    throw Object.assign(Error("connection refused"), { code: "ECONNREFUSED" });
  };
  const log: Record<string, unknown>[] = [];
  const { call, close } = await serve(
    {
      saveApplication: fail,
      saveEvents: fail,
      publishedVideos: fail,
      mediaLinks: fail,
    },
    log,
  );
  try {
    const res = await call("POST", "/api/applications", { body: sample });
    expect(res.status).toBe(500);
    const { ref } = res.json as { ref: string };
    expect(res.headers["x-request-ref"]).toBe(ref);
    expect(log.some((e) => e.ref === ref && e.code === "ECONNREFUSED")).toBe(
      true,
    );
    expect(JSON.stringify(log)).not.toContain(sample.email);
  } finally {
    await close();
  }
});

test("repeated form events for one request are skipped, not rejected", async () => {
  const db = new PGlite();
  await migrate(db);
  const store = sqlStore(db);
  const base = {
    event_name: "form_submit",
    visitor_id: crypto.randomUUID(),
    session_id: crypto.randomUUID(),
    request_id: crypto.randomUUID(),
  };
  const first = { ...base, event_id: crypto.randomUUID() };
  expect(await store.saveEvents([first])).toBe(1);
  expect(await store.saveEvents([first])).toBe(0);
  expect(
    await store.saveEvents([
      { ...base, event_id: crypto.randomUUID() },
      {
        event_id: crypto.randomUUID(),
        event_name: "page_view",
        visitor_id: base.visitor_id,
        session_id: base.session_id,
        page: "/",
      },
    ]),
  ).toBe(1);
  await db.close();
}, 30000);

test("gateway roles reach only what each caller needs", async () => {
  const db = new PGlite();
  await migrate(db);
  const as = (role: string, sql: string) =>
    db.transaction(async (t) => {
      await t.query(`SET LOCAL ROLE ${role}`);
      return t.query(sql);
    });
  // service_role is the public HTTP function's API Key.
  for (const sql of [
    "SELECT * FROM events",
    "UPDATE events SET page='/'",
    "DELETE FROM events",
    "UPDATE applications SET status='archived'",
    "DELETE FROM applications",
    "SELECT * FROM videos",
    "SELECT * FROM staff_roles",
    "SELECT * FROM audit_logs",
  ])
    await expect(as("service_role", sql), sql).rejects.toThrow(
      /permission denied/,
    );
  expect(
    (await as("service_role", "SELECT * FROM published_videos")).rows,
  ).toEqual([]);
  // anon is the browser-safe Publishable Key.
  for (const sql of [
    "SELECT * FROM applications",
    "INSERT INTO applications(request_id,form,privacy_version) VALUES(gen_random_uuid(),'{}','demo')",
    "SELECT * FROM published_videos",
    "SELECT * FROM videos",
    "INSERT INTO events(event_id,event_name,visitor_id,session_id) VALUES(gen_random_uuid(),'page_view',gen_random_uuid(),gen_random_uuid())",
    "SELECT * FROM staff_roles",
    "SELECT * FROM audit_logs",
  ])
    await expect(as("anon", sql), sql).rejects.toThrow(/permission denied/);
  await db.close();
}, 30000);

test("local migration runner upgrades older stores and is idempotent", async () => {
  const db = new PGlite();
  const core = await readFile(
    new URL(
      "../cloudbase/migrations/20261216171000_seechina_core.sql",
      import.meta.url,
    ),
    "utf8",
  );
  await db.exec(core);
  await migrate(db);
  await migrate(db);
  expect(
    (
      await db.query<{ name: string }>(
        "SELECT name FROM public.local_migrations ORDER BY name",
      )
    ).rows.map((r) => r.name),
  ).toEqual([
    "20261216171000_seechina_core.sql",
    "20261217060000_gateway_access.sql",
    "20261217090000_application_follow_up.sql",
    "20261217120000_video_management.sql",
    "20261217140000_private_media.sql",
    "20261218090000_analytics_report.sql",
  ]);
  expect(
    (await db.query("SELECT 1 FROM pg_namespace WHERE nspname='seechina'"))
      .rows,
  ).toHaveLength(0);
  await db.close();
}, 30000);

test("stores built from removed migrations ask for a reset", async () => {
  const db = new PGlite();
  await migrate(db);
  await db.query("INSERT INTO public.local_migrations(name) VALUES($1)", [
    "20261216200000_public_access.sql",
  ]);
  await expect(migrate(db)).rejects.toThrow(/delete \.seechina-local/);
  await db.close();
}, 30000);

test("server config names missing variables without echoing values", () => {
  const secret = "s3cret-api-key";
  expect(() => serverConfig({})).toThrow(
    "CLOUDBASE_ENV_ID, CLOUDBASE_APIKEY, ALLOWED_ORIGINS, PRIVACY_VERSION",
  );
  expect(() =>
    serverConfig({
      CLOUDBASE_ENV_ID: "env-test",
      CLOUDBASE_APIKEY: secret,
      ALLOWED_ORIGINS: "http://insecure.example",
      PRIVACY_VERSION: "v1",
    }),
  ).toThrow(/^Missing or invalid server config: ALLOWED_ORIGINS$/);
  expect(
    serverConfig({
      CLOUDBASE_ENV_ID: "env-test",
      CLOUDBASE_APIKEY: secret,
      ALLOWED_ORIGINS: `${origin}, https://www.seechina.example`,
      PRIVACY_VERSION: "v1",
    }),
  ).toEqual({
    envId: "env-test",
    apiKey: secret,
    origins: [origin, "https://www.seechina.example"],
    privacyVersion: "v1",
    port: 9000,
  });
});
