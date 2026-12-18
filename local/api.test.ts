import { test, expect } from "vitest";
import { createApp } from "./app.js";
import { sample } from "../src/sample.js";
import { randomUUID as uuid } from "node:crypto";
test("local recruitment, publishing and consent funnel", async () => {
  const app = await createApp();
  try {
    const user = (name: string) => ({ "x-local-user": name });
    const editor = user("editor"),
      operator = user("operator");
    const admin = "/api/admin/applications",
      apply = "/api/applications",
      videos = "/api/admin/videos";
    // Shanghai dates around now, so the events below fall inside.
    const day = (offset: number) =>
      new Date(Date.now() + 8 * 3600_000 + offset * 86_400_000)
        .toISOString()
        .slice(0, 10);
    const report = async () =>
      (
        await app.inject({
          url: `/api/admin/analytics?from=${day(-1)}&until=${day(1)}`,
          headers: user("analyst"),
        })
      ).json();
    expect((await report()).success_rate).toBeNull();
    for (const who of ["", "expired", "editor", "disabled"]) {
      expect(
        (await app.inject({ url: admin, headers: who ? user(who) : {} }))
          .statusCode,
      ).toBe(!who || who === "expired" ? 401 : 403);
    }
    const draft = await app.inject({
      method: "POST",
      url: videos,
      headers: editor,
      payload: { title: "Example", author: "Demo" },
    });
    expect(draft.statusCode).toBe(200);
    const video_id = draft.json().id;
    const list = async () => (await app.inject({ url: "/api/videos" })).json();
    expect(await list()).toEqual([]);
    const upload = async (mime: string, body: Buffer) =>
      (
        await app.inject({
          method: "POST",
          url: videos + "/media",
          headers: { ...editor, "content-type": mime },
          payload: body,
        })
      ).json().path;
    const media_path = await upload("video/mp4", Buffer.from("0000ftypisom"));
    const cover_path = await upload(
      "image/png",
      Buffer.from("89504e470d0a1a0a", "hex"),
    );
    const modify = (payload: object) =>
      app.inject({
        method: "PATCH",
        url: videos + "/" + video_id,
        headers: editor,
        payload,
      });
    expect(
      (await modify({ media_path, cover_path, status: "published" }))
        .statusCode,
    ).toBe(200);
    expect((await modify({ media_path: uuid() })).statusCode).toBe(422);
    expect((await list())[0].media_path).toBe(media_path);
    const analytics = { visitor_id: uuid(), session_id: uuid(), consent: true };
    const play_id = uuid();
    const events = [
      { event_name: "page_view" },
      { event_name: "page_view" },
      { event_name: "video_start", video_id, play_id },
      { event_name: "video_start", video_id, play_id: uuid() },
      { event_name: "video_complete", video_id, play_id },
      { event_name: "join_click", entry: "hero" },
      { event_name: "form_open" },
      { event_name: "form_submit", request_id: sample.request_id },
    ].map((e) => ({ ...e, event_id: uuid() }));
    const send = () =>
      app.inject({
        method: "POST",
        url: "/api/events",
        payload: { ...analytics, events },
      });
    expect((await send()).json().accepted).toBe(8);
    expect((await send()).json().accepted).toBe(0);
    const submit = (payload: object) =>
      app.inject({ method: "POST", url: apply, payload });
    const results = await Promise.all([
      submit({ ...sample, analytics }),
      submit({ ...sample, analytics }),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 201]);
    expect((await submit({ ...sample, name: "Changed" })).statusCode).toBe(409);
    expect((await submit({ ...sample, request_id: uuid() })).statusCode).toBe(
      201,
    );
    expect(await report()).toMatchObject({
      applications: 2,
      pv: 2,
      uv: 1,
      starts: 2,
      completion_rate: 0.5,
      clicks: 1,
      opens: 1,
      submits: 1,
      successes: 1,
      success_rate: 1,
    });
    const first = (
      await app.inject({ url: admin, headers: operator })
    ).json()[0];
    expect(first.email).toBe("***@example.org");
    const url = admin + "/" + first.id;
    expect(
      (
        await app.inject({
          method: "PATCH",
          url,
          headers: user("reader"),
          payload: { status: "contacted" },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url,
          headers: operator,
          payload: { status: "contacted" },
        })
      ).statusCode,
    ).toBe(200);
    expect((await app.inject({ url, headers: operator })).json().status).toBe(
      "contacted",
    );
    await modify({ status: "offline" });
    expect(await list()).toEqual([]);
  } finally {
    await app.close();
  }
}, 30000);
