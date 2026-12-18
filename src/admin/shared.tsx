import { useEffect, useState, type ReactNode } from "react";
import type { Reply } from "../../cloudbase/functions/reply.js";

const clock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
export const when = (value: unknown) => {
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? "—" : clock.format(d);
};
export const text = (value: unknown) =>
  typeof value === "string" && value ? value : "—";
// Date pickers give an inclusive end date; the API takes an exclusive one.
export function nextDay(date: string) {
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return date;
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
export function httpsLink(value: string) {
  try {
    return new URL(value).protocol === "https:" ? value : undefined;
  } catch {
    return undefined;
  }
}

type Loaded = { key: string; reply?: Reply; failed?: true };
export function useReply(key: string, load: () => Promise<Reply>) {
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

export function Outcome({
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
  const message = reply && messages[reply.status];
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

export function Pager({
  page,
  full,
  go,
}: {
  page: number;
  full: boolean;
  go: (page: number) => void;
}) {
  return (
    <nav className="flex items-center gap-4 text-sm">
      <button
        type="button"
        disabled={page <= 1}
        className="rounded border border-slate-300 px-3 py-1 disabled:opacity-40"
        onClick={() => go(page - 1)}
      >
        上一页
      </button>
      <span>第 {page} 页</span>
      <button
        type="button"
        disabled={!full}
        className="rounded border border-slate-300 px-3 py-1 disabled:opacity-40"
        onClick={() => go(page + 1)}
      >
        下一页
      </button>
    </nav>
  );
}
