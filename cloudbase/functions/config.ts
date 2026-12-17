import { z } from "zod";

const origin = z.string().refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === value;
  } catch {
    return false;
  }
});
const schema = z.object({
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\/\S+$/),
  ALLOWED_ORIGINS: z
    .string()
    .transform((v) =>
      v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    )
    .pipe(z.array(origin).min(1)),
  PRIVACY_VERSION: z.string().trim().min(1).max(200),
  PORT: z.coerce.number().int().min(1).max(65535).default(9000),
});
export type ServerConfig = {
  databaseUrl: string;
  origins: string[];
  privacyVersion: string;
  port: number;
};

// Errors name the variables only; values may be secrets.
export function serverConfig(
  env: Record<string, string | undefined>,
): ServerConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const keys = [
      ...new Set(parsed.error.issues.map((i) => String(i.path[0]))),
    ];
    throw Error(`Missing or invalid server config: ${keys.join(", ")}`);
  }
  return {
    databaseUrl: parsed.data.DATABASE_URL,
    origins: parsed.data.ALLOWED_ORIGINS,
    privacyVersion: parsed.data.PRIVACY_VERSION,
    port: parsed.data.PORT,
  };
}
