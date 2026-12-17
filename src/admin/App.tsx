import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  BrowserRouter,
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { z } from "zod";
import type { Reply } from "../../cloudbase/functions/reply.js";
import { operatorApi, type ListQuery, type OperatorApi } from "./operator.js";
import { adminEnvId, cloudAuth, type Auth, type SignIn } from "./session.js";

const PAGE_SIZE = 20;
const statuses: Record<string, string> = {
  pending: "待处理",
  contacted: "已联系",
  archived: "已归档",
};
const signInErrors: Record<Exclude<SignIn, "ok">, string> = {
  invalid: "用户名或密码不正确",
  locked: "尝试次数过多，账号已暂时锁定，请稍后再试",
  network: "网络连接失败，请检查网络后重试",
  unavailable: "登录服务暂时不可用，请稍后再试",
};
const clock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const when = (value: unknown) => {
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? "—" : clock.format(d);
};
const status = (value: unknown) => statuses[String(value)] ?? String(value);
const text = (value: unknown) =>
  typeof value === "string" && value ? value : "—";
// The form picks an inclusive end date; the API takes an exclusive one.
function nextDay(date: string) {
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return date;
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
function httpsLink(value: string) {
  try {
    return new URL(value).protocol === "https:" ? value : undefined;
  } catch {
    return undefined;
  }
}

export default function AdminApp() {
  const [{ auth, api }] = useState(() => {
    const envId = adminEnvId(import.meta.env.VITE_CLOUDBASE_ENV_ID);
    const auth = cloudAuth({ envId });
    return { auth, api: operatorApi(envId, auth) };
  });
  return <Console auth={auth} api={api} />;
}

function Console({ auth, api }: { auth: Auth; api: OperatorApi }) {
  const [session, setSession] = useState(() => auth.session());
  const [notice, setNotice] = useState("");
  useEffect(() => {
    document.title = "SeeChina 运营后台";
  }, []);
  const end = (message: string) => {
    auth.forget();
    setSession(null);
    setNotice(message);
  };
  if (!session)
    return (
      <Login
        auth={auth}
        notice={notice}
        onSignedIn={() => {
          setNotice("");
          setSession(auth.session());
        }}
      />
    );
  const expired = () => end("登录已过期，请重新登录");
  return (
    <BrowserRouter>
      <div className="min-h-screen bg-slate-50 text-slate-900">
        <header className="border-b border-slate-200 bg-white">
          <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 p-4">
            <Link to="/admin/applications" className="text-lg font-bold">
              SeeChina 运营后台
            </Link>
            <div className="flex items-center gap-4 text-sm">
              <span>当前账号：{session.username}</span>
              <button
                type="button"
                className="rounded border border-slate-300 px-3 py-1 hover:bg-slate-100"
                onClick={() => {
                  void auth.signOut();
                  end("已退出登录");
                }}
              >
                退出登录
              </button>
            </div>
          </div>
        </header>
        <main className="mx-auto max-w-5xl p-4">
          <Routes>
            <Route
              path="/admin/applications"
              element={<List api={api} onExpired={expired} />}
            />
            <Route
              path="/admin/applications/:id"
              element={
                <Detail api={api} userId={session.userId} onExpired={expired} />
              }
            />
            <Route
              path="*"
              element={<Navigate to="/admin/applications" replace />}
            />
          </Routes>
        </main>
      </div>
    </BrowserRouter>
  );
}

function Login({
  auth,
  notice,
  onSignedIn,
}: {
  auth: Auth;
  notice: string;
  onSignedIn: () => void;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const username = String(data.get("username") ?? "").trim();
    const password = String(data.get("password") ?? "");
    if (!username || !password) return setError("请输入用户名和密码");
    setBusy(true);
    setError("");
    const result = await auth.signIn(username, password);
    setBusy(false);
    if (result === "ok") onSignedIn();
    else setError(signInErrors[result]);
  }
  return (
    <main className="mx-auto mt-24 max-w-sm space-y-6 rounded-lg border border-slate-200 bg-white p-8 shadow-sm">
      <h1 className="text-xl font-bold">SeeChina 运营后台登录</h1>
      {notice && (
        <p role="status" className="rounded bg-slate-100 p-3 text-sm">
          {notice}
        </p>
      )}
      <form className="space-y-4" onSubmit={submit}>
        <label className="block space-y-1 text-sm">
          <span>用户名</span>
          <input
            name="username"
            autoComplete="username"
            className="w-full rounded border border-slate-300 p-2"
          />
        </label>
        <label className="block space-y-1 text-sm">
          <span>密码</span>
          <input
            name="password"
            type="password"
            autoComplete="current-password"
            className="w-full rounded border border-slate-300 p-2"
          />
        </label>
        {error && (
          <p role="alert" className="text-sm text-red-700">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={busy}
          className="w-full rounded bg-blue-800 p-2 text-white disabled:opacity-60"
        >
          {busy ? "登录中…" : "登录"}
        </button>
      </form>
    </main>
  );
}

type Loaded = { key: string; reply?: Reply; failed?: true };
function useReply(key: string, load: () => Promise<Reply>) {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<Loaded>();
  const id = `${attempt}:${key}`;
  useEffect(() => {
    let live = true;
    load().then(
      (reply) => live && setLoaded({ key: id, reply }),
      () => live && setLoaded({ key: id, failed: true }),
    );
    return () => {
      live = false;
    };
    // `key` must identify everything `load` reads.
  }, [id]);
  return {
    loaded: loaded?.key === id ? loaded : undefined,
    retry: () => setAttempt((a) => a + 1),
  };
}

function Expired({ onExpired }: { onExpired: () => void }) {
  useEffect(onExpired, [onExpired]);
  return null;
}

function Outcome({
  loaded,
  retry,
  onExpired,
  messages,
  children,
}: {
  loaded?: Loaded;
  retry: () => void;
  onExpired: () => void;
  messages: Record<number, string>;
  children: (body: unknown) => ReactNode;
}) {
  if (!loaded) return <p role="status">加载中…</p>;
  const reply = loaded.reply;
  if (reply?.status === 200) return children(reply.body);
  if (reply?.status === 401) return <Expired onExpired={onExpired} />;
  const message =
    (reply && messages[reply.status]) ??
    (reply?.status === 403
      ? "这个账号还没有查看报名的权限，请联系管理员开通。"
      : undefined);
  if (message)
    return (
      <p role="alert" className="rounded bg-amber-50 p-4 text-amber-900">
        {message}
      </p>
    );
  return (
    <div role="alert" className="space-y-3 rounded bg-red-50 p-4 text-red-800">
      <p>加载失败，请稍后重试。</p>
      <button
        type="button"
        className="rounded border border-red-300 px-3 py-1"
        onClick={retry}
      >
        重试
      </button>
    </div>
  );
}

type Summary = {
  id: string;
  status: string;
  submitted_at: string;
  name?: unknown;
  email: string;
};

function List({ api, onExpired }: { api: OperatorApi; onExpired: () => void }) {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  const state = params.get("status") ?? "";
  const page = params.get("page") ?? "1";
  const query: ListQuery = {
    from: from || undefined,
    until: to ? nextDay(to) : undefined,
    status: state || undefined,
    page,
    size: PAGE_SIZE,
  };
  const { loaded, retry } = useReply(JSON.stringify(query), () =>
    api.list(query),
  );
  const filtered = Boolean(from || to || state);
  const go = (next: Record<string, string>) =>
    setParams(Object.fromEntries(Object.entries(next).filter(([, v]) => v)));
  function search(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    go({
      from: String(data.get("from") ?? ""),
      to: String(data.get("to") ?? ""),
      status: String(data.get("status") ?? ""),
    });
  }
  return (
    <section className="space-y-4">
      <h1 className="text-xl font-bold">报名列表</h1>
      <form
        key={params.toString()}
        onSubmit={search}
        className="flex flex-wrap items-end gap-3 rounded border border-slate-200 bg-white p-4 text-sm"
      >
        <label className="space-y-1">
          <span className="block">开始日期</span>
          <input
            type="date"
            name="from"
            defaultValue={from}
            className="rounded border border-slate-300 p-1"
          />
        </label>
        <label className="space-y-1">
          <span className="block">结束日期</span>
          <input
            type="date"
            name="to"
            defaultValue={to}
            className="rounded border border-slate-300 p-1"
          />
        </label>
        <label className="space-y-1">
          <span className="block">状态</span>
          <select
            name="status"
            defaultValue={state}
            className="rounded border border-slate-300 p-1"
          >
            <option value="">全部</option>
            {Object.entries(statuses).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          className="rounded bg-blue-800 px-4 py-1 text-white"
        >
          筛选
        </button>
        {filtered && (
          <button
            type="button"
            className="rounded border border-slate-300 px-4 py-1"
            onClick={() => go({})}
          >
            清除筛选
          </button>
        )}
      </form>
      <Outcome
        loaded={loaded}
        retry={retry}
        onExpired={onExpired}
        messages={{ 422: "筛选条件不正确，请检查日期后重试。" }}
      >
        {(body) => {
          const rows = body as Summary[];
          const current = Number(page);
          return (
            <>
              {rows.length === 0 ? (
                <p className="rounded bg-white p-4">
                  {current > 1
                    ? "没有更多报名了"
                    : filtered
                      ? "没有符合条件的报名"
                      : "暂无报名"}
                </p>
              ) : (
                <table className="w-full border-collapse bg-white text-left text-sm">
                  <thead className="bg-slate-100">
                    <tr>
                      <th className="p-2">提交时间</th>
                      <th className="p-2">姓名</th>
                      <th className="p-2">邮箱</th>
                      <th className="p-2">状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.id} className="border-t border-slate-200">
                        <td className="p-2">{when(r.submitted_at)}</td>
                        <td className="p-2">
                          <Link
                            to={`/admin/applications/${r.id}`}
                            state={{ back: location.search }}
                            className="text-blue-800 underline"
                          >
                            {text(r.name)}
                          </Link>
                        </td>
                        <td className="p-2">{r.email}</td>
                        <td className="p-2">{status(r.status)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <nav className="flex items-center gap-4 text-sm">
                <button
                  type="button"
                  disabled={current <= 1}
                  className="rounded border border-slate-300 px-3 py-1 disabled:opacity-40"
                  onClick={() =>
                    go({ from, to, status: state, page: String(current - 1) })
                  }
                >
                  上一页
                </button>
                <span>第 {current} 页</span>
                <button
                  type="button"
                  disabled={rows.length < PAGE_SIZE}
                  className="rounded border border-slate-300 px-3 py-1 disabled:opacity-40"
                  onClick={() =>
                    go({ from, to, status: state, page: String(current + 1) })
                  }
                >
                  下一页
                </button>
              </nav>
            </>
          );
        }}
      </Outcome>
    </section>
  );
}

const detail = z.object({
  status: z.string(),
  submitted_at: z.unknown(),
  form: z.object({
    name: z.string(),
    email: z.string(),
    country: z.string(),
    category: z.string(),
    accounts: z.array(
      z.object({
        platform: z.string(),
        account: z.string(),
        followers: z.number(),
      }),
    ),
    works: z.array(z.string()),
  }),
  history: z
    .array(
      z.object({
        actor_id: z.string(),
        action: z.string(),
        occurred_at: z.unknown(),
      }),
    )
    .default([]),
  can_manage: z.boolean().default(false),
});

function StatusForm({
  api,
  id,
  current,
  onChanged,
  onExpired,
}: {
  api: OperatorApi;
  id: string;
  current: string;
  onChanged: (notice: string) => void;
  onExpired: () => void;
}) {
  const [next, setNext] = useState(current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const reply = await api.setStatus(id, next, current).catch(() => undefined);
    setBusy(false);
    if (reply?.status === 200)
      return onChanged(`已把状态改为「${status(next)}」`);
    if (reply?.status === 401) return onExpired();
    if (reply?.status === 409)
      return onChanged(
        `这条报名刚被其他人改成了「${status((reply.body as { status?: unknown }).status)}」，已为你刷新，请确认后再操作。`,
      );
    setError(
      reply?.status === 403
        ? "这个账号没有修改报名状态的权限。"
        : reply?.status === 404
          ? "找不到这条报名。"
          : "保存失败，请稍后重试。",
    );
  }
  return (
    <form
      onSubmit={save}
      className="flex flex-wrap items-end gap-3 rounded border border-slate-200 bg-white p-4 text-sm"
    >
      <label className="space-y-1">
        <span className="block">修改状态</span>
        <select
          value={next}
          onChange={(e) => setNext(e.target.value)}
          className="rounded border border-slate-300 p-1"
        >
          {Object.entries(statuses).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <button
        type="submit"
        disabled={busy || next === current}
        className="rounded bg-blue-800 px-4 py-1 text-white disabled:opacity-40"
      >
        {busy ? "保存中…" : "保存"}
      </button>
      {error && (
        <p role="alert" className="w-full text-red-700">
          {error}
        </p>
      )}
    </form>
  );
}

function Detail({
  api,
  userId,
  onExpired,
}: {
  api: OperatorApi;
  userId: string;
  onExpired: () => void;
}) {
  const { id = "" } = useParams();
  const location = useLocation();
  const back = (location.state as { back?: unknown } | null)?.back;
  const { loaded, retry } = useReply(id, () => api.get(id));
  const [notice, setNotice] = useState<{ id: string; text: string }>();
  return (
    <section className="space-y-4">
      <Link
        to={`/admin/applications${typeof back === "string" ? back : ""}`}
        className="text-sm text-blue-800 underline"
      >
        ← 返回报名列表
      </Link>
      {notice?.id === id && (
        <p
          aria-live="polite"
          className="rounded bg-green-50 p-3 text-green-900"
        >
          {notice.text}
        </p>
      )}
      <Outcome
        loaded={loaded}
        retry={retry}
        onExpired={onExpired}
        messages={{
          404: "找不到这条报名，可能链接有误。",
          422: "链接中的报名编号不正确。",
        }}
      >
        {(body) => {
          const parsed = detail.safeParse(body);
          if (!parsed.success)
            return (
              <p role="alert" className="rounded bg-red-50 p-4 text-red-800">
                这条报名的内容格式异常，请联系开发人员。
              </p>
            );
          const { form, history } = parsed.data;
          return (
            <>
              <article className="space-y-4 rounded border border-slate-200 bg-white p-6">
                <h1 className="text-xl font-bold">{form.name}</h1>
                <dl className="grid grid-cols-[8rem_1fr] gap-x-4 gap-y-2 text-sm">
                  <dt className="text-slate-500">提交时间</dt>
                  <dd>{when(parsed.data.submitted_at)}</dd>
                  <dt className="text-slate-500">状态</dt>
                  <dd>{status(parsed.data.status)}</dd>
                  <dt className="text-slate-500">邮箱</dt>
                  <dd>{form.email}</dd>
                  <dt className="text-slate-500">国家/地区</dt>
                  <dd>{form.country}</dd>
                  <dt className="text-slate-500">内容类别</dt>
                  <dd>{form.category}</dd>
                  <dt className="text-slate-500">社媒账号</dt>
                  <dd>
                    <ul className="space-y-1">
                      {form.accounts.map((a, i) => (
                        <li key={i}>
                          {a.platform} · {a.account} · 粉丝{" "}
                          {a.followers.toLocaleString("zh-CN")}
                        </li>
                      ))}
                    </ul>
                  </dd>
                  <dt className="text-slate-500">作品链接</dt>
                  <dd>
                    <ul className="space-y-1 break-all">
                      {form.works.map((url, i) => {
                        const href = httpsLink(url);
                        return (
                          <li key={i}>
                            {href ? (
                              <a
                                href={href}
                                target="_blank"
                                rel="noopener noreferrer"
                                referrerPolicy="no-referrer"
                                className="text-blue-800 underline"
                              >
                                {url}
                              </a>
                            ) : (
                              url
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </dd>
                </dl>
              </article>
              {parsed.data.can_manage && (
                <StatusForm
                  key={parsed.data.status}
                  api={api}
                  id={id}
                  current={parsed.data.status}
                  onExpired={onExpired}
                  onChanged={(text) => {
                    setNotice({ id, text });
                    retry();
                  }}
                />
              )}
              <section className="space-y-2 rounded border border-slate-200 bg-white p-6 text-sm">
                <h2 className="font-bold">跟进记录</h2>
                {history.length === 0 ? (
                  <p className="text-slate-500">还没有跟进记录</p>
                ) : (
                  <ol className="space-y-1">
                    {history.map((h, i) => (
                      <li key={i}>
                        {when(h.occurred_at)} ·{" "}
                        {h.actor_id === userId ? "我" : `用户 ${h.actor_id}`}{" "}
                        把状态改为「
                        {status(h.action.replace(/^application\./, ""))}」
                      </li>
                    ))}
                  </ol>
                )}
              </section>
            </>
          );
        }}
      </Outcome>
    </section>
  );
}
