import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { readChannel, startTracking } from "./tracking.js";
import { batch, type Batch } from "./events.js";
import type { Result } from "./lib/api.js";

const ok: Result<unknown> = { ok: true, status: 200, data: {} };
const down: Result<unknown> = { ok: false, reason: "network" };
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(results: Result<unknown>[] = [], search = "") {
  const sent: Batch[] = [];
  const send = vi.fn(async (b: Batch) => {
    sent.push(structuredClone(b));
    return results.shift() ?? ok;
  });
  return { sent, tracker: startTracking({ send, search, delay: 2000 }) };
}

test("channel codes are normalised and invalid values dropped", () => {
  expect(
    readChannel(
      "?utm_source=Instagram&utm_medium=bio%20link&utm_campaign=cny-2027&email=a@b.c",
    ),
  ).toEqual({ source_code: "instagram", campaign_code: "cny-2027" });
});

test("events are batched, validated and carry the channel", async () => {
  const { sent, tracker } = setup([], "?utm_source=tiktok");
  tracker.track({ event_name: "page_view" });
  tracker.track({ event_name: "join_click", entry: "hero" });
  expect(sent).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(2000);
  expect(sent).toHaveLength(1);
  expect(batch.safeParse(sent[0]).success).toBe(true);
  expect(sent[0]).toMatchObject({ source_code: "tiktok", consent: true });
  expect(sent[0].events.map((e) => e.event_name)).toEqual([
    "page_view",
    "join_click",
  ]);
  for (let i = 0; i < 10; i++) tracker.track({ event_name: "form_open" });
  await vi.advanceTimersByTimeAsync(0);
  expect(sent).toHaveLength(2);
});

test("a failed batch is retried once with the same event ids", async () => {
  const { sent, tracker } = setup([down, down, down]);
  tracker.track({ event_name: "page_view" });
  await vi.advanceTimersByTimeAsync(2000);
  await vi.advanceTimersByTimeAsync(2000);
  await vi.advanceTimersByTimeAsync(10000);
  expect(sent).toHaveLength(2);
  expect(sent[1].events[0].event_id).toBe(sent[0].events[0].event_id);
});

test("submit and impression are deduplicated; stop discards unsent events", async () => {
  const { sent, tracker } = setup();
  const request_id = crypto.randomUUID(),
    video_id = crypto.randomUUID();
  tracker.track({ event_name: "form_submit", request_id });
  tracker.track({ event_name: "form_submit", request_id });
  tracker.track({ event_name: "video_impression", video_id });
  tracker.track({ event_name: "video_impression", video_id });
  await tracker.flush();
  expect(sent[0].events).toHaveLength(2);
  expect(sent[0].events[1]).toHaveProperty("page_view_id");
  tracker.track({ event_name: "form_open" });
  tracker.stop();
  tracker.track({ event_name: "form_open" });
  await vi.advanceTimersByTimeAsync(5000);
  expect(sent).toHaveLength(1);
});
