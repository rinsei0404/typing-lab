import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

const migration = await readFile(new URL('../supabase/migrations/202612020001_typing_lab_cloud.sql', import.meta.url), 'utf8')

export async function localCloudDatabase() {
  const db = await PGlite.create()
  try {
    // Supabase-managed relations are represented locally. PostgreSQL executes the actual migration and RLS.
    await db.exec(await readFile(new URL('./cloud-fixture.sql', import.meta.url), 'utf8'))
    await db.exec(migration)
    return db
  } catch (error) { await db.close(); throw error }
}
