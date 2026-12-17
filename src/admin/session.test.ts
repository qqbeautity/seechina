import { expect, test } from "vitest";
import { operatorApi } from "./operator.js";
import { adminEnvId, cloudAuth } from "./session.js";

const auth = "https://env-test.api.tcloudbasegateway.com/auth/v1/";
const rest = "https://env-test.api.tcloudbasegateway.com/v1/rdb/rest/";
type Sent = { url: string; headers: Record<string, string>; body?: unknown };

function memory() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  } as Storage;
}

function server(...replies: ({ status: number; body?: unknown } | Error)[]) {
  const sent: Sent[] = [];
  const f = (async (url: string, init: RequestInit = {}) => {
    sent.push({
      url,
      headers: (init.headers ?? {}) as Record<string, string>,
      body: init.body ? JSON.parse(init.body as string) : undefined,
    });
    const reply = replies.shift()!;
    if (reply instanceof Error) throw reply;
    return new Response(
      reply.body === undefined ? null : JSON.stringify(reply.body),
      { status: reply.status },
    );
  }) as typeof fetch;
  return { f, sent };
}

const issued = (n: number) => ({
  status: 200,
  body: {
    token_type: "Bearer",
    access_token: `access-${n}`,
    refresh_token: `refresh-${n}`,
    expires_in: 7200,
    sub: "100200300",
  },
});

function setup(...replies: Parameters<typeof server>) {
  const { f, sent } = server(...replies);
  const storage = memory();
  let t = Date.now();
  const a = cloudAuth({
    envId: "env-test",
    fetch: f,
    storage,
    device: memory(),
    now: () => t,
  });
  return { a, f, sent, storage, advance: (ms: number) => (t += ms) };
}

test("the environment id must look like a CloudBase id", () => {
  expect(adminEnvId("env-test-01")).toBe("env-test-01");
  expect(() => adminEnvId(undefined)).toThrow("VITE_CLOUDBASE_ENV_ID");
  expect(() => adminEnvId("evil.com/x")).toThrow();
});

test("signing in keeps the tokens but never the password", async () => {
  const { a, sent, storage } = setup(issued(1));
  expect(await a.signIn("operator", "pa55word")).toBe("ok");
  expect(sent[0]).toMatchObject({
    url: auth + "signin",
    body: { username: "operator", password: "pa55word" },
  });
  expect(sent[0].headers["x-device-id"]).toMatch(/^[0-9a-f-]{36}$/);
  expect(a.session()).toMatchObject({
    userId: "100200300",
    username: "operator",
  });
  expect(JSON.stringify(storage.getItem("seechina.admin.session"))).not.toMatch(
    "pa55word",
  );
  expect(await a.accessToken()).toBe("access-1");
});

test("failed sign-ins store nothing and say why", async () => {
  const { a, storage } = setup(
    { status: 400, body: { error: "invalid_username_or_password" } },
    { status: 400, body: { error: "invalid_status" } },
    { status: 503 },
    new TypeError("offline"),
    { status: 200, body: { access_token: "x" } },
  );
  expect(await a.signIn("operator", "wrong")).toBe("invalid");
  expect(await a.signIn("operator", "wrong")).toBe("locked");
  expect(await a.signIn("operator", "pw")).toBe("unavailable");
  expect(await a.signIn("operator", "pw")).toBe("network");
  expect(await a.signIn("operator", "pw")).toBe("unavailable");
  expect(storage.length).toBe(0);
  expect(a.session()).toBeNull();
});

test("tokens near expiry are refreshed once for concurrent callers", async () => {
  const { a, sent, advance } = setup(issued(1), issued(2));
  await a.signIn("operator", "pw");
  advance(7200_000 - 30_000);
  const tokens = await Promise.all([a.accessToken(), a.accessToken()]);
  expect(tokens).toEqual(["access-2", "access-2"]);
  expect(sent.map((s) => s.url)).toEqual([auth + "signin", auth + "token"]);
  expect(sent[1].body).toEqual({
    grant_type: "refresh_token",
    refresh_token: "refresh-1",
  });
  expect(await a.accessToken()).toBe("access-2");
});

test("a rejected refresh ends the session", async () => {
  const { a, advance } = setup(issued(1), { status: 400 });
  await a.signIn("operator", "pw");
  advance(7200_000);
  expect(await a.accessToken()).toBeNull();
  expect(a.session()).toBeNull();
});

test("an unreachable refresh keeps a still-valid token", async () => {
  const { a, advance } = setup(issued(1), { status: 503 }, new TypeError());
  await a.signIn("operator", "pw");
  advance(7200_000 - 30_000);
  expect(await a.accessToken()).toBe("access-1");
  advance(60_000);
  await expect(a.accessToken()).rejects.toThrow("refresh unavailable");
  expect(a.session()).not.toBeNull();
});

test("signing out forgets the session and revokes the token", async () => {
  const { a, sent } = setup(issued(1), { status: 200, body: {} });
  await a.signIn("operator", "pw");
  await a.signOut();
  expect(a.session()).toBeNull();
  expect(sent[1]).toMatchObject({
    url: auth + "user/signout",
    headers: { Authorization: "Bearer access-1" },
  });
});

test("operators read applications with their own token", async () => {
  const { a, f, sent } = setup(
    issued(1),
    { status: 200, body: [{ role: "applications.read" }] },
    {
      status: 200,
      body: [
        {
          id: "a1",
          status: "pending",
          submitted_at: "2026-12-16T09:00:00Z",
          form: { name: "Ada", email: "ada@example.org" },
        },
      ],
    },
  );
  await a.signIn("operator", "pw");
  const reply = await operatorApi("env-test", a, f).list({
    status: "pending",
    until: "2026-12-17",
    size: 20,
  });
  expect(reply).toEqual({
    status: 200,
    body: [
      {
        id: "a1",
        status: "pending",
        submitted_at: "2026-12-16T09:00:00Z",
        name: "Ada",
        email: "***@example.org",
      },
    ],
  });
  expect(sent[1].url).toMatch(rest + "staff_roles?");
  const list = new URL(sent[2].url);
  expect(list.searchParams.getAll("submitted_at")).toEqual([
    "gte.2000-01-01T00:00:00+08:00",
    "lt.2026-12-17T00:00:00+08:00",
  ]);
  expect(list.searchParams.get("status")).toBe("eq.pending");
  expect(sent.slice(1).map((s) => s.headers.Authorization)).toEqual([
    "Bearer access-1",
    "Bearer access-1",
  ]);
});

test("a token the gateway rejects reads as an expired session", async () => {
  const { a, f } = setup(issued(1), {
    status: 401,
    body: { code: "PGRST301" },
  });
  await a.signIn("operator", "pw");
  expect(await operatorApi("env-test", a, f).get("x")).toEqual({
    status: 401,
    body: { error: "session_expired" },
  });
});

test("without a usable session nothing reaches the database", async () => {
  const { a, f, sent, advance } = setup(issued(1), { status: 400 });
  const api = operatorApi("env-test", a, f);
  expect(await api.list({})).toEqual({
    status: 401,
    body: { error: "unauthenticated" },
  });
  await a.signIn("operator", "pw");
  advance(7200_000);
  expect(await api.list({})).toEqual({
    status: 401,
    body: { error: "session_expired" },
  });
  expect(sent.map((s) => s.url)).toEqual([auth + "signin", auth + "token"]);
});
