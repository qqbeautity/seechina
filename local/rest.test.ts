import { expect, test } from "vitest";
import {
  GatewayError,
  restAdminStore,
  restStore,
} from "../cloudbase/functions/rest.js";
import { listVideos, recordEvents } from "../cloudbase/functions/public.js";
import { application } from "../src/application.js";
import { sample } from "../src/sample.js";

const base = "https://env-test.api.tcloudbasegateway.com/v1/rdb/rest/";
type Sent = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: unknown;
};
const storage = "https://env-test.api.tcloudbasegateway.com/v1/storages/";

function gateway(...replies: { status: number; body?: unknown }[]) {
  const sent: Sent[] = [];
  const f = (async (url: string, init: RequestInit) => {
    sent.push({
      url,
      method: init.method ?? "GET",
      headers: init.headers as Record<string, string>,
      body: typeof init.body === "string" ? JSON.parse(init.body) : init.body,
    });
    const { status, body } = replies.shift()!;
    return new Response(body === undefined ? null : JSON.stringify(body), {
      status,
    });
  }) as typeof fetch;
  return { f, sent };
}
const { request_id, privacy_version, ...form } = application.parse(sample);

test("new applications are posted with the API key", async () => {
  const { f, sent } = gateway({ status: 201 });
  expect(
    await restStore("env-test", "key", f).saveApplication({
      request_id,
      form,
      privacy_version,
    }),
  ).toEqual({ created: true, form, privacy_version });
  expect(sent).toEqual([
    {
      url: base + "applications",
      method: "POST",
      headers: expect.objectContaining({
        Authorization: "Bearer key",
        Prefer: "return=minimal",
        "Content-Type": "application/json",
      }),
      body: { request_id, form, privacy_version },
    },
  ]);
});

test("a repeated request returns the stored application", async () => {
  const stored = { form: { ...form, name: "Stored" }, privacy_version };
  const { f, sent } = gateway(
    { status: 409, body: { code: "DATABASE_23505" } },
    { status: 200, body: [stored] },
  );
  expect(
    await restStore("env-test", "key", f).saveApplication({
      request_id,
      form,
      privacy_version,
    }),
  ).toEqual({ created: false, ...stored });
  const lookup = new URL(sent[1].url);
  expect(lookup.searchParams.get("request_id")).toBe(`eq.${request_id}`);
  expect(lookup.searchParams.get("select")).toBe("form,privacy_version");

  const missing = gateway(
    { status: 409, body: { code: "DATABASE_23505" } },
    { status: 200, body: [] },
  );
  await expect(
    restStore("env-test", "key", missing.f).saveApplication({
      request_id,
      form,
      privacy_version,
    }),
  ).rejects.toBeInstanceOf(GatewayError);
});

test("event batches share one column set and report inserted rows", async () => {
  const { f, sent } = gateway({ status: 201, body: [{ event_id: "a" }] });
  const count = await restStore("env-test", "key", f).saveEvents([
    { event_id: "a", event_name: "page_view", page: "/" },
    { event_id: "b", event_name: "form_open" },
  ]);
  expect(count).toBe(1);
  expect(sent[0].url).toBe(base + "events?select=event_id");
  expect(sent[0].headers.Prefer).toBe(
    "return=representation,resolution=ignore-duplicates",
  );
  expect(sent[0].body).toEqual([
    { event_id: "a", event_name: "page_view", page: "/" },
    { event_id: "b", event_name: "form_open", page: null },
  ]);
});

test("database errors keep the SQLSTATE but never the response text", async () => {
  const { f } = gateway({
    status: 400,
    body: { code: "DATABASE_23503", message: `rejected ${sample.email}` },
  });
  const err = await restStore("env-test", "key", f)
    .saveEvents([{ event_id: "a" }])
    .catch((e: unknown) => e);
  expect(err).toMatchObject({ status: 400, code: "23503" });
  expect(JSON.stringify(err) + String(err)).not.toContain(sample.email);

  const bad = gateway({ status: 400, body: { code: "DATABASE_23503" } });
  expect(
    await recordEvents(restStore("env-test", "key", bad.f), {
      visitor_id: crypto.randomUUID(),
      session_id: crypto.randomUUID(),
      consent: true,
      events: [
        {
          event_id: crypto.randomUUID(),
          event_name: "video_start",
          video_id: crypto.randomUUID(),
          play_id: crypto.randomUUID(),
        },
      ],
    }),
  ).toEqual({ status: 422, body: { error: "invalid_reference" } });

  const gatewayCode = gateway({
    status: 404,
    body: { code: "DATABASE_PGRST205" },
  });
  expect(
    await restStore("env-test", "key", gatewayCode.f)
      .publishedVideos(1, 0)
      .catch((e: unknown) => e),
  ).toMatchObject({ status: 404, code: undefined });
});

