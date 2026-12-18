import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { randomUUID as uuid } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { migrate } from "./migrate.js";
import { sqlAdminStore, sqlStore } from "./store.js";
import {
  analyticsReport,
  attachVideoFile,
  createVideo,
  getApplication,
  getVideo,
  listApplications,
  listManagedVideos,
  updateApplicationStatus,
  updateVideo,
  type Identity,
} from "../cloudbase/functions/admin.js";
import type { Reply } from "../cloudbase/functions/reply.js";
import { GatewayError } from "../cloudbase/functions/rest.js";
import type { AdminStore, VideoRow } from "../cloudbase/functions/store.js";
import { sample } from "../src/sample.js";

const db = new PGlite();
const connect = (userId: string) => sqlAdminStore(db, userId);
const user = (userId: string, expiresAtMs = Date.now() + 60000): Identity => ({
  kind: "user",
  userId,
  expiresAtMs,
});
const reader = user("reader");
const form = Object.fromEntries(
  Object.entries(sample).filter(
    ([k]) => k !== "request_id" && k !== "privacy_version",
  ),
);
const ids = { early: uuid(), late: uuid() };

beforeAll(async () => {
  await migrate(db);
  await db.exec(`INSERT INTO staff_roles VALUES
('reader','applications.read',true),('editor','videos.manage',true),('disabled','applications.read',false),
('manager','applications.read',true),('manager','applications.manage',true),('manage-only','applications.manage',true),
('disabled-editor','videos.manage',false),('analyst','analytics.read',true),('disabled-analyst','analytics.read',false)`);
  await db.query(
    `INSERT INTO applications(id,request_id,form,privacy_version,status,submitted_at) VALUES
($1,gen_random_uuid(),$3,'demo','pending','2026-12-01T02:00:00Z'),
($2,gen_random_uuid(),$4,'demo','contacted','2026-12-02T02:00:00Z')`,
    [
      ids.early,
      ids.late,
      JSON.stringify(form),
      JSON.stringify({ ...form, name: "Later", email: "later@example.net" }),
    ],
  );
}, 30000);

afterAll(() => db.close());

describe("who may read applications", () => {
  const denied: [string, Identity, number, string][] = [
    ["no session", { kind: "anonymous" }, 401, "unauthenticated"],
    ["expired session", { kind: "expired" }, 401, "session_expired"],
    [
      "session past expiry",
      user("reader", Date.now() - 1),
      401,
      "session_expired",
    ],
    ["logged-in non-staff", user("visitor"), 403, "forbidden"],
    ["staff without applications.read", user("editor"), 403, "forbidden"],
    ["disabled staff", user("disabled"), 403, "forbidden"],
  ];

  test.each(denied)(
    "%s is refused list and detail",
    async (_, identity, status, error) => {
      for (const reply of [
        await listApplications(connect, identity, {}),
        await getApplication(connect, identity, ids.early),
      ]) {
        expect(reply).toEqual({ status, body: { error } });
      }
    },
  );

  test("refusal happens before input is validated", async () => {
    expect(
      (await getApplication(connect, { kind: "anonymous" }, "not-a-uuid"))
        .status,
    ).toBe(401);
  });

  test("a token the gateway rejects counts as an expired session", async () => {
    const rejected = () => {
      throw new GatewayError(401);
    };
    const store = () =>
      new Proxy({}, { get: () => rejected }) as unknown as AdminStore;
    expect(await listApplications(store, reader, {})).toEqual({
      status: 401,
      body: { error: "session_expired" },
    });
  });
});

