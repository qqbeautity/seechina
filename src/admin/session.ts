import { z } from "zod";

export function adminEnvId(value: unknown): string {
  const parsed = z
    .string()
    .regex(/^[a-z0-9-]{1,64}$/)
    .safeParse(value);
  if (!parsed.success)
    throw Error("Missing or invalid public config: VITE_CLOUDBASE_ENV_ID");
  return parsed.data;
}

const tokens = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().positive(),
  sub: z.string().min(1),
});
const saved = z.object({
  userId: z.string(),
  username: z.string(),
  accessToken: z.string(),
  refreshToken: z.string(),
  expiresAtMs: z.number(),
});

export type Session = { userId: string; username: string; expiresAtMs: number };
export type SignIn = "ok" | "invalid" | "locked" | "network" | "unavailable";
export type Auth = {
  session(): Session | null;
  signIn(username: string, password: string): Promise<SignIn>;
  // Null once the session is gone; refreshes shortly before expiry.
  accessToken(): Promise<string | null>;
  forget(): void;
  signOut(): Promise<void>;
};

const SESSION = "seechina.admin.session";
const DEVICE = "seechina.admin.device";
const EARLY_MS = 60_000;

// Tokens live in sessionStorage so closing the tab ends the session; the
// password is never stored.
export function cloudAuth({
  envId,
  fetch: f = (...args) => fetch(...args),
  storage = sessionStorage,
  device = localStorage,
  now = Date.now,
}: {
  envId: string;
  fetch?: typeof fetch;
  storage?: Storage;
  device?: Storage;
  now?: () => number;
}): Auth {
  const base = `https://${envId}.api.tcloudbasegateway.com/auth/v1/`;
  const deviceId = () => {
    let id = device.getItem(DEVICE);
    if (!id) {
      id = crypto.randomUUID();
      device.setItem(DEVICE, id);
    }
    return id;
  };
  const read = () => {
    try {
      return saved.parse(JSON.parse(storage.getItem(SESSION) ?? ""));
    } catch {
      return undefined;
    }
  };
  const post = (path: string, body: unknown, token?: string) =>
    f(base + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-device-id": deviceId(),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
      credentials: "omit",
    });
  const keep = async (username: string, res: Response) => {
    const t = tokens.safeParse(await res.json().catch(() => undefined));
    if (!t.success) return false;
    storage.setItem(
      SESSION,
      JSON.stringify({
        userId: t.data.sub,
        username,
        accessToken: t.data.access_token,
        refreshToken: t.data.refresh_token,
        expiresAtMs: now() + t.data.expires_in * 1000,
      }),
    );
    return true;
  };
  const forget = () => storage.removeItem(SESSION);

  // Refresh tokens are single-use, so concurrent callers share one refresh.
  let refreshing: Promise<string | null> | undefined;
  const refresh = async (s: z.infer<typeof saved>) => {
    let res: Response | undefined;
    try {
      res = await post("token", {
        grant_type: "refresh_token",
        refresh_token: s.refreshToken,
      });
    } catch {
      res = undefined;
    }
    if (res?.ok && (await keep(s.username, res))) return read()!.accessToken;
    if (res && res.status < 500) {
      forget();
      return null;
    }
    if (s.expiresAtMs > now()) return s.accessToken;
    throw Error("session refresh unavailable");
  };

  return {
    session() {
      const s = read();
      return s
        ? { userId: s.userId, username: s.username, expiresAtMs: s.expiresAtMs }
        : null;
    },
    async signIn(username, password) {
      let res: Response;
      try {
        res = await post("signin", { username, password });
      } catch {
        return "network";
      }
      if (res.ok) return (await keep(username, res)) ? "ok" : "unavailable";
      if (res.status !== 400) return "unavailable";
      const error = await res
        .json()
        .then((b: { error?: unknown }) => b?.error)
        .catch(() => undefined);
      return error === "invalid_status" ? "locked" : "invalid";
    },
    async accessToken() {
      const s = read();
      if (!s) return null;
      if (s.expiresAtMs - now() > EARLY_MS) return s.accessToken;
      refreshing ??= refresh(s).finally(() => (refreshing = undefined));
      return refreshing;
    },
    forget,
    async signOut() {
      const s = read();
      forget();
      if (s) await post("user/signout", {}, s.accessToken).catch(() => {});
    },
  };
}