test("published videos are paged in display order", async () => {
  const { f, sent } = gateway({ status: 200, body: [] });
  await restStore("env-test", "key", f).publishedVideos(20, 40);
  const url = new URL(sent[0].url);
  expect(url.pathname).toBe("/v1/rdb/rest/published_videos");
  expect(url.searchParams.get("order")).toBe("sort_order.asc,id.asc");
  expect(url.searchParams.get("limit")).toBe("20");
  expect(url.searchParams.get("offset")).toBe("40");
});

test("admin reads use the operator's own token and Shanghai boundaries", async () => {
  const { f, sent } = gateway(
    { status: 200, body: [{ role: "applications.read" }] },
    { status: 200, body: [] },
    { status: 401, body: { code: "INVALID_ACCESS_TOKEN" } },
  );
  const store = restAdminStore("env-test", "operator-token", f);
  expect(await store.ownRoles()).toEqual(["applications.read"]);
  await store.applications({
    from: "2026-12-01T00:00:00+08:00",
    until: "2026-12-02T00:00:00+08:00",
    status: "pending",
    limit: 20,
    offset: 0,
  });
  await expect(store.application(crypto.randomUUID())).rejects.toMatchObject({
    status: 401,
  });
  expect(
    sent.every((s) => s.headers.Authorization === "Bearer operator-token"),
  ).toBe(true);
  expect(new URL(sent[0].url).searchParams.get("enabled")).toBe("eq.true");
  const list = new URL(sent[1].url).searchParams;
  expect(list.getAll("submitted_at")).toEqual([
    "gte.2026-12-01T00:00:00+08:00",
    "lt.2026-12-02T00:00:00+08:00",
  ]);
  expect(list.get("status")).toBe("eq.pending");
  expect(list.get("order")).toBe("submitted_at.desc,id.asc");
});

test("status changes patch only the status, guarded by the last seen value", async () => {
  const id = crypto.randomUUID();
  const { f, sent } = gateway(
    { status: 200, body: [{ id }] },
    { status: 200, body: [] },
  );
  const store = restAdminStore("env-test", "operator-token", f);
  expect(await store.setStatus(id, "contacted", "pending")).toBe(true);
  expect(await store.setStatus(id, "archived")).toBe(false);
  expect(sent[0]).toMatchObject({
    method: "PATCH",
    headers: {
      Authorization: "Bearer operator-token",
      Prefer: "return=representation",
    },
    body: { status: "contacted" },
  });
  const guarded = new URL(sent[0].url).searchParams;
  expect(guarded.get("id")).toBe(`eq.${id}`);
  expect(guarded.get("status")).toBe("eq.pending");
  expect(new URL(sent[1].url).searchParams.has("status")).toBe(false);
});

test("history reads only application status changes, newest first", async () => {
  const id = crypto.randomUUID();
  const { f, sent } = gateway({ status: 200, body: [] });
  await restAdminStore("env-test", "operator-token", f).history(
    "application",
    id,
  );
  const url = new URL(sent[0].url);
  expect(url.pathname).toBe("/v1/rdb/rest/audit_logs");
  expect(url.searchParams.get("target_id")).toBe(`eq.${id}`);
  expect(url.searchParams.get("action")).toBe("like.application.*");
  expect(url.searchParams.get("order")).toBe("occurred_at.desc,id.desc");
});

test("video edits are guarded by version and skip deleted rows", async () => {
  const id = crypto.randomUUID();
  const { f, sent } = gateway(
    { status: 200, body: [] },
    { status: 201, body: [{ id }] },
    { status: 200, body: [] },
  );
  const store = restAdminStore("env-test", "operator-token", f);
  expect(await store.editVideo(id, 3, { title: "New" })).toBeUndefined();
  await store.addVideo({
    title: "T",
    author: "A",
    author_url: null,
    sort_order: 0,
  });
  await store.history("video", id);
  const edit = new URL(sent[0].url);
  expect(sent[0]).toMatchObject({ method: "PATCH", body: { title: "New" } });
  expect(edit.pathname).toBe("/v1/rdb/rest/videos");
  expect(edit.searchParams.get("id")).toBe(`eq.${id}`);
  expect(edit.searchParams.get("version")).toBe("eq.3");
  expect(edit.searchParams.get("status")).toBe("neq.deleted");
  expect(sent[1]).toMatchObject({
    method: "POST",
    headers: { Prefer: "return=representation" },
  });
  expect(new URL(sent[2].url).searchParams.get("action")).toBe("like.video.*");
});

