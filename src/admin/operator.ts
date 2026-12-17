import {
  getApplication,
  listApplications,
  updateApplicationStatus,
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

export type OperatorApi = {
  list(query: ListQuery): Promise<Reply>;
  get(id: string): Promise<Reply>;
  // `from` is the status shown to the operator when they chose the change.
  setStatus(id: string, status: string, from: string): Promise<Reply>;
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
  };
}
