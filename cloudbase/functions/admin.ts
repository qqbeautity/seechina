import { z } from "zod";
import { canReadApplications } from "./applications.js";
import { paging, type Db, type Reply, type Sql } from "./public.js";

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

// Runs as the read-only admin role, even on a more privileged connection.
async function asApplicationReader(
  db: Db,
  identity: Identity,
  fn: (t: Sql) => Promise<Reply>,
): Promise<Reply> {
  if (identity.kind === "anonymous")
    return { status: 401, body: { error: "unauthenticated" } };
  if (identity.kind === "expired" || identity.expiresAtMs <= Date.now())
    return { status: 401, body: { error: "session_expired" } };
  return db.transaction(async (t) => {
    await t.query("SET LOCAL ROLE seechina_admin");
    const roles = (
      await t.query<{ role: string }>(
        "SELECT role FROM seechina.staff_roles WHERE user_id=$1 AND enabled",
        [identity.userId],
      )
    ).rows.map((r) => r.role);
    const staff = {
      enabled: roles.length > 0,
      expiresAtMs: identity.expiresAtMs,
      roles,
    };
    if (!canReadApplications(staff))
      return { status: 403, body: { error: "forbidden" } };
    return fn(t);
  });
}

export function listApplications(
  db: Db,
  identity: Identity,
  query: unknown,
): Promise<Reply> {
  return asApplicationReader(db, identity, async (t) => {
    const parsed = listQuery.safeParse(query);
    if (!parsed.success) return invalid(parsed.error);
    const { from, until, status, page, size } = parsed.data;
    const rows = await t.query(
      `SELECT id,status,submitted_at,form->>'name' AS name,'***@'||split_part(form->>'email','@',2) AS email
FROM seechina.applications
WHERE submitted_at >= $1::date::timestamp AT TIME ZONE 'Asia/Shanghai'
  AND submitted_at < $2::date::timestamp AT TIME ZONE 'Asia/Shanghai'
  AND ($3::text IS NULL OR status=$3)
ORDER BY submitted_at DESC,id LIMIT $4 OFFSET $5`,
      [from, until, status ?? null, size, (page - 1) * size],
    );
    return { status: 200, body: rows.rows };
  });
}

export function getApplication(
  db: Db,
  identity: Identity,
  id: unknown,
): Promise<Reply> {
  return asApplicationReader(db, identity, async (t) => {
    const parsed = z.uuid().safeParse(id);
    if (!parsed.success) return { status: 422, body: { fields: ["id"] } };
    const row = (
      await t.query(
        "SELECT id,status,submitted_at,form FROM seechina.applications WHERE id=$1",
        [parsed.data],
      )
    ).rows[0];
    return row
      ? { status: 200, body: row }
      : { status: 404, body: { error: "not_found" } };
  });
}
