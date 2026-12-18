import type { FormEvent, ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { z } from "zod";
import type { OperatorApi } from "./operator.js";
import { nextDay, Outcome, useReply } from "./shared.js";

const count = z.number();
const report = z.object({
  applications: count,
  pv: count,
  uv: count,
  impressions: count,
  starts: count,
  seconds: count,
  clicks: count,
  nav: count,
  hero: count,
  footer: count,
  opens: count,
  submits: count,
  successes: count,
  completion_rate: count.nullable(),
  success_rate: count.nullable(),
  days: z.array(
    z.object({
      day: z.string(),
      pv: count,
      uv: count,
      starts: count,
      clicks: count,
      submits: count,
      applications: count,
    }),
  ),
});

const shanghaiDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
});
function daysBefore(date: string, days: number) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}
const number = (n: number) => n.toLocaleString("zh-CN");
const percent = (r: number | null) =>
  r === null
    ? "—"
    : r.toLocaleString("zh-CN", { style: "percent", maximumFractionDigits: 1 });
function duration(seconds: number) {
  const s = Math.round(seconds);
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} 分 ${s % 60} 秒`;
  return `${Math.floor(m / 60)} 小时 ${m % 60} 分`;
}

function Tile({
  label,
  value,
  note,
}: {
  label: string;
  value: string;
  note?: ReactNode;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="rounded border border-slate-200 bg-white p-4"
    >
      <p className="text-sm text-slate-500">{label}</p>
      <p className="text-2xl font-bold">{value}</p>
      {note && <p className="text-xs text-slate-500">{note}</p>}
    </div>
  );
}

export function Analytics({
  api,
  onExpired,
}: {
  api: OperatorApi;
  onExpired: () => void;
}) {
  const [params, setParams] = useSearchParams();
  const today = shanghaiDay.format(new Date());
  const to = params.get("to") ?? today;
  const from = params.get("from") ?? daysBefore(to, 6);
  const until = nextDay(to);
  const { loaded, retry } = useReply(`${from}/${until}`, () =>
    api.analytics(from, until),
  );
  const show = (next: { from: string; to: string }) => setParams(next);
  function search(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    show({
      from: String(data.get("from") ?? ""),
      to: String(data.get("to") ?? ""),
    });
  }
  return (
    <section className="space-y-4">
      <h1 className="text-xl font-bold">数据看板</h1>
      <form
        key={`${from}/${to}`}
        onSubmit={search}
        className="flex flex-wrap items-end gap-3 rounded border border-slate-200 bg-white p-4 text-sm"
      >
        <label className="space-y-1">
          <span className="block">开始日期</span>
          <input
            type="date"
            name="from"
            required
            defaultValue={from}
            className="rounded border border-slate-300 p-1"
          />
        </label>
        <label className="space-y-1">
          <span className="block">结束日期</span>
          <input
            type="date"
            name="to"
            required
            defaultValue={to}
            className="rounded border border-slate-300 p-1"
          />
        </label>
        <button
          type="submit"
          className="rounded bg-blue-800 px-4 py-1 text-white"
        >
          查询
        </button>
        {[7, 30].map((n) => (
          <button
            key={n}
            type="button"
            className="rounded border border-slate-300 px-4 py-1"
            onClick={() => show({ from: daysBefore(today, n - 1), to: today })}
          >
            近 {n} 天
          </button>
        ))}
        <p className="w-full text-slate-500">
          按北京时间自然日统计，含结束日期。
        </p>
      </form>
      <Outcome
        loaded={loaded}
        retry={retry}
        onExpired={onExpired}
        messages={{
          403: "这个账号还没有查看数据的权限，请联系管理员开通。",
          422: "日期范围不正确：结束日期不能早于开始日期，最长可查 366 天。",
        }}
      >
        {(body) => {
          const parsed = report.safeParse(body);
          if (!parsed.success)
            return (
              <p role="alert" className="rounded bg-red-50 p-4 text-red-800">
                统计数据格式异常，请联系开发人员。
              </p>
            );
          const r = parsed.data;
          const counted = [
            r.applications,
            r.pv,
            r.starts,
            r.clicks,
            r.opens,
            r.submits,
          ];
          if (counted.every((n) => n === 0))
            return <p className="rounded bg-white p-4">这段时间还没有数据</p>;
          return (
            <>
              <section className="space-y-2">
                <h2 className="font-bold">报名（全部访客）</h2>
                <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                  <Tile
                    label="报名数"
                    value={number(r.applications)}
                    note="含未同意统计的访客，与报名列表一致"
                  />
                </div>
              </section>
              <section className="space-y-2">
                <h2 className="font-bold">访问与互动（仅同意统计的访客）</h2>
                <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                  <Tile label="访问次数" value={number(r.pv)} />
                  <Tile
                    label="访客数"
                    value={number(r.uv)}
                    note="整段时间去重"
                  />
                  <Tile label="视频曝光" value={number(r.impressions)} />
                  <Tile label="开始播放" value={number(r.starts)} />
                  <Tile label="完播率" value={percent(r.completion_rate)} />
                  <Tile label="观看时长" value={duration(r.seconds)} />
                  <Tile
                    label="Join Us 点击"
                    value={number(r.clicks)}
                    note={`导航栏 ${r.nav} · 首屏 ${r.hero} · 页尾 ${r.footer}`}
                  />
                  <Tile label="打开报名表" value={number(r.opens)} />
                  <Tile label="提交报名表" value={number(r.submits)} />
                  <Tile
                    label="提交成功率"
                    value={percent(r.success_rate)}
                    note={`成功 ${r.successes} 次`}
                  />
                </div>
              </section>
              <section className="space-y-2">
                <h2 className="font-bold">每日明细</h2>
                <table className="w-full border-collapse bg-white text-left text-sm">
                  <thead className="bg-slate-100">
                    <tr>
                      <th className="p-2">日期</th>
                      <th className="p-2">访问次数</th>
                      <th className="p-2">访客数</th>
                      <th className="p-2">开始播放</th>
                      <th className="p-2">Join Us 点击</th>
                      <th className="p-2">提交报名表</th>
                      <th className="p-2">报名数（全部）</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.days.map((d) => (
                      <tr key={d.day} className="border-t border-slate-200">
                        <td className="p-2">{d.day}</td>
                        <td className="p-2">{number(d.pv)}</td>
                        <td className="p-2">{number(d.uv)}</td>
                        <td className="p-2">{number(d.starts)}</td>
                        <td className="p-2">{number(d.clicks)}</td>
                        <td className="p-2">{number(d.submits)}</td>
                        <td className="p-2">{number(d.applications)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="text-xs text-slate-500">
                  每日访客数按天分别去重，不能相加；整段时间的访客数见上方。
                </p>
              </section>
            </>
          );
        }}
      </Outcome>
    </section>
  );
}
