import type { Application } from "../../src/application.js";

export type Row = Record<string, unknown>;
export type Stored = Omit<Application, "request_id" | "privacy_version">;
export type ApplicationRow = {
  id: string;
  status: string;
  submitted_at: string | Date;
  form: Row;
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
};

export const videoColumns =
  "id,title,author,author_url,cover_path,media_path,subtitle_path,view_count,view_source,sort_order";
export const applicationColumns = "id,status,submitted_at,form";
