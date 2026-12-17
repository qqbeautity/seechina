import { z } from "zod";

const https = z.url().startsWith("https://");
const cloud = z.object({
  VITE_API_BASE: https.refine((v) => !v.endsWith("/")),
  VITE_MEDIA_BASE: https.refine((v) => v.endsWith("/")),
  VITE_PRIVACY_VERSION: z.string().trim().min(1).max(200),
});
const local = {
  apiBase: "",
  mediaBase: "/api/videos/media/",
  privacyVersion: "demo",
};
export type ClientConfig = typeof local;

// Browser config is public; never put secrets in VITE_* variables.
export function clientConfig(
  mode: string,
  env: Record<string, unknown>,
): ClientConfig {
  if (["demo", "test", "integration"].includes(mode)) return local;
  const parsed = cloud.safeParse(env);
  if (!parsed.success) {
    const keys = [...new Set(parsed.error.issues.map((i) => i.path[0]))];
    throw Error(`Missing or invalid public config: ${keys.join(", ")}`);
  }
  return {
    apiBase: parsed.data.VITE_API_BASE,
    mediaBase: parsed.data.VITE_MEDIA_BASE,
    privacyVersion: parsed.data.VITE_PRIVACY_VERSION,
  };
}
export const config = clientConfig(import.meta.env.MODE, import.meta.env);
