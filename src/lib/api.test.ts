import { afterEach, expect, test, vi } from "vitest";
import { classify, fetchVideos, request, submitApplication } from "./api.js";
import { failureMessage, fieldError } from "./messages.js";
import { sample } from "../sample.js";
import { application } from "../application.js";

const valid = application.parse(sample);

const reply = (status: number, body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status }));
afterEach(() => vi.unstubAllGlobals());

test("status codes map to user-facing failures", () => {
  expect([422, 409, 429, 500, 503, 404].map(classify)).toEqual([
    "invalid",
    "conflict",
    "rate_limited",
    "unavailable",
    "unavailable",
    "unavailable",
  ]);
});

test("requests send JSON without credentials and classify network errors", async () => {
  const fetch = reply(201, { ok: 1 });
  vi.stubGlobal("fetch", fetch);
  expect(await request("/api/x", { method: "POST", body: { a: 1 } })).toEqual({
    ok: true,
    status: 201,
    data: { ok: 1 },
  });
  const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe("/api/x");
  expect(init).toMatchObject({ credentials: "omit", body: '{"a":1}' });
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
  expect(await request("/api/x")).toEqual({ ok: false, reason: "network" });
  const controller = new AbortController();
  controller.abort();
  expect(await request("/api/x", { signal: controller.signal })).toEqual({
    ok: false,
    reason: "aborted",
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("<html>", { status: 200 })),
  );
  expect(await request("/api/x")).toMatchObject({
    ok: false,
    reason: "unavailable",
  });
});

test("only a matching receipt counts as stored", async () => {
  vi.stubGlobal(
    "fetch",
    reply(200, { status: 200, request_id: sample.request_id }),
  );
  expect((await submitApplication(valid)).ok).toBe(true);
  vi.stubGlobal(
    "fetch",
    reply(200, { status: 200, request_id: crypto.randomUUID() }),
  );
  expect(await submitApplication(valid)).toMatchObject({
    ok: false,
    reason: "unavailable",
  });
  vi.stubGlobal("fetch", reply(409, {}));
  expect(await submitApplication(valid)).toMatchObject({
    ok: false,
    reason: "conflict",
  });
});

test("video lists must be arrays", async () => {
  vi.stubGlobal("fetch", reply(200, { rows: [] }));
  expect((await fetchVideos(1, 3)).ok).toBe(false);
  vi.stubGlobal("fetch", reply(200, []));
  expect(await fetchVideos(1, 3)).toEqual({ ok: true, status: 200, data: [] });
});

test("messages name the exact field and keep retry guidance", () => {
  expect(fieldError("accounts.1.followers")).toBe(
    "Account 2: enter followers as a whole number, 0 or more.",
  );
  expect(fieldError("works.2")).toContain("Portfolio link 3");
  expect(fieldError("works")).toBe("Add at least one portfolio link.");
  expect(fieldError("email")).toContain("valid email");
  expect(fieldError("unknown")).toBe("Check the highlighted field.");
  for (const reason of [
    "invalid",
    "conflict",
    "rate_limited",
    "unavailable",
    "network",
  ] as const)
    expect(failureMessage(reason)).toContain("retry");
  expect(failureMessage("network", false)).toContain("offline");
});
