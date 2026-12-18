import { z } from "zod";
import { canManageApplications, canReadApplications } from "./applications.js";
import { invalid, paging, type Reply } from "./reply.js";
import { GatewayError } from "./rest.js";
import type {
  AdminStore,
  ApplicationRow,
  Report,
  VideoChanges,
  VideoRow,
} from "./store.js";

// Never take this from request input. In the browser it mirrors the signed-in
// session; the database still checks the store's own credential.
export type Identity =
  | { kind: "anonymous" }
  | { kind: "expired" }
  | { kind: "user"; userId: string; expiresAtMs: number };

type Staff = { enabled: boolean; expiresAtMs: number; roles: string[] };

const status = z.enum(["pending", "contacted", "archived"]);
const listQuery = paging.extend({
  from: z.iso.date().default("2000-01-01"),
  until: z.iso.date().default("2100-01-01"),
  status: status.optional(),
});
// `from` is the status the operator last saw; a mismatch means someone else
// changed it first.
const statusChange = z.strictObject({ status, from: status.optional() });
const line = z.string().trim().min(1).max(200);
const authorUrl = z.url().startsWith("https://").max(2000).nullable();
const newVideo = z.strictObject({
  title: line,
  author: line,
  author_url: authorUrl.default(null),
  sort_order: z.int32().default(0),
});
// `version` is the one the operator last saw; a mismatch means someone else
// changed the video first.
const version = z.int().positive();
const videoChange = z.strictObject({
  version,
  title: line.optional(),
  author: line.optional(),
  author_url: authorUrl.optional(),
  sort_order: z.int32().optional(),
  status: z.enum(["published", "offline", "deleted"]).optional(),
});
const fileKind = z.enum(["media", "cover", "subtitle"]);
const fileChange = z.strictObject({ kind: fileKind, version });
export const maxFileBytes = 200 * 1024 * 1024;
const startsWith = (head: Uint8Array, bytes: number[], at = 0) =>
  bytes.every((b, i) => head[at + i] === b);
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
// Checked against the file's first bytes, not its name or declared type.
const fileTypes: Record<
  z.infer<typeof fileKind>,
  { mime: string; ext: string; matches: (head: Uint8Array) => boolean }[]
