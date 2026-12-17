import { useEffect, useRef, useState } from "react";
import type { Tracker } from "./tracking.js";
import { fetchVideos, mediaUrl, type Story } from "./lib/api.js";
import { storiesText as text } from "./lib/messages.js";
type Props = { stats?: Tracker };

function Player({
  story,
  stats,
  close,
}: Props & { story: Story; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const modal = dialog.current!;
    const node = video.current!;
    const y = window.scrollY;
    const focus = document.activeElement;
    modal.showModal();
    let play_id = "",
      last = 0,
      watched = 0,
      running = false;
    const video_id = story.id;
    function tick() {
      const now = performance.now();
      if (running && !node.seeking && !document.hidden)
        watched += (now - last) / 1000;
      last = now;
    }
    function flush() {
      if (watched > 0 && play_id)
        stats?.track({
          event_name: "video_watch",
          video_id,
          play_id,
          watched_seconds: watched,
        });
      watched = 0;
    }
    function pause() {
      tick();
      running = false;
      flush();
    }
    function start() {
      if (!stats) return;
      if (!play_id) {
        play_id = crypto.randomUUID();
        stats.track({ event_name: "video_start", video_id, play_id });
      }
      last = performance.now();
      running = true;
    }
    function complete() {
      pause();
      if (play_id)
        stats?.track({ event_name: "video_complete", video_id, play_id });
      play_id = "";
    }
    function visibility() {
      if (document.hidden) pause();
      else if (!node.paused && node.readyState >= 3) start();
    }
    const listeners = {
      playing: start,
      pause,
      waiting: pause,
      seeking: pause,
      ended: complete,
      error: pause,
    };
    for (const [name, fn] of Object.entries(listeners))
      node.addEventListener(name, fn);
    document.addEventListener("visibilitychange", visibility);
    const interval = setInterval(() => {
      tick();
      flush();
    }, 10000);
    return () => {
      clearInterval(interval);
      pause();
      node.pause();
      for (const [name, fn] of Object.entries(listeners))
        node.removeEventListener(name, fn);
      document.removeEventListener("visibilitychange", visibility);
      modal.close();
      window.scrollTo(0, y);
      if (focus instanceof HTMLElement && focus.isConnected)
        focus.focus({ preventScroll: true });
    };
  }, [story, stats]);
  return (
    <dialog
      ref={dialog}
      aria-label={story.title}
      onCancel={close}
      className="m-auto w-11/12 max-w-3xl rounded-xl p-4 backdrop:bg-black/70"
    >
      <button className="p-3 underline" onClick={close}>
        {text.close}
      </button>
      <video
        ref={video}
        className="w-full"
        controls
        playsInline
        autoPlay
        preload="none"
        src={story.media_url ?? mediaUrl(story.media_path)}
        onError={() => setFailed(true)}
      >
        {story.subtitle_path && (
          <track
            kind="captions"
            srcLang="en"
            label="English"
            src={story.subtitle_url ?? mediaUrl(story.subtitle_path)}
            default
          />
        )}
      </video>
      {failed && (
        <p role="alert">
          {text.playbackFailed}{" "}
          <button
            className="p-3 underline"
            onClick={() => {
              setFailed(false);
              video.current?.load();
            }}
          >
            {text.retryPlayback}
          </button>
        </p>
      )}
    </dialog>
  );
}

function Card({
  story,
  stats,
  open,
}: Props & { story: Story; open: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!stats) return;
    let timer: number | undefined,
      visible = false;
    function check() {
      clearTimeout(timer);
      if (visible && !document.hidden)
        timer = window.setTimeout(
          () =>
            stats?.track({
              event_name: "video_impression",
              video_id: story.id,
            }),
          1000,
        );
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        visible = entry.intersectionRatio >= 0.5;
        check();
      },
      { threshold: 0.5 },
    );
    observer.observe(ref.current!);
    document.addEventListener("visibilitychange", check);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [story, stats]);
  // Only show view counts whose source is known.
  const views =
    story.view_count != null && story.view_source
      ? ` · ${story.view_count.toLocaleString("en")} views (${story.view_source})`
      : "";
  return (
    <button ref={ref} className="block w-full py-4 text-left" onClick={open}>
      <img
        className="aspect-video w-full rounded-lg object-cover"
        loading="lazy"
        width={640}
        height={360}
        alt=""
        src={story.cover_url ?? mediaUrl(story.cover_path)}
      />
      {text.play(story.title, story.author)}
      {views}
    </button>
  );
}
export function Stories({ stats, join }: Props & { join: () => void }) {
  const [items, setItems] = useState<Story[]>([]);
  const [active, setActive] = useState<Story>();
  const [page, setPage] = useState(1);
  const [attempt, retry] = useState(0);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  useEffect(() => {
    const controller = new AbortController();
    setState("loading");
    async function load() {
      const first = await fetchVideos(page, 3, controller.signal);
      if (!first.ok) return first.reason !== "aborted" && setState("error");
      const rows = [...first.data];
      // Look one page ahead so Watch More only appears when more exist.
      if (rows.length === 3) {
        const next = await fetchVideos(page + 1, 3, controller.signal);
        if (!next.ok) return next.reason !== "aborted" && setState("error");
        rows.push(...next.data);
      }
      if (controller.signal.aborted) return;
      setItems((old) => [
        ...old,
        ...rows.filter((r) => !old.some((v) => v.id === r.id)),
      ]);
      setState("ready");
    }
    void load();
    return () => controller.abort();
  }, [page, attempt]);
  return (
    <>
      <h1 className="text-2xl font-bold">SeeChina · Creator test</h1>
      <button
        className="my-4 rounded bg-blue-900 p-3 text-white"
        onClick={join}
      >
        Join Us
      </button>
      {items.slice(0, page * 3).map((story) => (
        <Card
          key={story.id}
          story={story}
          stats={stats}
          open={() => setActive(story)}
        />
      ))}
      {state === "loading" && <p role="status">{text.loading}</p>}
      {state === "error" && (
        <p role="alert">
          {text.failed}{" "}
          <button
            className="block p-3 underline"
            onClick={() => retry(attempt + 1)}
          >
            {text.retry}
          </button>
        </p>
      )}
      {state === "ready" && items.length > page * 3 && (
        <button className="p-3 underline" onClick={() => setPage(page + 1)}>
          {text.more}
        </button>
      )}
      {active && (
        <Player
          story={active}
          stats={stats}
          close={() => setActive(undefined)}
        />
      )}
    </>
  );
}
