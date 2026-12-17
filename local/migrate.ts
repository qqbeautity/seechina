import { readdir, readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";

const dir = new URL("../cloudbase/migrations/", import.meta.url);

// Local only. CloudBase applies migrations with `tcb db pg migration`.
export async function migrate(db: PGlite) {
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
