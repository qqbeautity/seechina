import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { randomUUID as uuid } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { migrate } from "./migrate.js";
import { sqlAdminStore } from "./store.js";
import {
  getApplication,
  listApplications,
  updateApplicationStatus,
  type Identity,
} from "../cloudbase/functions/admin.js";
import { GatewayError } from "../cloudbase/functions/rest.js";
import { sample } from "../src/sample.js";

const db = new PGlite();
const connect = (userId: string) => sqlAdminStore(db, userId);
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
  await db.exec(`INSERT INTO staff_roles VALUES
('reader','applications.read',true),('editor','videos.manage',true),('disabled','applications.read',false),
('manager','applications.read',true),('manager','applications.manage',true),('manage-only','applications.manage',true)`);
  await db.query(
    `INSERT INTO applications(id,request_id,form,privacy_version,status,submitted_at) VALUES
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
        await listApplications(connect, identity, {}),
        await getApplication(connect, identity, ids.early),
      ]) {
        expect(reply).toEqual({ status, body: { error } });
      }
    },
  );

  test("refusal happens before input is validated", async () => {
    expect(
      (await getApplication(connect, { kind: "anonymous" }, "not-a-uuid"))
        .status,
    ).toBe(401);
  });

  test("a token the gateway rejects counts as an expired session", async () => {
    const rejected = () => {
      throw new GatewayError(401);
    };
    const store = () => ({
      ownRoles: rejected,
      applications: rejected,
      application: rejected,
      setStatus: rejected,
      history: rejected,
    });
    expect(await listApplications(store, reader, {})).toEqual({
      status: 401,
      body: { error: "session_expired" },
    });
  });
});

describe("authorized reader", () => {
  test("lists newest first with masked emails only", async () => {
    const reply = await listApplications(connect, reader, {});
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
        (await listApplications(connect, reader, query)).body as {
          id: string;
        }[]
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
        (await listApplications(connect, reader, query)).status,
        JSON.stringify(query),
      ).toBe(422);
  });

  test("reads one application in full", async () => {
    const reply = await getApplication(connect, reader, ids.early);
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({
      id: ids.early,
      status: "pending",
      form: { email: "demo@example.org" },
      history: [],
      can_manage: false,
    });
  });

  test("returns 404 for a missing id and 422 for a malformed one", async () => {
    expect(await getApplication(connect, reader, uuid())).toEqual({
      status: 404,
      body: { error: "not_found" },
    });
    expect((await getApplication(connect, reader, "not-a-uuid")).status).toBe(
      422,
    );
  });
});

describe("following up applications", () => {
  const manager = user("manager");
  const change = (identity: Identity, body: unknown, id: string = ids.early) =>
    updateApplicationStatus(connect, identity, id, body);

  test("only enabled managers who can also read may change status", async () => {
    const body = { status: "archived", from: "pending" };
    expect(await change({ kind: "anonymous" }, body)).toEqual({
      status: 401,
      body: { error: "unauthenticated" },
    });
    for (const uid of ["reader", "manage-only", "editor", "visitor"])
      expect(await change(user(uid), body), uid).toEqual({
        status: 403,
        body: { error: "forbidden" },
      });
    expect(
      (
        (await getApplication(connect, reader, ids.early)).body as {
          status: string;
        }
      ).status,
    ).toBe("pending");
  });

  test("a change is saved and recorded with who made it", async () => {
    expect(
      await change(manager, { status: "contacted", from: "pending" }),
    ).toEqual({ status: 200, body: { id: ids.early, status: "contacted" } });
    const reply = await getApplication(connect, manager, ids.early);
    expect(reply.body).toMatchObject({
      status: "contacted",
      can_manage: true,
      history: [{ actor_id: "manager", action: "application.contacted" }],
    });
  });

  test("a stale change is refused instead of overwriting", async () => {
    expect(
      await change(manager, { status: "archived", from: "pending" }),
    ).toEqual({
      status: 409,
      body: { error: "conflict", status: "contacted" },
    });
    const history = (
      (await getApplication(connect, reader, ids.early)).body as {
        history: unknown[];
      }
    ).history;
    expect(history).toHaveLength(1);
  });

  test("rejects bad ids, bad bodies and missing applications", async () => {
    expect((await change(manager, { status: "archived" }, "nope")).status).toBe(
      422,
    );
    for (const body of [
      { status: "deleted" },
      { status: "archived", form: {} },
      { from: "pending" },
      null,
    ])
      expect((await change(manager, body)).status, JSON.stringify(body)).toBe(
        422,
      );
    expect(await change(manager, { status: "archived" }, uuid())).toEqual({
      status: 404,
      body: { error: "not_found" },
    });
  });
});

describe("the database itself limits operators", () => {
  const as = (uid: string, sql: string) =>
    db.transaction(async (t) => {
      await t.query("SET LOCAL ROLE authenticated");
      await t.query("SELECT set_config('request.jwt.claim.sub',$1,true)", [
        uid,
      ]);
      return t.query(sql);
    });

  test("only enabled applications.read holders see applications", async () => {
    const count = "SELECT count(*)::int AS n FROM applications";
    expect((await as("reader", count)).rows).toEqual([{ n: 2 }]);
    for (const uid of ["editor", "disabled", "visitor"])
      expect((await as(uid, count)).rows, uid).toEqual([{ n: 0 }]);
  });

  test("operators see only their own staff roles", async () => {
    expect(
      (await as("reader", "SELECT user_id FROM staff_roles")).rows,
    ).toEqual([{ user_id: "reader" }]);
  });

  test("operators cannot change anything or read other tables", async () => {
    for (const sql of [
      "UPDATE applications SET form='{}'",
      "DELETE FROM applications",
      "INSERT INTO applications(request_id,form,privacy_version) VALUES(gen_random_uuid(),'{}','demo')",
      "INSERT INTO staff_roles VALUES ('visitor','applications.read',true)",
      "UPDATE staff_roles SET enabled=true",
      "INSERT INTO audit_logs(actor_id,action,target_id) VALUES('x','application.pending','y')",
      "UPDATE audit_logs SET actor_id='x'",
      "DELETE FROM audit_logs",
      "SELECT * FROM events",
      "SELECT * FROM videos",
      "SELECT * FROM published_videos",
    ])
      await expect(as("reader", sql), sql).rejects.toThrow(/permission denied/);
  });

  test("only managers change status, and the database logs each change", async () => {
    const update = (uid: string) =>
      as(
        uid,
        `UPDATE applications SET status='archived' WHERE id='${ids.late}' RETURNING id`,
      );
    for (const uid of ["reader", "manage-only", "visitor"])
      expect((await update(uid)).rows, uid).toEqual([]);
    expect((await update("manager")).rows).toEqual([{ id: ids.late }]);
    const logged = `SELECT actor_id,action FROM audit_logs WHERE target_id='${ids.late}'`;
    expect((await as("reader", logged)).rows).toEqual([
      { actor_id: "manager", action: "application.archived" },
    ]);
    expect((await as("editor", logged)).rows).toEqual([]);
  });
});
