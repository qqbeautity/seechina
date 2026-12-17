import { readdir, readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";

const dir = new URL("../cloudbase/migrations/", import.meta.url);

// CloudBase provides these gateway roles, auth helpers and storage tables;
// PGlite does not. The storage tables keep only the columns this app uses.
const builtins = `DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS text LANGUAGE sql STABLE
  AS $fn$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '') $fn$;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
CREATE SCHEMA IF NOT EXISTS storage;
CREATE TABLE IF NOT EXISTS storage.buckets(id text PRIMARY KEY, name text NOT NULL UNIQUE,
  public boolean DEFAULT false, file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE IF NOT EXISTS storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket_id text REFERENCES storage.buckets(id), name text, owner_id text, metadata jsonb,
  created_at timestamptz DEFAULT now(), UNIQUE (bucket_id, name));
ALTER TABLE storage.buckets ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
GRANT ALL ON storage.buckets, storage.objects TO anon, authenticated, service_role;`;

// Local only. CloudBase applies migrations with `tcb db pg migration`.
export async function migrate(db: PGlite) {
  await db.exec(builtins);
  await db.exec(
    "CREATE TABLE IF NOT EXISTS public.local_migrations(name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
  );
  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  const applied = new Set(
    (
      await db.query<{ name: string }>(
        "SELECT name FROM public.local_migrations",
      )
    ).rows.map((r) => r.name),
  );
  const removed = [...applied].filter((name) => !files.includes(name));
  if (removed.length)
    throw Error(
      `Local store was built from removed migrations (${removed.join(", ")}); delete .seechina-local/ and restart.`,
    );
  // Stores created before this runner contain only the first migration.
  if (
    !applied.size &&
    (await db.query("SELECT 1 FROM pg_namespace WHERE nspname='seechina'")).rows
      .length
  ) {
    await db.query("INSERT INTO public.local_migrations(name) VALUES($1)", [
      files[0],
    ]);
    applied.add(files[0]);
  }
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(new URL(file, dir), "utf8");
    await db.transaction(async (t) => {
      await t.exec(sql);
      await t.query("INSERT INTO public.local_migrations(name) VALUES($1)", [
        file,
      ]);
    });
  }
}
