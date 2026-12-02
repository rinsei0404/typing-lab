import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

const migration = await readFile(new URL('../supabase/migrations/202612020001_typing_lab_cloud.sql', import.meta.url), 'utf8')

export async function localCloudDatabase() {
  const db = await PGlite.create()
  try {
    // Supabase-managed relations are represented locally. PostgreSQL executes the actual migration and RLS.
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create schema auth; create schema storage;
      create table auth.users(id uuid primary key, email_confirmed_at timestamptz);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
      $$;
      grant usage on schema auth,storage to authenticated,anon;
      create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
      create table storage.objects(bucket_id text references storage.buckets, name text, owner_id text, metadata jsonb, primary key (bucket_id,name));
      alter table storage.objects enable row level security;
      grant select,insert,update,delete on storage.objects to authenticated,anon;
      create policy old_permissive_policy on storage.objects using (true) with check (true);
      alter default privileges for role postgres in schema public grant all on tables to anon, authenticated, service_role;
    `)
    await db.exec(migration)
    return db
  } catch (error) { await db.close(); throw error }
}
