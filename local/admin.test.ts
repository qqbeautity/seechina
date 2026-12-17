import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { randomUUID as uuid } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { migrate } from "./migrate.js";
import {
  getApplication,
  listApplications,
  type Identity,
} from "../cloudbase/functions/admin.js";
import { sample } from "../src/sample.js";

const db = new PGlite();
const user = (userId: string, expiresAtMs = Date.now() + 60000): Identity => ({
  kind: "user",
  userId,
  expiresAtMs,
});
const reader = user("reader");
const form = Object.fromEntries(
  Object.entries(sample).filter(
    ([k]) => k !== "request_id" && k !== "privacy_version",
  ),
);
const ids = { early: uuid(), late: uuid() };

beforeAll(async () => {
  await migrate(db);
  await db.exec(`INSERT INTO seechina.staff_roles VALUES
('reader','applications.read',true),('editor','videos.manage',true),('disabled','applications.read',false)`);
  await db.query(
    `INSERT INTO seechina.applications(id,request_id,form,privacy_version,status,submitted_at) VALUES
($1,gen_random_uuid(),$3,'demo','pending','2026-12-01T02:00:00Z'),
($2,gen_random_uuid(),$4,'demo','contacted','2026-12-02T02:00:00Z')`,
    [
      ids.early,
      ids.late,
      JSON.stringify(form),
      JSON.stringify({ ...form, name: "Later", email: "later@example.net" }),
    ],
  );
}, 30000);

afterAll(() => db.close());

describe("who may read applications", () => {
  const denied: [string, Identity, number, string][] = [
    ["no session", { kind: "anonymous" }, 401, "unauthenticated"],
    ["expired session", { kind: "expired" }, 401, "session_expired"],
    [
      "session past expiry",
      user("reader", Date.now() - 1),
      401,
      "session_expired",
    ],
    ["logged-in non-staff", user("visitor"), 403, "forbidden"],
    ["staff without applications.read", user("editor"), 403, "forbidden"],
    ["disabled staff", user("disabled"), 403, "forbidden"],
  ];

  test.each(denied)(
    "%s is refused list and detail",
    async (_, identity, status, error) => {
      for (const reply of [
        await listApplications(db, identity, {}),
        await getApplication(db, identity, ids.early),
      ]) {
        expect(reply).toEqual({ status, body: { error } });
      }
    },
  );

  test("refusal happens before input is validated", async () => {
    expect(
      (await getApplication(db, { kind: "anonymous" }, "not-a-uuid")).status,
    ).toBe(401);
  });
});

describe("authorized reader", () => {
  test("lists newest first with masked emails only", async () => {
    const reply = await listApplications(db, reader, {});
    expect(reply.status).toBe(200);
    const rows = reply.body as {
      id: string;
      name: string;
      email: string;
      status: string;
    }[];
    expect(rows.map((r) => [r.id, r.name, r.email, r.status])).toEqual([
      [ids.late, "Later", "***@example.net", "contacted"],
      [ids.early, "Example", "***@example.org", "pending"],
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/demo@|later@/);
  });

  test("filters by status, Shanghai date range and page", async () => {
    const list = async (query: object) =>
      (
        (await listApplications(db, reader, query)).body as { id: string }[]
      ).map((r) => r.id);
    expect(await list({ status: "pending" })).toEqual([ids.early]);
    expect(await list({ from: "2026-12-02" })).toEqual([ids.late]);
    expect(await list({ until: "2026-12-02" })).toEqual([ids.early]);
    expect(await list({ page: "2", size: "1" })).toEqual([ids.early]);
    expect(await list({ page: "3", size: "1" })).toEqual([]);
  });

  test("rejects invalid or unknown query parameters", async () => {
    for (const query of [
      { size: "101" },
      { page: "0" },
      { status: "deleted" },
      { from: "12/01" },
      { email: "x" },
    ])
      expect(
        (await listApplications(db, reader, query)).status,
        JSON.stringify(query),
      ).toBe(422);
  });

  test("reads one application in full", async () => {
    const reply = await getApplication(db, reader, ids.early);
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({
      id: ids.early,
      status: "pending",
      form: { email: "demo@example.org" },
    });
  });

  test("returns 404 for a missing id and 422 for a malformed one", async () => {
    expect(await getApplication(db, reader, uuid())).toEqual({
      status: 404,
      body: { error: "not_found" },
    });
    expect((await getApplication(db, reader, "not-a-uuid")).status).toBe(422);
  });
});

test("the admin role can only read staff roles and applications", async () => {
  const asAdmin = (sql: string) =>
    db.transaction(async (t) => {
      await t.query("SET LOCAL ROLE seechina_admin");
      return t.query(sql);
    });
  for (const sql of [
    "UPDATE seechina.applications SET status='archived'",
    "DELETE FROM seechina.applications",
    "INSERT INTO seechina.staff_roles VALUES ('visitor','applications.read',true)",
    "UPDATE seechina.staff_roles SET enabled=true",
    "SELECT * FROM seechina.audit_logs",
    "SELECT * FROM seechina.events",
    "SELECT * FROM seechina.videos",
  ])
    await expect(asAdmin(sql), sql).rejects.toThrow(/permission denied/);
  expect(
    (await asAdmin("SELECT count(*)::int AS n FROM seechina.applications"))
      .rows,
  ).toEqual([{ n: 2 }]);
});
