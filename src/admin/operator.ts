import {
  analyticsReport,
  attachVideoFile,
  createVideo,
  getApplication,
  getVideo,
  listApplications,
  listManagedVideos,
  updateApplicationStatus,
  updateVideo,
  type Identity,
} from "../../cloudbase/functions/admin.js";
import type { Reply } from "../../cloudbase/functions/reply.js";
import { restAdminStore } from "../../cloudbase/functions/rest.js";
import type { AdminStore } from "../../cloudbase/functions/store.js";
import type { Auth } from "./session.js";

export type ListQuery = {
  from?: string;
  until?: string;
  status?: string;
  page?: string;
  size?: number;
};
export type FileKind = "media" | "cover" | "subtitle";

export type OperatorApi = {
  list(query: ListQuery): Promise<Reply>;
  get(id: string): Promise<Reply>;
  // `from` is the status shown to the operator when they chose the change.
  setStatus(id: string, status: string, from: string): Promise<Reply>;
  videos(page: string, size: number): Promise<Reply>;
  video(id: string): Promise<Reply>;
  addVideo(fields: object): Promise<Reply>;
  // `version` is the one shown to the operator when they made the change.
  editVideo(id: string, version: number, changes: object): Promise<Reply>;
  attachFile(
    id: string,
    version: number,
    kind: FileKind,
    file: Blob,
  ): Promise<Reply>;
  // `until` is exclusive.
  analytics(from: string, until: string): Promise<Reply>;
};

// Calls the gateway with the operator's own token, so RLS decides what comes back.
export function operatorApi(
  envId: string,
  auth: Auth,
  f: typeof fetch = (...args) => fetch(...args),
): OperatorApi {
  async function run(
    fn: (connect: () => AdminStore, identity: Identity) => Promise<Reply>,
  ) {
    const before = auth.session();
    const token = await auth.accessToken();
    const after = auth.session();
    const identity: Identity =
      token && after
        ? { kind: "user", userId: after.userId, expiresAtMs: after.expiresAtMs }
        : before
          ? { kind: "expired" }
          : { kind: "anonymous" };
    return fn(() => restAdminStore(envId, token ?? "", f), identity);
  }
  return {
    list: (query) =>
      run((connect, identity) => listApplications(connect, identity, query)),
    get: (id) =>
      run((connect, identity) => getApplication(connect, identity, id)),
    setStatus: (id, status, from) =>
      run((connect, identity) =>
        updateApplicationStatus(connect, identity, id, { status, from }),
      ),
    videos: (page, size) =>
      run((connect, identity) =>
        listManagedVideos(connect, identity, { page, size }),
      ),
    video: (id) => run((connect, identity) => getVideo(connect, identity, id)),
    addVideo: (fields) =>
      run((connect, identity) => createVideo(connect, identity, fields)),
    editVideo: (id, version, changes) =>
      run((connect, identity) =>
        updateVideo(connect, identity, id, { ...changes, version }),
      ),
    attachFile: (id, version, kind, file) =>
      run((connect, identity) =>
        attachVideoFile(connect, identity, id, { kind, version }, file),
      ),
    analytics: (from, until) =>
      run((connect, identity) =>
        analyticsReport(connect, identity, { from, until }),
      ),
  };
}
