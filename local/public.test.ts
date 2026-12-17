import { test, expect } from "vitest";
import { createApp } from "./app.js";
import { sample } from "../src/sample.js";
test("public validation, privacy and receipt boundaries", async () => {
  const app = await createApp();
  try {
    const submit = (payload: object) =>
      app.inject({ method: "POST", url: "/api/applications", payload });
    for (const change of [
      { consent: false },
      { privacy_version: "old" },
      { works: [] },
      { accounts: [] },
      { unknown: "extra" },
    ]) {
      expect((await submit({ ...sample, ...change })).statusCode).toBe(422);
    }
    const ok = await submit(sample);
    expect(ok.json()).toEqual({ status: 201, request_id: sample.request_id });
    expect(ok.headers["cache-control"]).toBe("no-store");
    expect((await app.inject({ url: "/api/videos?size=101" })).statusCode).toBe(
      422,
    );
    expect(
      (await app.inject({ url: "/api/videos?page=1&size=3" })).json(),
    ).toEqual([]);
    const track = {
      visitor_id: crypto.randomUUID(),
      session_id: crypto.randomUUID(),
      consent: true,
    };
    const event = { event_id: crypto.randomUUID(), event_name: "page_view" };
    const post = (payload: object) =>
      app.inject({ method: "POST", url: "/api/events", payload });
    for (const invalid of [
      { ...event, email: sample.email },
      { ...event, event_name: "form_success" },
    ]) {
      expect((await post({ ...track, events: [invalid] })).statusCode).toBe(
        422,
      );
    }
    expect(
      (await post({ ...track, consent: false, events: [event] })).statusCode,
    ).toBe(422);
    expect(
      (await post({ ...track, events: Array(51).fill(event) })).statusCode,
    ).toBe(422);
    expect((await post({ ...track, events: [event] })).json()).toEqual({
      accepted: 1,
    });
  } finally {
    await app.close();
  }
}, 30000);
