import { application } from "../../src/application.js";
import type { Application } from "../../src/application.js";

// The persistent adapter must insert or return the existing row atomically.
export type Insert = (
  data: Application,
) => Promise<{ created: boolean; original: Application }>;
export async function submit(
  input: unknown,
  insert: Insert,
  privacyVersion: string,
) {
  const parsed = application.safeParse(input);
  if (!parsed.success || parsed.data.privacy_version !== privacyVersion)
    return { status: 422 };
  const { created, original } = await insert(parsed.data);
  if (
    !created &&
    JSON.stringify(application.parse(original)) !== JSON.stringify(parsed.data)
  )
    return { status: 409 };
  return { status: created ? 201 : 200, request_id: original.request_id };
}

// Only accept server-verified identity and fresh staff data, never HTTP input.
export function canReadApplications(
  staff: null | { expiresAtMs: number; enabled: boolean; roles: string[] },
) {
  return (
    !!staff &&
    staff.enabled &&
    staff.expiresAtMs > Date.now() &&
    staff.roles.includes("applications.read")
  );
}

export function canManageApplications(
  staff: null | { expiresAtMs: number; enabled: boolean; roles: string[] },
) {
  return (
    canReadApplications(staff) && staff!.roles.includes("applications.manage")
  );
}
