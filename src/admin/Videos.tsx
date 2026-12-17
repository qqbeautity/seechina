import { useState, type ChangeEvent, type FormEvent } from "react";
import {
  Link,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { z } from "zod";
import type { Reply } from "../../cloudbase/functions/reply.js";
import type { FileKind, OperatorApi } from "./operator.js";
import { httpsLink, Outcome, Pager, useReply, when } from "./shared.js";

const PAGE_SIZE = 20;
const forbidden = "这个账号还没有管理视频的权限，请联系管理员开通。";
const statuses: Record<string, string> = {
  draft: "草稿",
  published: "已上架",
  offline: "已下架",
};
const actions: Record<string, string> = {
  created: "新建了视频",
  edited: "修改了基本信息",
  files: "更换了文件",
  published: "上架了视频",
  offline: "下架了视频",
  deleted: "删除了视频",
};
const files: { kind: FileKind; label: string; accept: string; hint: string }[] =
  [
    { kind: "media", label: "视频文件", accept: "video/mp4", hint: "MP4" },
    {
      kind: "cover",
      label: "封面",
      accept: "image/jpeg,image/png",
      hint: "JPG 或 PNG",
    },
    {
      kind: "subtitle",
      label: "字幕",
      accept: ".vtt,text/vtt",
      hint: "WebVTT，选填",
    },
  ];
const problems: Record<string, string> = {
  missing_files: "上架前需要先上传视频文件和封面。",
  file_type:
    "文件格式不对：视频需为 MP4，封面需为 JPG 或 PNG，字幕需为 WebVTT（.vtt）。",
  file_size: "文件是空的或超过 200MB，请压缩后再上传。",
  file_rejected: "文件没有通过检查，请重新上传。",
};
const badFields =
  "请检查填写内容：标题和作者必填，作者主页需以 https:// 开头。";
const status = (value: unknown) => statuses[String(value)] ?? String(value);
const inputClass = "w-full rounded border border-slate-300 p-1";

const video = z.object({
  id: z.string(),
  title: z.string(),
  author: z.string(),
  author_url: z.string().nullable(),
  media_path: z.string().nullable(),
  cover_path: z.string().nullable(),
  sort_order: z.number(),
  version: z.number(),
  status: z.string(),
});
const detail = video.extend({
  previews: z.object({
    media: z.string().nullable(),
    cover: z.string().nullable(),
    subtitle: z.string().nullable(),
  }),
  history: z.array(
    z.object({
      actor_id: z.string(),
      action: z.string(),
      occurred_at: z.unknown(),
    }),
  ),
});
type Detail = z.infer<typeof detail>;

function fields(form: HTMLFormElement) {
  const data = new FormData(form);
  const value = (name: string) => String(data.get(name) ?? "").trim();
  return {
    title: value("title"),
    author: value("author"),
    author_url: value("author_url") || null,
    sort_order: Number(value("sort_order") || 0),
  };
}

function VideoFields({ current }: { current?: Detail }) {
  return (
    <>
      <label className="space-y-1">
        <span className="block">标题</span>
        <input
          name="title"
          required
          maxLength={200}
          defaultValue={current?.title}
          className={inputClass}
        />
      </label>
      <label className="space-y-1">
        <span className="block">作者</span>
        <input
          name="author"
          required
          maxLength={200}
          defaultValue={current?.author}
          className={inputClass}
        />
      </label>
      <label className="space-y-1">
        <span className="block">作者主页（选填）</span>
        <input
          name="author_url"
          type="url"
          placeholder="https://"
          defaultValue={current?.author_url ?? ""}
          className={inputClass}
        />
      </label>
      <label className="space-y-1">
        <span className="block">排序（数字小的排在前面）</span>
        <input
          name="sort_order"
          type="number"
          step={1}
          defaultValue={current?.sort_order ?? 0}
          className={inputClass}
        />
      </label>
    </>
  );
}

function NewVideo({
  api,
  onExpired,
}: {
  api: OperatorApi;
  onExpired: () => void;
}) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const reply = await api
      .addVideo(fields(e.currentTarget))
      .catch(() => undefined);
    setBusy(false);
    if (reply?.status === 201)
      return navigate(`/admin/videos/${(reply.body as { id: string }).id}`, {
        state: { notice: "已新建草稿。上传视频文件和封面后就可以上架。" },
      });
    if (reply?.status === 401) return onExpired();
    setError(
      reply?.status === 422
        ? badFields
        : reply?.status === 403
          ? forbidden
          : "新建失败，请稍后重试。",
    );
  }
  return (
    <form
      onSubmit={submit}
      className="grid gap-3 rounded border border-slate-200 bg-white p-4 text-sm sm:grid-cols-2"
    >
      <h2 className="font-bold sm:col-span-2">新建视频</h2>
      <VideoFields />
      <div className="sm:col-span-2">
        <button
          type="submit"
          disabled={busy}
          className="rounded bg-blue-800 px-4 py-1 text-white disabled:opacity-40"
        >
          {busy ? "新建中…" : "新建草稿"}
        </button>
      </div>
      {error && (
        <p role="alert" className="text-red-700 sm:col-span-2">
          {error}
        </p>
      )}
    </form>
  );
}

