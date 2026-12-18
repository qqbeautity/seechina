import {
  applicationColumns,
  historyColumns,
  managedVideoColumns,
  mediaBucket,
  videoColumns,
  type AdminStore,
  type ApplicationRow,
  type HistoryRow,
  type Report,
  type Row,
  type Store,
  type Stored,
  type VideoRow,
} from "./store.js";

// Carries the SQLSTATE when the gateway reports one, never the response text,
// which can echo submitted values.
export class GatewayError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
  ) {
    super(`gateway responded ${status}`);
  }
}

type Call = (
  path: string,
  init?: { method?: string; body?: unknown; prefer?: string },
) => Promise<unknown>;

const origin = (envId: string) => `https://${envId}.api.tcloudbasegateway.com`;

async function send(f: typeof fetch, url: string, init: RequestInit) {
  const res = await f(url, init);
  const text = await res.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  if (!res.ok) {
    const raw = String((json as { code?: unknown } | undefined)?.code ?? "");
    throw new GatewayError(
      res.status,
      /^(?:DATABASE_)?([0-9A-Z]{5})$/.exec(raw)?.[1],
    );
  }
  return json;
}

function gateway(envId: string, token: string, f: typeof fetch): Call {
  const base = `${origin(envId)}/v1/rdb/rest/`;
  return (path, { method = "GET", body, prefer } = {}) => {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (prefer) headers.Prefer = prefer;
    return send(f, base + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  };
}

// Relative signed links start at the host (/v1/storages/...) or, in older
// responses, at the storage API root.
function fullUrl(envId: string, url: string) {
  if (/^https:\/\//.test(url)) return url;
  if (url.startsWith("/v1/")) return origin(envId) + url;
  return `${origin(envId)}/v1/storages${url.startsWith("/") ? "" : "/"}${url}`;
}
type Signed = { path?: string; fullSignedURL?: string; signedURL?: string };

const query = (...pairs: [string, string][]) =>
  new URLSearchParams(pairs).toString();

// Bulk inserts take their columns from the rows, so every row needs every key.
function uniform(rows: Row[]) {
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return rows.map((r) =>
    Object.fromEntries(keys.map((k) => [k, r[k] ?? null])),
  );
}

// The API Key maps to service_role; keep it in function environment variables.
export function restStore(
  envId: string,
  apiKey: string,
  f: typeof fetch = fetch,
): Store {
  const call = gateway(envId, apiKey, f);
  return {
    async saveApplication(row) {
      try {
        await call("applications", {
          method: "POST",
          body: row,
          prefer: "return=minimal",
        });
        return {
          created: true,
          form: row.form,
          privacy_version: row.privacy_version,
        };
      } catch (err) {
        if (
          !(err instanceof GatewayError) ||
          (err.status !== 409 && err.code !== "23505")
        )
          throw err;
        const existing = (
          (await call(
            `applications?${query(["select", "form,privacy_version"], ["request_id", `eq.${row.request_id}`])}`,
          )) as { form: Stored; privacy_version: string }[]
        )[0];
        if (!existing) throw err;
        return { created: false, ...existing };
      }
    },
    async saveEvents(rows) {
      if (!rows.length) return 0;
      const inserted = (await call(`events?${query(["select", "event_id"])}`, {
        method: "POST",
        body: uniform(rows),
        prefer: "return=representation,resolution=ignore-duplicates",
      })) as unknown[];
      return inserted.length;
    },
    async publishedVideos(limit, offset) {
      return (await call(
        `published_videos?${query(
          ["select", videoColumns],
          ["order", "sort_order.asc,id.asc"],
          ["limit", String(limit)],
          ["offset", String(offset)],
        )}`,
      )) as Row[];
    },
    async mediaLinks(names) {
      if (!names.length) return {};
      const signed = (await send(
        f,
        `${origin(envId)}/v1/storages/object/sign/${mediaBucket}`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ expiresIn: 3600, paths: names }),
        },
      )) as Signed[];
      return Object.fromEntries(
        signed.flatMap((s) => {
          const url = s.fullSignedURL ?? s.signedURL;
          return s.path && url ? [[s.path, fullUrl(envId, url)]] : [];
        }),
      );
    },
  };
}

