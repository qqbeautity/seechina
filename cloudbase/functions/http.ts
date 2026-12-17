import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { listVideos, recordEvents, submitApplication } from "./public.js";
import type { Reply } from "./reply.js";
import type { Store } from "./store.js";
import type { ServerConfig } from "./config.js";

const LIMIT = 65536;
const routes = [
  "POST /api/applications",
  "POST /api/events",
  "GET /api/videos",
];
const TOO_LARGE = Symbol();
const INVALID = Symbol();
type Log = (entry: Record<string, unknown>) => void;

async function readJson(req: IncomingMessage) {
  if (Number(req.headers["content-length"]) > LIMIT) return TOO_LARGE;
  const chunks: Buffer[] = [];
  let size = 0;
  // Keep draining after the limit so the response can still be written.
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size <= LIMIT) chunks.push(chunk);
  }
  if (size > LIMIT) return TOO_LARGE;
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    return INVALID;
  }
}

// Logs carry a reference, route and status only, never request bodies.
export function createHandler(
  store: Store,
  config: Pick<ServerConfig, "origins" | "privacyVersion">,
  log: Log = (entry) => console.error(JSON.stringify(entry)),
) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    const ref = randomUUID();
    const url = new URL(req.url ?? "/", "http://function.invalid");
    const origin = req.headers.origin;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Request-Ref": ref,
    };
    const reply = (
      status: number,
      body?: unknown,
      extra: Record<string, string> = {},
    ) => {
      res
        .writeHead(status, { ...headers, ...extra })
        .end(body === undefined ? undefined : JSON.stringify(body));
      if (status >= 500)
        log({ ref, method: req.method, path: url.pathname, status });
    };
    if (origin !== undefined) {
      if (!config.origins.includes(origin))
        return reply(403, { error: "origin_not_allowed" });
      headers["Access-Control-Allow-Origin"] = origin;
      headers["Vary"] = "Origin";
    }
    if (req.method === "OPTIONS") {
      if (!origin || !routes.some((r) => r.endsWith(" " + url.pathname)))
        return reply(404, { error: "not_found" });
      return reply(204, undefined, {
        "Access-Control-Allow-Methods": "GET, POST",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Max-Age": "600",
      });
    }
    if (!routes.includes(`${req.method} ${url.pathname}`))
      return reply(404, { error: "not_found" });
    try {
      let result: Reply;
      if (req.method === "GET") {
        result = await listVideos(store, Object.fromEntries(url.searchParams));
        if (result.status === 200)
          headers["Cache-Control"] = "public, max-age=30";
      } else {
        if (
          !/^application\/json(;\s*charset=utf-8)?$/i.test(
            req.headers["content-type"] ?? "",
          )
        )
          return reply(415, { error: "unsupported_media_type" });
        const body = await readJson(req);
        if (body === TOO_LARGE)
          return reply(413, { error: "payload_too_large" });
        if (body === INVALID) return reply(400, { error: "invalid_json" });
        result =
          url.pathname === "/api/events"
            ? await recordEvents(store, body)
            : await submitApplication(store, body, config.privacyVersion, () =>
                log({ ref, warning: "analytics_unavailable" }),
              );
      }
      return reply(result.status, result.body);
    } catch (err) {
      log({
        ref,
        path: url.pathname,
        code: (err as { code?: string }).code ?? "unknown",
      });
      return reply(500, { error: "request_failed", ref });
    }
  };
}