test("uploads never overwrite and previews are short-lived signed links", async () => {
  const { f, sent } = gateway(
    { status: 200, body: { Key: "media/a.mp4" } },
    { status: 200, body: { signedURL: "/object/sign/media/a.mp4?token=t" } },
    { status: 200, body: { fullSignedURL: "https://cdn.example/a.mp4?t=1" } },
    { status: 404, body: { code: "STORAGE_OBJECT_NOT_FOUND" } },
    { status: 413, body: { code: "STORAGE_ENTITY_TOO_LARGE" } },
  );
  const store = restAdminStore("env-test", "operator-token", f);
  const file = new Blob(["x"], { type: "video/mp4" });
  await store.upload("a.mp4", file);
  expect(sent[0]).toMatchObject({
    url: storage + "object/media/a.mp4",
    method: "POST",
    headers: { Authorization: "Bearer operator-token", "x-upsert": "false" },
  });
  const form = sent[0].body as FormData;
  expect(form.get("cacheControl")).toBe("60");
  expect((form.get("") as Blob).type).toBe("video/mp4");

  expect(await store.previewUrl("a.mp4")).toBe(
    storage + "object/sign/media/a.mp4?token=t",
  );
  expect(sent[1]).toMatchObject({
    url: storage + "object/sign/media/a.mp4",
    body: { expiresIn: 3600 },
  });
  expect(await store.previewUrl("a.mp4")).toBe("https://cdn.example/a.mp4?t=1");
  expect(await store.previewUrl("gone.mp4")).toBeUndefined();
  await expect(store.upload("b.mp4", file)).rejects.toMatchObject({
    status: 413,
    code: undefined,
  });
});

test("visitors get one batch of short-lived links for published files", async () => {
  const { f, sent } = gateway({
    status: 200,
    body: [
      { path: "a.mp4", signedURL: "/object/sign/media/a.mp4?token=t" },
      { path: "b.png", fullSignedURL: "https://cdn.example/b.png?t=1" },
      {
        path: "c.png",
        signedURL: "/v1/storages/object/sign/media/c.png?token=t",
        error: null,
      },
      { path: "gone.vtt", error: "Object not found" },
    ],
  });
  const store = restStore("env-test", "key", f);
  expect(
    await store.mediaLinks(["a.mp4", "b.png", "c.png", "gone.vtt"]),
  ).toEqual({
    "a.mp4": storage + "object/sign/media/a.mp4?token=t",
    "b.png": "https://cdn.example/b.png?t=1",
    "c.png": storage + "object/sign/media/c.png?token=t",
  });
  expect(sent).toEqual([
    {
      url: storage + "object/sign/media",
      method: "POST",
      headers: expect.objectContaining({ Authorization: "Bearer key" }),
      body: {
        expiresIn: 3600,
        paths: ["a.mp4", "b.png", "c.png", "gone.vtt"],
      },
    },
  ]);
  expect(await store.mediaLinks([])).toEqual({});
  expect(sent).toHaveLength(1);
});

test("the public video list signs only the files of the rows it returns", async () => {
  const asked: string[][] = [];
  const store = {
    publishedVideos: async () => [
      {
        id: "1",
        media_path: "a.mp4",
        cover_path: "a.png",
        subtitle_path: null,
      },
      {
        id: "2",
        media_path: "b.mp4",
        cover_path: "b.png",
        subtitle_path: "b.vtt",
      },
    ],
    mediaLinks: async (names: string[]) => {
      asked.push(names);
      return { "a.mp4": "https://x/a.mp4", "b.vtt": "https://x/b.vtt" };
    },
  } as unknown as Parameters<typeof listVideos>[0];
  const reply = await listVideos(store, {});
  expect(asked).toEqual([["a.mp4", "a.png", "b.mp4", "b.png", "b.vtt"]]);
  expect(reply.body).toEqual([
    expect.objectContaining({
      id: "1",
      media_url: "https://x/a.mp4",
      cover_url: null,
      subtitle_url: null,
    }),
    expect.objectContaining({
      id: "2",
      media_url: null,
      cover_url: null,
      subtitle_url: "https://x/b.vtt",
    }),
  ]);
});

test("the analytics report is one call with the operator's own token", async () => {
  const body = { applications: 0, pv: 0, days: [] };
  const { f, sent } = gateway({ status: 200, body });
  expect(
    await restAdminStore("env-test", "operator-token", f).analytics(
      "2026-12-01T00:00:00+08:00",
      "2026-12-08T00:00:00+08:00",
    ),
  ).toEqual(body);
  expect(sent).toEqual([
    {
      url: base + "rpc/analytics_report",
      method: "POST",
      headers: expect.objectContaining({
        Authorization: "Bearer operator-token",
        "Content-Type": "application/json",
      }),
      body: {
        from_at: "2026-12-01T00:00:00+08:00",
        until_at: "2026-12-08T00:00:00+08:00",
      },
    },
  ]);
});
