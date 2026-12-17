import { useRef, useState, type FormEvent } from "react";
import { sample } from "./sample.js";
import { application } from "./application.js";
import { Stories } from "./Stories.js";
import { startTracking, type Tracker } from "./tracking.js";
import { config } from "./lib/config.js";
import { submitApplication } from "./lib/api.js";
import { failureMessage, fieldError, labels } from "./lib/messages.js";

const fields = [
  ["name", labels.name, sample.name],
  ["email", labels.email, sample.email],
  ["country", labels.country, sample.country],
  ["category", labels.category, sample.category],
] as const;

export default function TestApply() {
  const [stories, setStories] = useState(location.pathname === "/stories");
  const [stats, setStats] = useState<Tracker>();
  const [accounts, setAccounts] = useState([0]);
  const [works, setWorks] = useState([0]);
  const serial = useRef(1);
  const last = useRef({ body: "", id: "" });
  const busy = useRef(false);
  const [state, setState] = useState<"ready" | "pending" | "done">("ready");
  const [error, setError] = useState("");
  const [field, setField] = useState("");
  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current || state === "done") return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const value = (key: string) => String(values.get(key) ?? "").trim();
    const data = application.safeParse({
      request_id: crypto.randomUUID(),
      privacy_version: config.privacyVersion,
      consent: values.has("consent"),
      name: value("name"),
      email: value("email"),
      country: value("country"),
      category: value("category"),
      accounts: accounts.map((_, i) => {
        const followers = value(`accounts.${i}.followers`);
        return {
          platform: value(`accounts.${i}.platform`),
          account: value(`accounts.${i}.account`),
          followers: /^\d+$/.test(followers) ? Number(followers) : NaN,
        };
      }),
      works: works.map((_, i) => value(`works.${i}`)),
    });
    if (!data.success) {
      const key = data.error.issues[0].path.join(".");
      setField(key);
      setError(fieldError(key));
      const target = form.elements.namedItem(key);
      if (target instanceof HTMLElement) target.focus();
      return;
    }
    const { request_id, ...payload } = data.data;
    const body = JSON.stringify(payload);
    if (body !== last.current.body) last.current = { body, id: request_id };
    const id = last.current.id;
    busy.current = true;
    setState("pending");
    setError("");
    setField("");
    try {
      stats?.track({ event_name: "form_submit", request_id: id });
      const result = await submitApplication({
        ...payload,
        request_id: id,
        analytics: stats?.identity,
      });
      if (result.ok) {
        setState("done");
        return;
      }
      if (result.reason === "conflict") last.current = { body: "", id: "" };
      setError(failureMessage(result.reason, navigator.onLine));
    } finally {
      busy.current = false;
      setState((s) => (s === "pending" ? "ready" : s));
    }
  }
  function group(
    kind: "accounts" | "works",
    rows: number[],
    update: (rows: number[]) => void,
  ) {
    const label = kind === "accounts" ? "account" : "portfolio link";
    return (
      <>
        {rows.map((id, i) => (
          <fieldset key={id} className="grid gap-2 rounded border p-3">
            <legend>
              {label} {i + 1}
            </legend>
            {(kind === "accounts"
              ? (["platform", "account", "followers"] as const)
              : ([""] as const)
            ).map((part) => {
              const key = part ? `accounts.${i}.${part}` : `works.${i}`;
              return (
                <label key={part}>
                  {part ? labels[part] : labels.work}
                  <input
                    name={key}
                    aria-invalid={field === key}
                    className="block w-full rounded border p-3 aria-invalid:border-red-700"
                    defaultValue={
                      id === 0
                        ? part
                          ? sample.accounts[0][part]
                          : sample.works[0]
                        : ""
                    }
                  />
                </label>
              );
            })}
            {rows.length > 1 && (
              <button
                type="button"
                className="p-3 underline"
                onClick={() => {
                  update(rows.filter((n) => n !== id));
                  setField("");
                  setError("");
                }}
              >
                Remove {label} {i + 1}
              </button>
            )}
          </fieldset>
        ))}
        {rows.length < 10 && (
          <button
            type="button"
            className="p-3 underline"
            onClick={() => update([...rows, serial.current++])}
          >
            Add {label}
          </button>
        )}
      </>
    );
  }
  return (
    <main lang="en" className="mx-auto max-w-xl p-6 text-slate-900">
      {state !== "done" && (
        <button
          type="button"
          disabled={state === "pending"}
          className="py-3 underline"
          aria-pressed={!!stats}
          onClick={() => {
            if (stats) {
              stats.stop();
              setStats(undefined);
            } else {
              const tracker = startTracking();
              tracker.track({
                event_name: stories ? "page_view" : "form_open",
              });
              setStats(tracker);
            }
          }}
        >
          {stats ? "Stop local analytics" : "Allow optional local analytics"}
        </button>
      )}
      {stories ? (
        <Stories
          stats={stats}
          join={() => {
            stats?.track({ event_name: "join_click", entry: "hero" });
            setStories(false);
            history.replaceState(null, "", "/apply" + location.search);
            stats?.track({ event_name: "form_open" });
            window.scrollTo(0, 0);
          }}
        />
      ) : (
        <>
          <h1 className="text-2xl font-bold">
            SeeChina · Local application test
          </h1>
          <p className="my-4 bg-amber-50 p-3">
            仅限虚构数据。提交后保存在本机，不会发送到云端。
          </p>
          {state === "done" ? (
            <section role="status">
              Saved locally. No email will be sent.{" "}
              <a className="underline" href="/apply">
                Start another test
              </a>
            </section>
          ) : (
            <form noValidate onSubmit={send}>
              <fieldset disabled={state === "pending"} className="grid gap-3">
                {fields.map(([key, label, initial]) => (
                  <label key={key}>
                    {label}
                    <input
                      name={key}
                      defaultValue={initial}
                      aria-invalid={field === key}
                      className="block w-full rounded border p-3 aria-invalid:border-red-700"
                    />
                  </label>
                ))}
                {group("accounts", accounts, setAccounts)}
                {group("works", works, setWorks)}
                <label className="py-3">
                  <input type="checkbox" name="consent" /> I agree to store this
                  fictional application locally.
                </label>
                {error && (
                  <p role="alert" className="text-red-800">
                    {error}
                  </p>
                )}
                <button className="rounded bg-blue-900 p-3 text-white">
                  {state === "pending" ? "Saving…" : "Submit test application"}
                </button>
              </fieldset>
            </form>
          )}
        </>
      )}
    </main>
  );
}