> = {
  media: [
    {
      mime: "video/mp4",
      ext: "mp4",
      matches: (h) => startsWith(h, ascii("ftyp"), 4),
    },
  ],
  cover: [
    {
      mime: "image/jpeg",
      ext: "jpg",
      matches: (h) => startsWith(h, [0xff, 0xd8, 0xff]),
    },
    {
      mime: "image/png",
      ext: "png",
      matches: (h) =>
        startsWith(h, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    },
  ],
  subtitle: [
    {
      mime: "text/vtt",
      ext: "vtt",
      matches: (h) =>
        startsWith(h, ascii("WEBVTT")) ||
        startsWith(h, [0xef, 0xbb, 0xbf, ...ascii("WEBVTT")]),
    },
  ],
};
// `until` is exclusive, like the application list.
const reportQuery = z.strictObject({ from: z.iso.date(), until: z.iso.date() });
export const maxReportDays = 366;
const DAY_MS = 86_400_000;
const rate = (part: number, whole: number) => (whole ? part / whole : null);
// Shanghai has no daylight saving time.
const shanghaiMidnight = (date: string) => `${date}T00:00:00+08:00`;

// The store carries the operator's own credential, so RLS enforces the same
// rule even if this check is bypassed.
async function asStaff(
  connect: (userId: string) => AdminStore,
  identity: Identity,
  allowed: (staff: Staff) => boolean,
  fn: (store: AdminStore, staff: Staff) => Promise<Reply>,
): Promise<Reply> {
  if (identity.kind === "anonymous")
    return { status: 401, body: { error: "unauthenticated" } };
  if (identity.kind === "expired" || identity.expiresAtMs <= Date.now())
    return { status: 401, body: { error: "session_expired" } };
  const store = connect(identity.userId);
  try {
    const roles = await store.ownRoles();
    const staff = {
      enabled: roles.length > 0,
      expiresAtMs: identity.expiresAtMs,
      roles,
    };
    if (!allowed(staff)) return { status: 403, body: { error: "forbidden" } };
    return await fn(store, staff);
  } catch (err) {
    if (err instanceof GatewayError && err.status === 401)
      return { status: 401, body: { error: "session_expired" } };
    throw err;
  }
}

const masked = ({ id, status, submitted_at, form }: ApplicationRow) => ({
  id,
  status,
  submitted_at,
  name: form.name,
  email: `***@${String(form.email ?? "").split("@")[1] ?? ""}`,
});
const badId: Reply = { status: 422, body: { fields: ["id"] } };
const notFound: Reply = { status: 404, body: { error: "not_found" } };
const canManageVideos = (staff: Staff) =>
  staff.enabled &&
  staff.expiresAtMs > Date.now() &&
  staff.roles.includes("videos.manage");
const canReadAnalytics = (staff: Staff) =>
  staff.enabled &&
  staff.expiresAtMs > Date.now() &&
  staff.roles.includes("analytics.read");
const conflict = ({ version, status }: VideoRow): Reply => ({
  status: 409,
  body: { error: "conflict", version, status },
});

export function listApplications(
  connect: (userId: string) => AdminStore,
  identity: Identity,
  query: unknown,
): Promise<Reply> {
  return asStaff(connect, identity, canReadApplications, async (store) => {
    const parsed = listQuery.safeParse(query);
    if (!parsed.success) return invalid(parsed.error);
    const { from, until, status, page, size } = parsed.data;
    const rows = await store.applications({
      from: shanghaiMidnight(from),
      until: shanghaiMidnight(until),
      status,
      limit: size,
      offset: (page - 1) * size,
    });
    return { status: 200, body: rows.map(masked) };
  });
}

export function getApplication(
  connect: (userId: string) => AdminStore,
  identity: Identity,
  id: unknown,
): Promise<Reply> {
  return asStaff(
    connect,
    identity,
    canReadApplications,
    async (store, staff) => {
      const parsed = z.uuid().safeParse(id);
      if (!parsed.success) return badId;
      const row = await store.application(parsed.data);
      if (!row) return notFound;
      return {
        status: 200,
        body: {
          ...row,
          history: await store.history("application", parsed.data),
          can_manage: canManageApplications(staff),
        },
      };
    },
  );
}

export function updateApplicationStatus(
  connect: (userId: string) => AdminStore,
  identity: Identity,
  id: unknown,
  body: unknown,
): Promise<Reply> {
  return asStaff(connect, identity, canManageApplications, async (store) => {
    const target = z.uuid().safeParse(id);
    if (!target.success) return badId;
    const parsed = statusChange.safeParse(body);
    if (!parsed.success) return invalid(parsed.error);
    const { status: next, from } = parsed.data;
    if (await store.setStatus(target.data, next, from))
      return { status: 200, body: { id: target.data, status: next } };
    const current = await store.application(target.data);
    return current
      ? { status: 409, body: { error: "conflict", status: current.status } }
      : notFound;
  });
}

// The database rejects a path that is not an uploaded file of the right type.
async function saveVideo(
  store: AdminStore,
  id: string,
  version: number,
  changes: VideoChanges,
): Promise<Reply> {
  try {
    const row = await store.editVideo(id, version, changes);
    if (row) return { status: 200, body: row };
  } catch (err) {
    if ((err as { code?: unknown }).code === "42501")
      return { status: 422, body: { error: "file_rejected" } };
    throw err;
  }
  const current = await store.video(id);
  return current ? conflict(current) : notFound;
}

export function listManagedVideos(
  connect: (userId: string) => AdminStore,
  identity: Identity,
  query: unknown,
): Promise<Reply> {
  return asStaff(connect, identity, canManageVideos, async (store) => {
    const parsed = paging.safeParse(query);
    if (!parsed.success) return invalid(parsed.error);
    const { page, size } = parsed.data;
    return { status: 200, body: await store.videos(size, (page - 1) * size) };
  });
}

export function getVideo(
  connect: (userId: string) => AdminStore,
  identity: Identity,
  id: unknown,
): Promise<Reply> {
  return asStaff(connect, identity, canManageVideos, async (store) => {
    const parsed = z.uuid().safeParse(id);
    if (!parsed.success) return badId;
    const row = await store.video(parsed.data);
    if (!row) return notFound;
    const preview = async (path: string | null) =>
      path ? ((await store.previewUrl(path)) ?? null) : null;
    const [media, cover, subtitle, history] = await Promise.all([
      preview(row.media_path),
      preview(row.cover_path),
      preview(row.subtitle_path),
      store.history("video", parsed.data),
    ]);
    return {
      status: 200,
      body: { ...row, previews: { media, cover, subtitle }, history },
    };
  });
}

export function createVideo(
  connect: (userId: string) => AdminStore,
  identity: Identity,
  body: unknown,
): Promise<Reply> {
  return asStaff(connect, identity, canManageVideos, async (store) => {
    const parsed = newVideo.safeParse(body);
    if (!parsed.success) return invalid(parsed.error);
    return { status: 201, body: await store.addVideo(parsed.data) };
  });
}

export function updateVideo(
  connect: (userId: string) => AdminStore,
  identity: Identity,
  id: unknown,
  body: unknown,
): Promise<Reply> {
  return asStaff(connect, identity, canManageVideos, async (store) => {
    const target = z.uuid().safeParse(id);
    if (!target.success) return badId;
    const parsed = videoChange.safeParse(body);
    if (!parsed.success) return invalid(parsed.error);
    const { version, ...changes } = parsed.data;
    if (!Object.keys(changes).length)
      return { status: 422, body: { fields: ["changes"] } };
    const current = await store.video(target.data);
    if (!current) return notFound;
    if (current.version !== version) return conflict(current);
    if (
      changes.status === "published" &&
      !(current.media_path && current.cover_path)
    )
      return { status: 422, body: { error: "missing_files" } };
    return saveVideo(store, target.data, version, changes);
  });
}

// Uploads under a fresh name, then points the video at it. If either step
// fails the video keeps its current file.
export function attachVideoFile(
  connect: (userId: string) => AdminStore,
  identity: Identity,
  id: unknown,
  input: unknown,
  file: Blob,
): Promise<Reply> {
  return asStaff(connect, identity, canManageVideos, async (store) => {
    const target = z.uuid().safeParse(id);
    if (!target.success) return badId;
    const parsed = fileChange.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const { kind, version } = parsed.data;
    if (file.size === 0 || file.size > maxFileBytes)
      return { status: 422, body: { error: "file_size" } };
    const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    const type = fileTypes[kind].find((t) => t.matches(head));
    if (!type) return { status: 422, body: { error: "file_type" } };
    const current = await store.video(target.data);
    if (!current) return notFound;
    if (current.version !== version) return conflict(current);
    const name = `${crypto.randomUUID()}.${type.ext}`;
    try {
      await store.upload(name, new Blob([file], { type: type.mime }));
    } catch (err) {
      if (err instanceof GatewayError && err.status === 413)
        return { status: 422, body: { error: "file_size" } };
      throw err;
    }
    return saveVideo(store, target.data, version, { [`${kind}_path`]: name });
  });
}

// Rates are left out (null) when nothing was started or submitted.
export function analyticsReport(
  connect: (userId: string) => AdminStore,
  identity: Identity,
  query: unknown,
): Promise<Reply> {
  return asStaff(connect, identity, canReadAnalytics, async (store) => {
    const parsed = reportQuery.safeParse(query);
    if (!parsed.success) return invalid(parsed.error);
    const { from, until } = parsed.data;
    const days = (Date.parse(until) - Date.parse(from)) / DAY_MS;
    if (!(days >= 1 && days <= maxReportDays))
      return { status: 422, body: { fields: ["until"] } };
    const report: Report = await store.analytics(
      shanghaiMidnight(from),
      shanghaiMidnight(until),
    );
    return {
      status: 200,
      body: {
        ...report,
        completion_rate: rate(report.completed, report.starts),
        success_rate: rate(report.successes, report.submits),
      },
    };
  });
}