// accessToken is the operator's own session token (authenticated role).
export function restAdminStore(
  envId: string,
  accessToken: string,
  f: typeof fetch = fetch,
): AdminStore {
  const call = gateway(envId, accessToken, f);
  const storage = `${origin(envId)}/v1/storages`;
  const object = (name: string) => `${mediaBucket}/${encodeURIComponent(name)}`;
  const video = (...filters: [string, string][]) =>
    `videos?${query(["select", managedVideoColumns], ...filters, ["status", "neq.deleted"])}`;
  return {
    async ownRoles() {
      const rows = (await call(
        `staff_roles?${query(["select", "role"], ["enabled", "eq.true"])}`,
      )) as { role: string }[];
      return rows.map((r) => r.role);
    },
    async applications({ from, until, status, limit, offset }) {
      return (await call(
        `applications?${query(
          ["select", applicationColumns],
          ["submitted_at", `gte.${from}`],
          ["submitted_at", `lt.${until}`],
          ...(status ? [["status", `eq.${status}`] as [string, string]] : []),
          ["order", "submitted_at.desc,id.asc"],
          ["limit", String(limit)],
          ["offset", String(offset)],
        )}`,
      )) as ApplicationRow[];
    },
    async application(id) {
      return (
        (await call(
          `applications?${query(["select", applicationColumns], ["id", `eq.${id}`])}`,
        )) as ApplicationRow[]
      )[0];
    },
    async setStatus(id, to, from) {
      // RLS hides rows the operator may not change, so they come back empty.
      const changed = (await call(
        `applications?${query(
          ["select", "id"],
          ["id", `eq.${id}`],
          ...(from ? [["status", `eq.${from}`] as [string, string]] : []),
        )}`,
        {
          method: "PATCH",
          body: { status: to },
          prefer: "return=representation",
        },
      )) as unknown[];
      return changed.length > 0;
    },
    async history(kind, id) {
      return (await call(
        `audit_logs?${query(
          ["select", historyColumns],
          ["target_id", `eq.${id}`],
          ["action", `like.${kind}.*`],
          ["order", "occurred_at.desc,id.desc"],
          ["limit", "100"],
        )}`,
      )) as HistoryRow[];
    },
    async videos(limit, offset) {
      return (await call(
        video(
          ["order", "sort_order.asc,id.asc"],
          ["limit", String(limit)],
          ["offset", String(offset)],
        ),
      )) as VideoRow[];
    },
    async video(id) {
      return ((await call(video(["id", `eq.${id}`]))) as VideoRow[])[0];
    },
    async addVideo(fields) {
      return (
        (await call(`videos?${query(["select", managedVideoColumns])}`, {
          method: "POST",
          body: fields,
          prefer: "return=representation",
        })) as VideoRow[]
      )[0];
    },
    async editVideo(id, version, changes) {
      return (
        (await call(video(["id", `eq.${id}`], ["version", `eq.${version}`]), {
          method: "PATCH",
          body: changes,
          prefer: "return=representation",
        })) as VideoRow[]
      )[0];
    },
    async upload(name, file) {
      const body = new FormData();
      body.append("cacheControl", "60");
      body.append("", file);
      await send(f, `${storage}/object/${object(name)}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "x-upsert": "false",
        },
        body,
      });
    },
    async previewUrl(name) {
      let signed: Signed | undefined;
      try {
        signed = (await send(f, `${storage}/object/sign/${object(name)}`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ expiresIn: 3600 }),
        })) as typeof signed;
      } catch (err) {
        if (err instanceof GatewayError && [400, 404].includes(err.status))
          return undefined;
        throw err;
      }
      const url = signed?.fullSignedURL ?? signed?.signedURL;
      return url ? fullUrl(envId, url) : undefined;
    },
    async analytics(from, until) {
      return (await call("rpc/analytics_report", {
        method: "POST",
        body: { from_at: from, until_at: until },
      })) as Report;
    },
  };
}
