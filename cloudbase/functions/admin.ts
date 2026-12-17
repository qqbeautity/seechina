import { z } from "zod";
import { canReadApplications } from "./applications.js";
import { paging, type Reply } from "./public.js";
import { GatewayError } from "./rest.js";
import type { AdminStore, ApplicationRow } from "./store.js";

// Must come from server-side session verification, never from request input.
export type Identity =
  | { kind: "anonymous" }
  | { kind: "expired" }
  | { kind: "user"; userId: string; expiresAtMs: number };

const listQuery = paging.extend({
  from: z.iso.date().default("2000-01-01"),
  until: z.iso.date().default("2100-01-01"),
  status: z.enum(["pending", "contacted", "archived"]).optional(),
});
const invalid = (e: z.ZodError): Reply => ({
  status: 422,
  body: { fields: e.issues.map((i) => i.path.join(".")) },
});
// Shanghai has no daylight saving time.
const shanghaiMidnight = (date: string) => `${date}T00:00:00+08:00`;

// The store carries the operator's own credential, so RLS enforces the same
// rule even if this check is bypassed.
async function asApplicationReader(
  connect: (userId: string) => AdminStore,
  identity: Identity,
  fn: (store: AdminStore) => Promise<Reply>,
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
    if (!canReadApplications(staff))
      return { status: 403, body: { error: "forbidden" } };
    return await fn(store);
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

export function listApplications(
  connect: (userId: string) => AdminStore,
  identity: Identity,
  query: unknown,
): Promise<Reply> {
  return asApplicationReader(connect, identity, async (store) => {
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
  return asApplicationReader(connect, identity, async (store) => {
    const parsed = z.uuid().safeParse(id);
    if (!parsed.success) return { status: 422, body: { fields: ["id"] } };
    const row = await store.application(parsed.data);
    return row
      ? { status: 200, body: row }
      : { status: 404, body: { error: "not_found" } };
  });
}
