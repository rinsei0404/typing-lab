import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { localCloudDatabase } from './cloud-postgres.mjs'
const a = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa'
const b = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb'
const unconfirmed = 'cccccccc-cccc-4ccc-cccc-cccccccccccc'
const playA = 'a1111111-1111-4111-8111-111111111111'
const playB = 'b2222222-2222-4222-8222-222222222222'
const other = 'c3333333-3333-4333-8333-333333333333'
const path = (owner, id) => `${owner}/${id}.json.gz`

test('PostgreSQLのRLS、権限、所有者、部分保存と削除の再試行', async t => {
  const db = await localCloudDatabase()
  t.after(() => db.close())
  await db.query('insert into auth.users values ($1,now()),($2,now()),($3,null)', [a,b,unconfirmed])
  await db.exec('create table public.new_table_probe(id integer)')
  const value = async (sql, args) => Object.values((await db.query(sql,args)).rows[0] ?? {})[0]
  const count = async (relation) => Number(await value('select count(*) from ' + relation))
  const role = async (role, uid = '') => {
    await db.exec('reset role; set role ' + role)
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [uid])
  }
  const profile = (name) => db.query('select public.typing_lab_set_profile($1)', [name])
  const consent = (enabled) => db.query('select public.typing_lab_cloud_consent($1)', [enabled])
  const list = () => value('select public.typing_lab_list_plays(0)')
  const get = (id) => value('select public.typing_lab_get_play($1)',[id])
  const finish = (id, n = 42) => db.query('select public.typing_lab_finish_play($1,$2)',[id,n])
  const startDelete = (id) => value('select public.typing_lab_begin_delete($1)', [id])
  const endDelete = (id) => db.query('select public.typing_lab_finish_delete($1)', [id])
  const insertFile = (uid, id, name = path(uid,id), type = 'application/gzip') => db.query(
    'insert into storage.objects values (\'typing-lab-logs\',$1,$2,$3)', [name,uid,JSON.stringify({ size: 42,mimetype:type })])
  const deleteFile = (name) => db.query("delete from storage.objects where bucket_id = 'typing-lab-logs' and name=$1 returning name", [name])
  const prepare = (id, extra = {}, digest = 'a') => {
    const session = { id, date: 1000, mode: 'custom', status: 'complete', gameVersion: '0.6.0', scoreVersion: '2', romanVersion: '1', score: 123, ...extra }
    const words = [{ id: 'deck:word', text: '例文', reading: 'れいぶん', min: 8, version: 'example', questionMode: 'simple' }]
    const results = [{ sessionId: id, wordId: words[0].id, order: 0, n: 8, path: 'reibunn' }]
    return value('select public.typing_lab_prepare_play($1,$2,$3,$4,$5)',[id,JSON.stringify(session),JSON.stringify(words),JSON.stringify(results),
      JSON.stringify({ raw_sha256:digest.repeat(64), meta_sha256:'b'.repeat(64), format_version:1, raw_bytes:140, event_count:18 })])
  }

  assert.deepEqual(await db.query("select public, file_size_limit::int, allowed_mime_types from storage.buckets where id='typing-lab-logs'").then(x=>x.rows),
    [{ public:false, file_size_limit:2097152, allowed_mime_types:['application/gzip'] }])
  assert.equal(await value("select has_table_privilege('authenticated','public.new_table_probe','select')"), false)
  await role('anon')
  await assert.rejects(list(), /permission denied/)
  await assert.rejects(db.query('select * from public.typing_lab_sessions'), /permission denied/)
  await assert.rejects(insertFile(a,playA), /row-level security/)
  assert.equal(await count('storage.objects'),0)
  await role('authenticated', unconfirmed)
  await assert.rejects(list(), /confirmed account required/)
  assert.equal(await count('public.typing_lab_sessions'),0)

  await role('authenticated', a)
  await profile('テスト A')
  await assert.rejects(prepare(playA), /cloud consent required/)
  await consent(true)
  await assert.rejects(prepare(other,{user_id:b}), /invalid play metadata/)
  assert.equal(await prepare(playA),'pending')
  assert.equal((await list()).saved,0)
  assert.equal(await get(playA),null)
  await assert.rejects(finish(playA), /log object unavailable/)
  await assert.rejects(insertFile(a,other), /row-level security/)
  await assert.rejects(insertFile(b,playA,path(a,playA)), /row-level security/)
  await assert.rejects(insertFile(a,playA,path(b,playA)), /row-level security/)
  await insertFile(a,playA)
  assert.equal(await prepare(playA),'pending')
  await assert.rejects(prepare(playA,{},'f'), /play content differs/)
  await assert.rejects(finish(playA,43), /size mismatch/)
  await finish(playA)
  assert.equal(await prepare(playA),'ready')
  assert.equal((await get(playA)).results[0].wordId,'deck:word')
  assert.equal((await list()).saved,1)
  assert.equal((await db.query("update storage.objects set name='modified' returning name")).rows.length,0)
  assert.equal((await deleteFile(path(a,playA))).rows.length,0)

  await role('authenticated', b)
  await profile('テスト B')
  await consent(true)
  assert.equal(await prepare(playB),'pending')
  await insertFile(b,playB)
  await finish(playB)
  assert.equal(await get(playA),null)
  assert.equal(await startDelete(playA),false)
  assert.equal((await deleteFile(path(a,playA))).rows.length,0)
  assert.equal(await count('storage.objects'),1)
  await assert.rejects(db.query("update public.typing_lab_profiles set display_name='forged'"), /permission denied/)
  await assert.rejects(db.query('insert into public.typing_lab_consents values ($1,\'research\',1,true,now(),now())',[a]), /permission denied/)
  const visible = await db.query('select distinct user_id from public.typing_lab_word_results')
  assert.deepEqual(visible.rows,[{ user_id:b }])

  await role('anon')
  assert.equal(await count('storage.objects'),0)
  await role('authenticated', a)
  await profile('変更済み A')
  assert.equal((await list()).display_name,'変更済み A')
  assert.equal((await list()).rows.find(row=>row.id===playB),undefined)
  await consent(false)
  assert.ok(await get(playA))
  await assert.rejects(prepare(other), /cloud consent required/)
  assert.equal(await startDelete(playA),true)
  assert.equal(await get(playA),null)
  await assert.rejects(endDelete(playA), /log deletion incomplete/)
  assert.equal((await deleteFile(path(a,playA))).rows.length,1)
  assert.equal(await startDelete(playA),true)
  await endDelete(playA)
  await endDelete(playA)
  assert.equal(await count('public.typing_lab_problems'),0)
  assert.equal((await list()).total,0)
  await role('authenticated', b)
  assert.equal((await list()).saved,1)
  assert.equal(await count('public.typing_lab_problems'),1)

  // Apply the additive migration over a populated v0.6.0 database.
  await db.exec('reset role')
  await db.exec(await readFile(new URL('../supabase/migrations/202612020002_typing_lab_sync.sql',import.meta.url),'utf8'))
  const feed = (after = 0) => value('select public.typing_lab_sync_changes($1)',[after])
  const syncDelete = (id,purge) => value('select public.typing_lab_sync_delete($1,$2)',[id,purge])
  await role('anon')
  await assert.rejects(feed(), /permission denied/)
  await assert.rejects(syncDelete(playB,true), /permission denied/)
  await role('authenticated',unconfirmed)
  await assert.rejects(feed(), /confirmed account required/)
  await role('authenticated',b)
  const existing = await feed()
  assert.equal(existing.ready,1)
  assert.equal(existing.bytes,42)
  assert.equal(existing.rows[0].id,playB)
  assert.equal(existing.rows[0].status,'complete')
  assert.equal(existing.rows[0].purge_local,false)
  assert.deepEqual((await feed(existing.rows[0].revision)).rows,[])
  await role('authenticated',a)
  assert.deepEqual((await feed()).rows,[])
  assert.equal(await syncDelete(playB,true),false)
  assert.equal(await count('public.typing_lab_sync'),1)
  assert.equal((await feed()).rows[0].state,'deleted')
  await assert.rejects(db.query("insert into public.typing_lab_sync(user_id,play_id,state) values ($1,$2,'deleted')",[a,other]), /permission denied/)

  await consent(true)
  await assert.rejects(prepare(playB), /play permanently deleted/)
  assert.equal(await prepare(other),'pending')
  await insertFile(a,other)
  await finish(other)
  const saved = (await feed()).rows.find(row=>row.id===other)
  assert.equal(saved.id,other)
  assert.equal(saved.state,'ready')
  assert.equal(await syncDelete(other,false),true)
  const deleting = (await feed(saved.revision)).rows[0]
  assert.equal(deleting.state,'deleting')
  assert.equal(deleting.purge_local,false)
  assert.equal(deleting.source_id,null)
  await assert.rejects(endDelete(other),/log deletion incomplete/)
  assert.equal(await syncDelete(other,true),true)
  const upgraded = (await feed(deleting.revision)).rows[0]
  assert.equal(upgraded.purge_local,false)
  assert.equal(await value('select purge_local from public.typing_lab_sync where play_id=$1',[other]),true)
  assert.equal((await deleteFile(path(a,other))).rows.length,1)
  await endDelete(other)
  const deleted = (await feed(upgraded.revision)).rows[0]
  assert.equal(deleted.state,'deleted')
  assert.equal(deleted.purge_local,true)
  assert.equal(await syncDelete(other,true),false)
  await assert.rejects(prepare(other), /play permanently deleted/)
  await role('authenticated',b)
  assert.equal((await feed()).rows[0].id,playB)
  assert.equal(await startDelete(playB),true)
  await deleteFile(path(b,playB))
  await endDelete(playB)
  assert.equal((await feed()).rows[0].purge_local,false)
  await assert.rejects(prepare(playB),/play permanently deleted/)
  await db.exec('reset role')
  await db.query('delete from auth.users where id=$1',[a])
  assert.equal(await value('select count(*)::int from public.typing_lab_sync where user_id=$1',[a]),0)
})
