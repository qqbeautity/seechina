import type { Application } from "../application.js";
import type { Batch } from "../events.js";
import { config } from "./config.js";

export type Failure =
  | "invalid"
  | "conflict"
  | "rate_limited"
  | "unavailable"
  | "network"
  | "aborted";
export type Result<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status?: number; reason: Failure };
type Options = {
  method?: "GET" | "POST";
  body?: unknown;
  timeout?: number;
  signal?: AbortSignal;
  keepalive?: boolean;
};

export function classify(status: number): Failure {
  if (status === 422) return "invalid";
  if (status === 409) return "conflict";
  if (status === 429) return "rate_limited";
  return "unavailable";
}

export async function request<T>(
  path: string,
  { method = "GET", body, timeout = 10000, signal, keepalive }: Options = {},
): Promise<Result<T>> {
  const signals = [AbortSignal.timeout(timeout), ...(signal ? [signal] : [])];
  let response: Response;
  try {
    response = await fetch(config.apiBase + path, {
      method,
      headers:
        body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.any(signals),
      keepalive,
      credentials: "omit",
    });
  } catch {
    return { ok: false, reason: signal?.aborted ? "aborted" : "network" };
  }
  if (!response.ok)
    return {
      ok: false,
      status: response.status,
      reason: classify(response.status),
    };
  try {
    return {
      ok: true,
      status: response.status,
      data: (await response.json()) as T,
    };
  } catch {
    return { ok: false, status: response.status, reason: "unavailable" };
  }
}

export type Receipt = { status: number; request_id: string };
export async function submitApplication(
  payload: Application & { analytics?: unknown },
): Promise<Result<Receipt>> {
  const result = await request<Receipt>("/api/applications", {
    method: "POST",
    body: payload,
  });
  // Only a matching receipt proves the server stored this request.
  if (result.ok && result.data?.request_id !== payload.request_id)
    return { ok: false, status: result.status, reason: "unavailable" };
  return result;
}

export type Story = {
  id: string;
  title: string;
  author: string;
  author_url?: string | null;
  media_path: string;
  cover_path: string;
  subtitle_path?: string | null;
  // Short-lived signed links from the cloud function; preferred over the paths.
  media_url?: string | null;
  cover_url?: string | null;
  subtitle_url?: string | null;
  view_count?: number | null;
  view_source?: string | null;
};
export async function fetchVideos(
  page: number,
  size: number,
  signal?: AbortSignal,
): Promise<Result<Story[]>> {
  const result = await request<Story[]>(
    `/api/videos?page=${page}&size=${size}`,
    { signal, timeout: 15000 },
  );
  if (result.ok && !Array.isArray(result.data))
    return { ok: false, status: result.status, reason: "unavailable" };
  return result;
}

export function sendEvents(body: Batch) {
  return request<{ accepted: number }>("/api/events", {
    method: "POST",
    body,
    timeout: 8000,
    keepalive: true,
  });
}

export const mediaUrl = (key: string) =>
  config.mediaBase + encodeURIComponent(key);
