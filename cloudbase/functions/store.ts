import type { Application } from "../../src/application.js";

export type Row = Record<string, unknown>;
export type Stored = Omit<Application, "request_id" | "privacy_version">;
export type ApplicationRow = {
  id: string;
  status: string;
  submitted_at: string | Date;
  form: Row;
};
export type HistoryRow = {
  actor_id: string;
  action: string;
  occurred_at: string | Date;
};
export type VideoRow = {
  id: string;
  title: string;
  author: string;
  author_url: string | null;
  media_path: string | null;
  cover_path: string | null;
  subtitle_path: string | null;
  sort_order: number;
  version: number;
  status: string;
};
export type VideoChanges = Partial<
  Pick<
    VideoRow,
    | "title"
    | "author"
    | "author_url"
    | "sort_order"
    | "media_path"
    | "cover_path"
    | "subtitle_path"
    | "status"
  >
>;

export type DailyCounts = {
  day: string;
  pv: number;
  uv: number;
  starts: number;
  clicks: number;
  submits: number;
  applications: number;
};
// Totals for one date range. Only `applications` covers every applicant; the
// rest count visitors who allowed analytics.
export type Report = {
  applications: number;
  pv: number;
  uv: number;
  impressions: number;
  starts: number;
  completed: number;
  seconds: number;
  clicks: number;
  nav: number;
  hero: number;
  footer: number;
  opens: number;
  submits: number;
  successes: number;
  days: DailyCounts[];
};

// Backend access for the public HTTP function (service_role).
export type Store = {
  // Inserts a new application or returns the one already stored for request_id.
  saveApplication(row: {
    request_id: string;
    form: Stored;
    privacy_version: string;
  }): Promise<{ created: boolean; form: Stored; privacy_version: string }>;
  // Returns how many events were inserted; known event ids are skipped.
  saveEvents(rows: Row[]): Promise<number>;
  publishedVideos(limit: number, offset: number): Promise<Row[]>;
  // Short-lived links to media objects, keyed by object name. Objects that
  // cannot be signed are left out.
  mediaLinks(names: string[]): Promise<Record<string, string>>;
};

// Bound to one operator's own credential, so the database applies its RLS.
export type AdminStore = {
  ownRoles(): Promise<string[]>;
  // from/until are timestamps; until is exclusive.
  applications(filter: {
    from: string;
    until: string;
    status?: string;
    limit: number;
    offset: number;
  }): Promise<ApplicationRow[]>;
  application(id: string): Promise<ApplicationRow | undefined>;
  // Changes only the status, and only while it still equals `from` when given.
  // Resolves false when no row changed.
  setStatus(id: string, to: string, from?: string): Promise<boolean>;
  // Audit entries for one application or video, newest first.
  history(kind: "application" | "video", id: string): Promise<HistoryRow[]>;
  // Videos that are not deleted, in display order.
  videos(limit: number, offset: number): Promise<VideoRow[]>;
  video(id: string): Promise<VideoRow | undefined>;
  addVideo(
    fields: Pick<VideoRow, "title" | "author" | "author_url" | "sort_order">,
  ): Promise<VideoRow>;
  // Changes the row only while it is still at `version`. Resolves undefined
  // when no row changed.
  editVideo(
    id: string,
    version: number,
    changes: VideoChanges,
  ): Promise<VideoRow | undefined>;
  // Stores a new media object and fails instead of replacing an existing one.
  upload(name: string, file: Blob): Promise<void>;
  // A short-lived link to a media object, or undefined if it is missing.
  previewUrl(name: string): Promise<string | undefined>;
  // from/until are timestamps; until is exclusive.
  analytics(from: string, until: string): Promise<Report>;
};

export const videoColumns =
  "id,title,author,author_url,cover_path,media_path,subtitle_path,view_count,view_source,sort_order";
export const applicationColumns = "id,status,submitted_at,form";
export const historyColumns = "actor_id,action,occurred_at";
export const managedVideoColumns =
  "id,title,author,author_url,media_path,cover_path,subtitle_path,sort_order,version,status";
export const mediaBucket = "media";
