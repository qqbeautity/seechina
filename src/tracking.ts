import { channelCode, type Batch, type Channel, type Event } from "./events.js";
import { sendEvents, type Result } from "./lib/api.js";

type Without<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type Metric = Without<Event, "event_id" | "page" | "page_view_id">;
type Send = (batch: Batch) => Promise<Result<unknown>>;

const params = [
  ["utm_source", "source_code"],
  ["utm_medium", "medium_code"],
  ["utm_campaign", "campaign_code"],
] as const;
export function readChannel(search: string): Channel {
  const query = new URLSearchParams(search);
  const result: Channel = {};
  for (const [param, key] of params) {
    const value = query.get(param)?.trim().toLowerCase();
    if (value && channelCode.safeParse(value).success) result[key] = value;
  }
  return result;
}

const MAX_BATCH = 50;
const MAX_QUEUE = 200;
const FLUSH_AT = 10;

export function startTracking({
  send = sendEvents as Send,
  search = globalThis.location?.search ?? "",
  delay = 2000,
}: { send?: Send; search?: string; delay?: number } = {}) {
  const identity = {
    consent: true as const,
    visitor_id: crypto.randomUUID(),
    session_id: crypto.randomUUID(),
  };
  const channel = readChannel(search);
  const page_view_id = crypto.randomUUID();
  const seen = new Set<string>();
  let queue: { event: Event; tries: number }[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const hidden = () => globalThis.document?.hidden === true;
  const page = () =>
    globalThis.location
      ? location.pathname === "/apply"
        ? "/apply"
        : "/"
      : undefined;

  function schedule() {
    timer ??= setTimeout(() => void flush(), delay);
  }
  async function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (stopped || !queue.length) return;
    const items = queue.splice(0, MAX_BATCH);
    const result = await send({
      ...identity,
      ...channel,
      events: items.map((i) => i.event),
    });
    if (stopped) return;
    // Retry once with the same event_id; the server deduplicates. 422 is final.
    if (!result.ok && result.reason !== "invalid") {
      const retry = items.filter((i) => ++i.tries < 2);
      queue = [...retry, ...queue].slice(-MAX_QUEUE);
    }
    if (queue.length) schedule();
  }
  function track(metric: Metric) {
    if (stopped) return;
    const key =
      metric.event_name === "form_submit"
        ? metric.request_id
        : metric.event_name === "video_impression"
          ? metric.video_id
          : undefined;
    if (key) {
      const tag = metric.event_name + key;
      if (seen.has(tag)) return;
      seen.add(tag);
    }
    const event = {
      ...metric,
      event_id: crypto.randomUUID(),
      page: page(),
      ...(metric.event_name === "video_impression" ? { page_view_id } : {}),
    } as Event;
    queue.push({ event, tries: 0 });
    if (queue.length > MAX_QUEUE) queue.shift();
    if (queue.length >= FLUSH_AT || hidden()) void flush();
    else schedule();
  }
  const onHidden = () => {
    if (hidden()) void flush();
  };
  const onPageHide = () => void flush();
  globalThis.document?.addEventListener("visibilitychange", onHidden);
  globalThis.addEventListener?.("pagehide", onPageHide);
  function stop() {
    stopped = true;
    queue = [];
    clearTimeout(timer);
    globalThis.document?.removeEventListener("visibilitychange", onHidden);
    globalThis.removeEventListener?.("pagehide", onPageHide);
  }
  return { identity, track, flush, stop };
}
export type Tracker = ReturnType<typeof startTracking>;