describe("authorized reader", () => {
  test("lists newest first with masked emails only", async () => {
    const reply = await listApplications(connect, reader, {});
    expect(reply.status).toBe(200);
    const rows = reply.body as {
      id: string;
      name: string;
      email: string;
      status: string;
    }[];
    expect(rows.map((r) => [r.id, r.name, r.email, r.status])).toEqual([
      [ids.late, "Later", "***@example.net", "contacted"],
      [ids.early, "Example", "***@example.org", "pending"],
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/demo@|later@/);
  });

  test("filters by status, Shanghai date range and page", async () => {
    const list = async (query: object) =>
      (
        (await listApplications(connect, reader, query)).body as {
          id: string;
        }[]
      ).map((r) => r.id);
    expect(await list({ status: "pending" })).toEqual([ids.early]);
    expect(await list({ from: "2026-12-02" })).toEqual([ids.late]);
    expect(await list({ until: "2026-12-02" })).toEqual([ids.early]);
    expect(await list({ page: "2", size: "1" })).toEqual([ids.early]);
    expect(await list({ page: "3", size: "1" })).toEqual([]);
  });

  test("rejects invalid or unknown query parameters", async () => {
    for (const query of [
      { size: "101" },
      { page: "0" },
      { status: "deleted" },
      { from: "12/01" },
      { email: "x" },
    ])
      expect(
        (await listApplications(connect, reader, query)).status,
        JSON.stringify(query),
      ).toBe(422);
  });

  test("reads one application in full", async () => {
    const reply = await getApplication(connect, reader, ids.early);
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({
      id: ids.early,
      status: "pending",
      form: { email: "demo@example.org" },
      history: [],
      can_manage: false,
    });
  });

  test("returns 404 for a missing id and 422 for a malformed one", async () => {
    expect(await getApplication(connect, reader, uuid())).toEqual({
      status: 404,
      body: { error: "not_found" },
    });
    expect((await getApplication(connect, reader, "not-a-uuid")).status).toBe(
      422,
    );
  });
});

describe("following up applications", () => {
  const manager = user("manager");
  const change = (identity: Identity, body: unknown, id: string = ids.early) =>
    updateApplicationStatus(connect, identity, id, body);

  test("only enabled managers who can also read may change status", async () => {
    const body = { status: "archived", from: "pending" };
    expect(await change({ kind: "anonymous" }, body)).toEqual({
      status: 401,
      body: { error: "unauthenticated" },
    });
    for (const uid of ["reader", "manage-only", "editor", "visitor"])
      expect(await change(user(uid), body), uid).toEqual({
        status: 403,
        body: { error: "forbidden" },
      });
    expect(
      (
        (await getApplication(connect, reader, ids.early)).body as {
          status: string;
        }
      ).status,
    ).toBe("pending");
  });

  test("a change is saved and recorded with who made it", async () => {
    expect(
      await change(manager, { status: "contacted", from: "pending" }),
    ).toEqual({ status: 200, body: { id: ids.early, status: "contacted" } });
    const reply = await getApplication(connect, manager, ids.early);
    expect(reply.body).toMatchObject({
      status: "contacted",
      can_manage: true,
      history: [{ actor_id: "manager", action: "application.contacted" }],
    });
  });

  test("a stale change is refused instead of overwriting", async () => {
    expect(
      await change(manager, { status: "archived", from: "pending" }),
    ).toEqual({
      status: 409,
      body: { error: "conflict", status: "contacted" },
    });
    const history = (
      (await getApplication(connect, reader, ids.early)).body as {
        history: unknown[];
      }
    ).history;
    expect(history).toHaveLength(1);
  });

  test("rejects bad ids, bad bodies and missing applications", async () => {
    expect((await change(manager, { status: "archived" }, "nope")).status).toBe(
      422,
    );
    for (const body of [
      { status: "deleted" },
      { status: "archived", form: {} },
      { from: "pending" },
      null,
    ])
      expect((await change(manager, body)).status, JSON.stringify(body)).toBe(
        422,
      );
    expect(await change(manager, { status: "archived" }, uuid())).toEqual({
      status: 404,
      body: { error: "not_found" },
    });
  });
});

describe("the database itself limits operators", () => {
  const as = (uid: string, sql: string) =>
    db.transaction(async (t) => {
      await t.query("SET LOCAL ROLE authenticated");
      await t.query("SELECT set_config('request.jwt.claim.sub',$1,true)", [
        uid,
      ]);
      return t.query(sql);
    });

  test("only enabled applications.read holders see applications", async () => {
    const count = "SELECT count(*)::int AS n FROM applications";
    expect((await as("reader", count)).rows).toEqual([{ n: 2 }]);
    for (const uid of ["editor", "disabled", "visitor"])
      expect((await as(uid, count)).rows, uid).toEqual([{ n: 0 }]);
  });

  test("operators see only their own staff roles", async () => {
    expect(
      (await as("reader", "SELECT user_id FROM staff_roles")).rows,
    ).toEqual([{ user_id: "reader" }]);
  });

  test("operators cannot change anything or read other tables", async () => {
    for (const sql of [
      "UPDATE applications SET form='{}'",
      "DELETE FROM applications",
      "INSERT INTO applications(request_id,form,privacy_version) VALUES(gen_random_uuid(),'{}','demo')",
      "INSERT INTO staff_roles VALUES ('visitor','applications.read',true)",
      "UPDATE staff_roles SET enabled=true",
      "INSERT INTO audit_logs(actor_id,action,target_id) VALUES('x','application.pending','y')",
      "UPDATE audit_logs SET actor_id='x'",
      "DELETE FROM audit_logs",
      "SELECT * FROM events",
      "SELECT * FROM published_videos",
    ])
      await expect(as("reader", sql), sql).rejects.toThrow(/permission denied/);
    await expect(
      as("reader", "INSERT INTO videos(title,author) VALUES('x','y')"),
    ).rejects.toThrow(/row-level security/);
    for (const sql of ["SELECT * FROM videos", "SELECT * FROM storage.objects"])
      expect((await as("reader", sql)).rows, sql).toEqual([]);
  });

  test("only managers change status, and the database logs each change", async () => {
    const update = (uid: string) =>
      as(
        uid,
        `UPDATE applications SET status='archived' WHERE id='${ids.late}' RETURNING id`,
      );
    for (const uid of ["reader", "manage-only", "visitor"])
      expect((await update(uid)).rows, uid).toEqual([]);
    expect((await update("manager")).rows).toEqual([{ id: ids.late }]);
    const logged = `SELECT actor_id,action FROM audit_logs WHERE target_id='${ids.late}'`;
    expect((await as("reader", logged)).rows).toEqual([
      { actor_id: "manager", action: "application.archived" },
    ]);
    expect((await as("editor", logged)).rows).toEqual([]);
  });
});

const bytes = (...parts: (number[] | string)[]) =>
  new Blob([
    new Uint8Array(
      parts.flatMap((p) =>
        typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p,
      ),
    ),
  ]);
const mp4 = bytes([0, 0, 0, 0x18], "ftypisom", [0, 0, 0, 0]);
const png = bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const vtt = bytes("WEBVTT\n\n00:00.000 --> 00:01.000\nHi\n");
const fresh =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.\w+$/;
const run = (role: string, uid: string | undefined, sql: string) =>
  db.transaction(async (t) => {
    await t.query(`SET LOCAL ROLE ${role}`);
    if (uid)
      await t.query("SELECT set_config('request.jwt.claim.sub',$1,true)", [
        uid,
      ]);
    return t.query<Record<string, unknown>>(sql);
  });

describe("managing videos", () => {
  const editor = user("editor");
  const row = (reply: Reply) => reply.body as VideoRow;
  let id = "";
  const current = async () => row(await getVideo(connect, editor, id));
  const attach = async (kind: string, file: Blob, version?: number) =>
    attachVideoFile(
      connect,
      editor,
      id,
      { kind, version: version ?? (await current()).version },
      file,
    );
  const change = async (body: object) =>
    updateVideo(connect, editor, id, {
      version: (await current()).version,
      ...body,
    });

  test("only enabled video managers get in", async () => {
    const body = { title: "T", author: "A" };
    for (const [identity, status] of [
      [{ kind: "anonymous" }, 401],
      [user("reader"), 403],
      [user("manager"), 403],
      [user("disabled-editor"), 403],
      [user("visitor"), 403],
    ] as [Identity, number][]) {
      expect((await listManagedVideos(connect, identity, {})).status).toBe(
        status,
      );
      expect((await createVideo(connect, identity, body)).status).toBe(status);
    }
  });

  test("new videos start as drafts without files and are logged", async () => {
    const reply = await createVideo(connect, editor, {
      title: " Fiction Trip ",
      author: "Ada",
      author_url: "https://example.org/ada",
      sort_order: 2,
    });
    expect(reply.status).toBe(201);
    id = row(reply).id;
    expect(row(reply)).toMatchObject({
      title: "Fiction Trip",
      status: "draft",
      version: 1,
      media_path: null,
      cover_path: null,
    });
    expect((await getVideo(connect, editor, id)).body).toMatchObject({
      previews: { media: null, cover: null, subtitle: null },
      history: [{ actor_id: "editor", action: "video.created" }],
    });
    const list = (await listManagedVideos(connect, editor, {})).body;
    expect(list).toEqual([expect.objectContaining({ id })]);
  });

  test("rejects bad video input", async () => {
    for (const body of [
      { title: "", author: "A" },
      { title: "T", author: "A", author_url: "http://example.org" },
      { title: "T", author: "A", status: "published" },
      { title: "T", author: "A", view_count: 5 },
    ])
      expect(
        (await createVideo(connect, editor, body)).status,
        JSON.stringify(body),
      ).toBe(422);
    expect((await change({})).status).toBe(422);
    expect((await change({ status: "draft" })).status).toBe(422);
    expect((await getVideo(connect, editor, "nope")).status).toBe(422);
    expect((await getVideo(connect, editor, uuid())).status).toBe(404);
  });

  test("publishing needs a video file and a cover", async () => {
    expect(await change({ status: "published" })).toEqual({
      status: 422,
      body: { error: "missing_files" },
    });
  });

  test("files are checked by content and stored under fresh names", async () => {
    expect((await attach("media", png)).body).toEqual({ error: "file_type" });
    expect((await attach("cover", mp4)).body).toEqual({ error: "file_type" });
    expect((await attach("subtitle", new Blob([""]))).body).toEqual({
      error: "file_size",
    });
    const huge = {
      size: 200 * 1024 * 1024 + 1,
      slice: () => mp4,
    } as unknown as Blob;
    expect((await attach("media", huge)).body).toEqual({ error: "file_size" });

    for (const [kind, file] of [
      ["media", mp4],
      ["cover", png],
      ["subtitle", vtt],
    ] as const)
      expect((await attach(kind, file)).status, kind).toBe(200);
    const video = await getVideo(connect, editor, id);
    expect(row(video)).toMatchObject({
      version: 4,
      media_path: expect.stringMatching(/\.mp4$/),
      cover_path: expect.stringMatching(/\.png$/),
      subtitle_path: expect.stringMatching(/\.vtt$/),
    });
    expect(row(video).media_path).toMatch(fresh);
    expect(video.body).toMatchObject({
      previews: {
        media: expect.stringContaining(row(video).media_path!),
        cover: expect.any(String),
        subtitle: expect.any(String),
      },
    });
  });

  test("a stale version is refused instead of overwriting", async () => {
    const before = await current();
    expect(
      await updateVideo(connect, editor, id, { version: 1, title: "Old" }),
    ).toEqual({
      status: 409,
      body: { error: "conflict", version: before.version, status: "draft" },
    });
    expect((await attach("media", mp4, 1)).status).toBe(409);
    expect(await current()).toEqual(before);
  });

  test("publish, replace and take down, each logged", async () => {
    expect((await change({ status: "published" })).status).toBe(200);
    const old = (await current()).media_path!;
    expect((await attach("media", mp4)).status).toBe(200);
    const replaced = (await current()).media_path!;
    expect(replaced).not.toBe(old);
    const visible = async () =>
      (await run("anon", undefined, "SELECT name FROM storage.objects")).rows
        .map((r) => r.name)
        .sort();
    const live = await current();
    expect(await visible()).toEqual(
      [live.media_path, live.cover_path, live.subtitle_path].sort(),
    );
    expect(
      (
        await run(
          "service_role",
          undefined,
          `SELECT 1 FROM storage.objects WHERE name='${old}'`,
        )
      ).rows,
    ).toHaveLength(1);
    expect(
      (await change({ title: "Renamed", sort_order: 1, author_url: null }))
        .status,
    ).toBe(200);
    expect((await change({ status: "offline" })).status).toBe(200);
    expect(await visible()).toEqual([]);
    const history = (
      (await getVideo(connect, editor, id)).body as {
        history: { action: string }[];
      }
    ).history.map((h) => h.action);
    expect(history).toEqual([
      "video.offline",
      "video.edited",
      "video.files",
      "video.published",
      "video.files",
      "video.files",
      "video.files",
      "video.created",
    ]);
  });

  test("deleted videos disappear and can no longer change", async () => {
    expect((await change({ status: "deleted" })).status).toBe(200);
    expect((await getVideo(connect, editor, id)).status).toBe(404);
    expect((await listManagedVideos(connect, editor, {})).body).toEqual([]);
    expect(
      (await updateVideo(connect, editor, id, { version: 99, title: "X" }))
        .status,
    ).toBe(404);
    expect(
      (
        await run(
          "authenticated",
          "editor",
          `UPDATE videos SET status='offline' WHERE id='${id}' RETURNING id`,
        )
      ).rows,
    ).toEqual([]);
  });
});

describe("the database itself limits video managers", () => {
  const name = () => `${uuid()}.mp4`;
  const upload = (uid: string, object: string) =>
    run(
      "authenticated",
      uid,
      `INSERT INTO storage.objects(bucket_id,name,metadata) VALUES('media','${object}','{"mimetype":"video/mp4"}')`,
    );
  let video = "";

  beforeAll(async () => {
    video = (
      await run(
        "authenticated",
        "editor",
        "INSERT INTO videos(title,author) VALUES('Limits','A') RETURNING id",
      )
    ).rows[0].id as string;
  });

  test("only managers upload, and only under fresh names", async () => {
    await expect(upload("editor", name())).resolves.toBeDefined();
    for (const bad of ["../x.mp4", "cover.png", `${uuid()}.exe`, `${uuid()}`])
      await expect(upload("editor", bad), bad).rejects.toThrow(
        /row-level security/,
      );
    for (const uid of ["reader", "disabled-editor", "visitor"])
      await expect(upload(uid, name()), uid).rejects.toThrow(
        /row-level security/,
      );
    await expect(
      run(
        "anon",
        undefined,
        `INSERT INTO storage.objects(bucket_id,name) VALUES('media','${name()}')`,
      ),
    ).rejects.toThrow(/row-level security/);
  });

  test("uploaded files cannot be overwritten or removed", async () => {
    const object = name();
    await upload("editor", object);
    await expect(upload("editor", object)).rejects.toThrow(/duplicate key/);
    for (const sql of [
      `UPDATE storage.objects SET metadata='{}' WHERE name='${object}' RETURNING id`,
      `DELETE FROM storage.objects WHERE name='${object}' RETURNING id`,
    ])
      expect((await run("authenticated", "editor", sql)).rows, sql).toEqual([]);
  });

  test("a video points only at uploaded files of the matching type", async () => {
    const set = (column: string, value: string) =>
      run(
        "authenticated",
        "editor",
        `UPDATE videos SET ${column}='${value}' WHERE id='${video}'`,
      );
    const mp4File = name();
    await upload("editor", mp4File);
    await expect(set("media_path", name())).rejects.toThrow(
      /row-level security/,
    );
    await expect(set("cover_path", mp4File)).rejects.toThrow(
      /row-level security/,
    );
    await expect(set("media_path", mp4File)).resolves.toBeDefined();
  });

  test("view counts, versions and other people's history are out of reach", async () => {
    for (const sql of [
      `UPDATE videos SET view_count=1, view_source='x' WHERE id='${video}'`,
      `UPDATE videos SET version=1 WHERE id='${video}'`,
      "INSERT INTO audit_logs(actor_id,action,target_id) VALUES('x','video.created','y')",
    ])
      await expect(run("authenticated", "editor", sql), sql).rejects.toThrow(
        /permission denied/,
      );
    const actions = (
      await run("authenticated", "editor", "SELECT action FROM audit_logs")
    ).rows.map((r) => String(r.action));
    expect(actions.length).toBeGreaterThan(0);
    expect(actions.every((a) => a.startsWith("video."))).toBe(true);
  });
});

describe("analytics report", () => {
  const analyst = user("analyst");
  const report = (query: object, identity: Identity = analyst) =>
    analyticsReport(connect, identity, query);
  const range = { from: "2026-12-01", until: "2026-12-03" };

  // The fixed acceptance sample: one consenting visitor views twice, plays
  // twice and finishes once, clicks Join Us, opens the form and submits once,
  // retrying the same request after a timeout. A second applicant declined
  // analytics, so only the two stored applications show them.
  beforeAll(async () => {
    const video = (
      await db.query<{ id: string }>(
        "INSERT INTO videos(title,author,status) VALUES('Stats','A','deleted') RETURNING id",
      )
    ).rows[0].id;
    const visitor = { visitor_id: uuid(), session_id: uuid() };
    const at = { ...visitor, occurred_at: "2026-12-02T03:00:00Z" };
    const play = uuid();
    const request_id = uuid();
    const store = sqlStore(db);
    await store.saveEvents(
      [
        { event_name: "page_view" },
        { event_name: "page_view" },
        { event_name: "video_start", video_id: video, play_id: play },
        {
          event_name: "video_watch",
          video_id: video,
          play_id: play,
          watched_seconds: 12.5,
        },
        { event_name: "video_complete", video_id: video, play_id: play },
        { event_name: "video_start", video_id: video, play_id: uuid() },
        { event_name: "join_click", entry: "hero" },
        { event_name: "form_open" },
        { event_name: "form_submit", request_id },
        { event_name: "form_success", request_id },
      ].map((e) => ({ ...at, ...e, event_id: uuid() })),
    );
    await store.saveEvents([
      { ...at, event_id: uuid(), event_name: "form_submit", request_id },
    ]);
    // 00:30 on 3 December in Shanghai, so outside the range above.
    await store.saveEvents([
      {
        visitor_id: uuid(),
        session_id: uuid(),
        occurred_at: "2026-12-02T16:30:00Z",
        event_id: uuid(),
        event_name: "page_view",
      },
    ]);
  });

  test("only enabled analytics readers get in", async () => {
    for (const [identity, status] of [
      [{ kind: "anonymous" }, 401],
      [user("analyst", Date.now() - 1), 401],
      [user("disabled-analyst"), 403],
      [user("reader"), 403],
      [user("editor"), 403],
      [user("visitor"), 403],
    ] as [Identity, number][])
      expect((await report(range, identity)).status).toBe(status);
  });

  test("matches the acceptance sample, with every applicant counted apart", async () => {
    const reply = await report(range);
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({
      applications: 2,
      pv: 2,
      uv: 1,
      impressions: 0,
      starts: 2,
      completed: 1,
      completion_rate: 0.5,
      seconds: 12.5,
      clicks: 1,
      nav: 0,
      hero: 1,
      footer: 0,
      opens: 1,
      submits: 1,
      successes: 1,
      success_rate: 1,
      days: [
        {
          day: "2026-12-01",
          pv: 0,
          uv: 0,
          starts: 0,
          clicks: 0,
          submits: 0,
          applications: 1,
        },
        {
          day: "2026-12-02",
          pv: 2,
          uv: 1,
          starts: 2,
          clicks: 1,
          submits: 1,
          applications: 1,
        },
      ],
    });
  });

  test("days follow Shanghai midnight and empty ranges have no rates", async () => {
    expect(
      (await report({ from: "2026-12-03", until: "2026-12-04" })).body,
    ).toMatchObject({
      pv: 1,
      uv: 1,
      applications: 0,
      completion_rate: null,
      success_rate: null,
      days: [{ day: "2026-12-03", pv: 1 }],
    });
    expect(
      (await report({ from: "2025-01-01", until: "2025-01-02" })).body,
    ).toMatchObject({ pv: 0, applications: 0, days: [{ pv: 0 }] });
  });

  test("rejects missing, reversed, too long or unknown ranges", async () => {
    for (const query of [
      {},
      { from: "2026-12-01" },
      { from: "2026-12-03", until: "2026-12-03" },
      { from: "2026-12-03", until: "2026-12-01" },
      { from: "2025-01-01", until: "2026-01-03" },
      { from: "12/01", until: "2026-12-03" },
      { ...range, video: "x" },
    ])
      expect((await report(query)).status, JSON.stringify(query)).toBe(422);
    expect(
      (await report({ from: "2025-01-01", until: "2026-01-02" })).status,
    ).toBe(200);
  });

  test("the database gives out totals only, and only to analytics readers", async () => {
    const call = "SELECT analytics_report('2026-12-01','2026-12-03') AS r";
    expect((await run("authenticated", "analyst", call)).rows).toHaveLength(1);
    for (const uid of ["reader", "disabled-analyst", "visitor"])
      await expect(run("authenticated", uid, call), uid).rejects.toThrow(
        /analytics.read required/,
      );
    await expect(
      run(
        "authenticated",
        "analyst",
        "SELECT analytics_report('2025-01-01','2026-12-03')",
      ),
    ).rejects.toThrow(/invalid range/);
    for (const role of ["anon", "service_role"])
      await expect(run(role, undefined, call), role).rejects.toThrow(
        /permission denied/,
      );
    for (const sql of ["SELECT * FROM events", "SELECT count(*) FROM events"])
      await expect(run("authenticated", "analyst", sql), sql).rejects.toThrow(
        /permission denied/,
      );
    expect(
      (await run("authenticated", "analyst", "SELECT * FROM applications"))
        .rows,
    ).toEqual([]);
  });
});
