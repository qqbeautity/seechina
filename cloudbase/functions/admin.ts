import { z } from "zod";
import { canManageApplications, canReadApplications } from "./applications.js";
import { invalid, paging, type Reply } from "./reply.js";
import { GatewayError } from "./rest.js";
import type { AdminStore, ApplicationRow } from "./store.js";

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
          history: await store.history(parsed.data),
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