export function VideoList({
  api,
  onExpired,
}: {
  api: OperatorApi;
  onExpired: () => void;
}) {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const notice = (location.state as { notice?: unknown } | null)?.notice;
  const page = params.get("page") ?? "1";
  const { loaded, retry } = useReply(page, () => api.videos(page, PAGE_SIZE));
  return (
    <section className="space-y-4">
      <h1 className="text-xl font-bold">视频管理</h1>
      {typeof notice === "string" && (
        <p
          aria-live="polite"
          className="rounded bg-green-50 p-3 text-green-900"
        >
          {notice}
        </p>
      )}
      <Outcome
        loaded={loaded}
        retry={retry}
        onExpired={onExpired}
        messages={{ 403: forbidden, 422: "页码不正确。" }}
      >
        {(body) => {
          const rows = z.array(video).safeParse(body);
          if (!rows.success)
            return (
              <p role="alert" className="rounded bg-red-50 p-4 text-red-800">
                视频列表格式异常，请联系开发人员。
              </p>
            );
          const current = Number(page);
          return (
            <>
              <NewVideo api={api} onExpired={onExpired} />
              {rows.data.length === 0 ? (
                <p className="rounded bg-white p-4">
                  {current > 1 ? "没有更多视频了" : "还没有视频"}
                </p>
              ) : (
                <table className="w-full border-collapse bg-white text-left text-sm">
                  <thead className="bg-slate-100">
                    <tr>
                      <th className="p-2">排序</th>
                      <th className="p-2">标题</th>
                      <th className="p-2">作者</th>
                      <th className="p-2">状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.data.map((v) => (
                      <tr key={v.id} className="border-t border-slate-200">
                        <td className="p-2">{v.sort_order}</td>
                        <td className="p-2">
                          <Link
                            to={`/admin/videos/${v.id}`}
                            className="text-blue-800 underline"
                          >
                            {v.title}
                          </Link>
                        </td>
                        <td className="p-2">{v.author}</td>
                        <td className="p-2">{status(v.status)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <Pager
                page={current}
                full={rows.data.length === PAGE_SIZE}
                go={(n) => setParams({ page: String(n) })}
              />
            </>
          );
        }}
      </Outcome>
    </section>
  );
}

type Feedback = { id: string; tone: "ok" | "warn" | "error"; text: string };
const tones = {
  ok: "bg-green-50 text-green-900",
  warn: "bg-amber-50 text-amber-900",
  error: "bg-red-50 text-red-800",
};

function Editor({
  api,
  current,
  userId,
  busy,
  act,
}: {
  api: OperatorApi;
  current: Detail;
  userId: string;
  busy: string;
  act: (label: string, run: () => Promise<Reply>, done: string) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const { id, version, previews } = current;
  const ready = Boolean(current.media_path && current.cover_path);
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const next = fields(e.currentTarget);
    const changes = Object.fromEntries(
      Object.entries(next).filter(
        ([k, v]) => v !== current[k as keyof typeof next],
      ),
    );
    if (!Object.keys(changes).length) return;
    act("保存中…", () => api.editVideo(id, version, changes), "已保存基本信息");
  }
  function upload(kind: FileKind, label: string, had: boolean) {
    return (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.currentTarget.files?.[0];
      e.currentTarget.value = "";
      if (!file) return;
      act(
        `正在上传${label}，文件较大时可能需要几分钟…`,
        () => api.attachFile(id, version, kind, file),
        `已${had ? "替换" : "上传"}${label}`,
      );
    };
  }
  const button =
    "rounded border border-slate-300 px-4 py-1 disabled:opacity-40";
  return (
    <>
      <form
        onSubmit={save}
        className="grid gap-3 rounded border border-slate-200 bg-white p-4 text-sm sm:grid-cols-2"
      >
        <h2 className="font-bold sm:col-span-2">基本信息</h2>
        <VideoFields current={current} />
        <div className="sm:col-span-2">
          <button
            type="submit"
            disabled={Boolean(busy)}
            className="rounded bg-blue-800 px-4 py-1 text-white disabled:opacity-40"
          >
            保存信息
          </button>
        </div>
      </form>
      <section className="space-y-4 rounded border border-slate-200 bg-white p-4 text-sm">
        <h2 className="font-bold">文件</h2>
        <p className="text-slate-500">
          替换时会先上传新文件，成功后才换下旧文件；上传失败不影响当前版本。
        </p>
        {files.map(({ kind, label, accept, hint }) => {
          const url = previews[kind] && httpsLink(previews[kind]);
          const had = Boolean(previews[kind]);
          return (
            <div
              key={kind}
              className="space-y-2 border-t border-slate-100 pt-3"
            >
              <h3 className="font-semibold">{label}</h3>
              {!url ? (
                <p className="text-slate-500">还没有上传</p>
              ) : kind === "media" ? (
                <video
                  controls
                  preload="metadata"
                  src={url}
                  aria-label="视频预览"
                  className="max-h-64 rounded bg-black"
                />
              ) : kind === "cover" ? (
                <img src={url} alt="封面预览" className="max-h-40 rounded" />
              ) : (
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-blue-800 underline"
                >
                  打开字幕文件
                </a>
              )}
              <label className="block space-y-1">
                <span className="block">
                  {had ? "替换" : "上传"}
                  {label}（{hint}，最大 200MB）
                </span>
                <input
                  type="file"
                  accept={accept}
                  disabled={Boolean(busy)}
                  onChange={upload(kind, label, had)}
                />
              </label>
            </div>
          );
        })}
      </section>
      <section className="space-y-3 rounded border border-slate-200 bg-white p-4 text-sm">
        <h2 className="font-bold">上下架</h2>
        <div className="flex flex-wrap gap-3">
          {current.status !== "published" ? (
            <button
              type="button"
              disabled={Boolean(busy) || !ready}
              className="rounded bg-green-700 px-4 py-1 text-white disabled:opacity-40"
              onClick={() =>
                act(
                  "上架中…",
                  () => api.editVideo(id, version, { status: "published" }),
                  "已上架，新访客 1 分钟内可以在首页看到。",
                )
              }
            >
              上架
            </button>
          ) : (
            <button
              type="button"
              disabled={Boolean(busy)}
              className={button}
              onClick={() =>
                act(
                  "下架中…",
                  () => api.editVideo(id, version, { status: "offline" }),
                  "已下架，首页将不再显示这个视频。",
                )
              }
            >
              下架
            </button>
          )}
          {!confirming && (
            <button
              type="button"
              disabled={Boolean(busy)}
              className="rounded border border-red-300 px-4 py-1 text-red-700 disabled:opacity-40"
              onClick={() => setConfirming(true)}
            >
              删除
            </button>
          )}
        </div>
        {!ready && current.status !== "published" && (
          <p className="text-slate-500">上传视频文件和封面后才能上架。</p>
        )}
        {confirming && (
          <div
            role="alertdialog"
            aria-label="确认删除"
            className="space-y-3 rounded bg-red-50 p-3 text-red-900"
          >
            <p>
              删除后首页不再显示这个视频，后台列表里也看不到了；已有的播放统计会保留。确定删除吗？
            </p>
            <div className="flex gap-3">
              <button
                type="button"
                disabled={Boolean(busy)}
                className="rounded bg-red-700 px-4 py-1 text-white disabled:opacity-40"
                onClick={() =>
                  act(
                    "删除中…",
                    () => api.editVideo(id, version, { status: "deleted" }),
                    "deleted",
                  )
                }
              >
                确认删除
              </button>
              <button
                type="button"
                className={button}
                onClick={() => setConfirming(false)}
              >
                取消
              </button>
            </div>
          </div>
        )}
      </section>
      <section className="space-y-2 rounded border border-slate-200 bg-white p-4 text-sm">
        <h2 className="font-bold">操作记录</h2>
        <ol className="space-y-1">
          {current.history.map((h, i) => (
            <li key={i}>
              {when(h.occurred_at)} ·{" "}
              {h.actor_id === userId ? "我" : `用户 ${h.actor_id}`}{" "}
              {actions[h.action.replace(/^video\./, "")] ?? h.action}
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}

export function VideoDetail({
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
  const navigate = useNavigate();
  const arrived = (location.state as { notice?: unknown } | null)?.notice;
  const { loaded, retry } = useReply(id, () => api.video(id));
  const [busy, setBusy] = useState("");
  const [feedback, setFeedback] = useState<Feedback | undefined>(
    typeof arrived === "string" ? { id, tone: "ok", text: arrived } : undefined,
  );
  const say = (tone: Feedback["tone"], text: string) =>
    setFeedback({ id, tone, text });
  async function act(label: string, run: () => Promise<Reply>, done: string) {
    setBusy(label);
    setFeedback(undefined);
    const reply = await run().catch(() => undefined);
    setBusy("");
    if (reply?.status === 200) {
      if (done === "deleted")
        return navigate("/admin/videos", {
          state: {
            notice: `已删除「${(reply.body as { title?: string }).title ?? ""}」`,
          },
        });
      say("ok", done);
      return retry();
    }
    if (reply?.status === 401) return onExpired();
    if (reply?.status === 409) {
      say("warn", "这个视频刚被其他人修改过，已为你刷新，请确认后再操作。");
      return retry();
    }
    const error = (reply?.body as { error?: string } | undefined)?.error;
    say(
      "error",
      reply?.status === 422
        ? (problems[error ?? ""] ?? badFields)
        : reply?.status === 403
          ? forbidden
          : reply?.status === 404
            ? "找不到这个视频，可能已被删除。"
            : "保存失败，请稍后重试。原来的内容没有变化。",
    );
  }
  return (
    <section className="space-y-4">
      <Link to="/admin/videos" className="text-sm text-blue-800 underline">
        ← 返回视频列表
      </Link>
      {busy && (
        <p role="status" className="rounded bg-slate-100 p-3">
          {busy}
        </p>
      )}
      {feedback?.id === id && (
        <p aria-live="polite" className={`rounded p-3 ${tones[feedback.tone]}`}>
          {feedback.text}
        </p>
      )}
      <Outcome
        loaded={loaded}
        retry={retry}
        onExpired={onExpired}
        messages={{
          403: forbidden,
          404: "找不到这个视频，可能已被删除或链接有误。",
          422: "链接中的视频编号不正确。",
        }}
      >
        {(body) => {
          const parsed = detail.safeParse(body);
          if (!parsed.success)
            return (
              <p role="alert" className="rounded bg-red-50 p-4 text-red-800">
                这个视频的内容格式异常，请联系开发人员。
              </p>
            );
          const current = parsed.data;
          return (
            <>
              <header className="space-y-1">
                <h1 className="text-xl font-bold">{current.title}</h1>
                <p className="text-sm text-slate-600">
                  状态：{status(current.status)} · 第 {current.version} 版
                </p>
              </header>
              <Editor
                key={current.version}
                api={api}
                current={current}
                userId={userId}
                busy={busy}
                act={act}
              />
            </>
          );
        }}
      </Outcome>
    </section>
  );
}
