import functools
import json
import os
import shutil
import tempfile
import threading
import time
from http.server import ThreadingHTTPServer
from pathlib import Path
from uuid import UUID

from playwright.sync_api import Error, expect, sync_playwright

from browser import APP, clone_play, complete_fast, export_backup, go, select_competition
from cloud_browser import A, B, HOST, MockCloud, StaticHandler, action, sign_in
from cloud_parallel import source_key


def cloud_count(page, n):
    expect(page.locator('#sync-summary .metric').filter(has_text='クラウド').first).to_contain_text(f'{n} 件', timeout=15000)


def open_account(page, mock, uid):
    go(page, 'account')
    sign_in(page, mock.users[uid]['email'], mock.passwords[uid])
    expect(page.locator('#cloud-profile')).to_be_visible(timeout=12000)


def synchronize(page):
    page.get_by_role('button', name='今すぐ同期').click()
    expect(page.locator('#sync-time')).to_contain_text('最終同期', timeout=12000)


def interrupted(page, key='@'):
    go(page, 'home')
    select_competition(page, 'long')
    page.locator('#begin').click()
    expect(page.locator('#current')).to_be_visible()
    page.keyboard.press(key)
    page.keyboard.press('Escape')
    expect(page.locator('.pagehead')).to_contain_text('途中終了 · 保存済み', timeout=15000)


def collection_count(page, stores, owner=A):
    return page.evaluate("""({stores, owner}) => new Promise((resolve, reject) => {
      const open = indexedDB.open('typing-lab-v04' + (owner ? ':account:' + owner : ''), 7);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result, counts = {};
        const tx = db.transaction(stores);
        for (const name of stores) {
          const count = tx.objectStore(name).count();
          count.onsuccess = () => {counts[name] = count.result};
        }
        tx.oncomplete = () => {db.close(); resolve(counts)};
      };
    })""", {'stores': stores, 'owner': owner})


def feed_snapshot(page, owner):
    return page.evaluate("""id => new Promise((resolve,reject) => {
      const open = indexedDB.open('typing-lab-v04:account:' + id,7);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db=open.result, tx=db.transaction(['prefs','cloudCatalog']);
        const mark=tx.objectStore('prefs').get('sync-meta'), rows=tx.objectStore('cloudCatalog').getAll();
        tx.oncomplete=()=>{db.close();resolve({cursor:mark.result?.cursor??0, rows:rows.result})};
      };
    })""",owner)


def wait_snapshot(page, owner, predicate, limit=12):
    deadline = time.monotonic() + limit
    while time.monotonic() < deadline:
        snapshot = feed_snapshot(page,owner)
        if predicate(snapshot):
            return snapshot
        page.wait_for_timeout(100)
    raise AssertionError((owner,snapshot))


def check_cursor(browser, url):
    mock = MockCloud()
    mock.confirmed[A] = True
    mock.passwords[A] = 'test-cursor-a'
    for i in range(1,106):
        mock.seed_overview(A,str(UUID(int=i,version=4)))
    mock.seed_overview(B,str(UUID(int=500,version=4)))
    mock.failed_cursor = 100
    context = browser.new_context()
    context.route(HOST + '/**', mock.handle)
    context.add_init_script("""(() => {
      const originalFetch = window.fetch;
      window.fetch = async (url, opts) => {
        const response = await originalFetch(url, opts);
        if (window.holdFeedPage && String(url).endsWith('/typing_lab_sync_changes') &&
            JSON.parse(opts.body).p_after === 100 && response.ok) {
          await response.clone().json();
          window.feedPageBuffered = true;
          await new Promise(()=>{});
        }
        return response;
      };
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value,key) {
        const request = put.apply(this, arguments);
        if (window.abortFeedCommit && this.name === 'prefs' && key === 'sync-meta' && value.cursor === 105) {
          window.abortFeedCommit = false;
          this.transaction.abort();
          window.feedCommitAborted = true;
        }
        return request;
      };
    })()""")
    page = context.new_page()
    page.goto(url)
    open_account(page,mock,A)
    page.get_by_role('button',name='今すぐ同期').click()
    expect(page.locator('#sync-error')).to_contain_text('通信できません')
    snapshot = feed_snapshot(page,A)
    assert snapshot['cursor'] == len(snapshot['rows']) == 100
    assert mock.cursors[-2:] == [(A,0),(A,100)]

    page.evaluate('window.holdFeedPage = true')
    page.get_by_role('button',name='今すぐ同期').click()
    page.wait_for_function('window.feedPageBuffered === true',timeout=10000)
    with page.expect_event('crash',timeout=10000):
        try:
            page.goto('chrome://crash',timeout=5000)
        except Error:
            pass
    page.close()
    restarted = context.new_page()
    restarted.goto(url+'#account')
    expect(restarted.locator('#cloud-profile')).to_be_visible()
    assert feed_snapshot(restarted,A) == snapshot

    restarted.evaluate('window.abortFeedCommit = true')
    restarted.get_by_role('button',name='今すぐ同期').click()
    restarted.wait_for_function('window.feedCommitAborted === true',timeout=10000)
    assert feed_snapshot(restarted,A) == snapshot

    synchronize(restarted)
    cloud_count(restarted,105)
    full = feed_snapshot(restarted,A)
    assert full['cursor'] == 105 and len({row['id'] for row in full['rows']}) == 105
    assert mock.cursors[1:] == [(A,100)] * 4
    assert not any(method=='GET' and '/storage/' in path for method,path,_ in mock.calls)

    action(restarted,'logout').click()
    expect(restarted.locator('#cloud-login')).to_be_visible()
    sign_in(restarted,mock.users[B]['email'],mock.passwords[B])
    expect(restarted.locator('#cloud-profile')).to_be_visible()
    synchronize(restarted)
    cloud_count(restarted,1)
    assert mock.cursors[-1] == (B,0)
    assert feed_snapshot(restarted,B)['cursor'] == 106 and feed_snapshot(restarted,A) == full
    context.close()
    print('PASS 105-item paging, second-page network failure, renderer crash before apply, transaction rollback and independent account cursors')


def check_checkpoint(browser, url, folder):
    context = browser.new_context(accept_downloads=True)
    page = context.new_page()
    page.goto(url)
    expect(page.locator('#begin')).to_be_enabled()
    page.locator('#begin').click()
    expect(page.locator('#counter')).to_have_text('3')
    page.keyboard.press('Escape')
    expect(page.locator('#notice')).to_contain_text('記録しませんでした')
    assert collection_count(page,['sessions'],owner=None)['sessions'] == 0
    go(page,'settings')
    page.locator('#countdown').select_option('0')
    page.locator('#settings-save').click()
    expect(page.locator('#notice')).to_contain_text('設定を保存しました')
    go(page,'home')
    select_competition(page,'long')
    page.locator('#begin').click()
    expect(page.locator('#current')).to_be_visible()
    for _ in range(4):
        page.keyboard.press(page.locator('#current').inner_text())
    page.keyboard.down(page.locator('#current').inner_text())
    page.evaluate("""() => {
      const open = indexedDB.open('typing-lab-v04', 7);
      open.onsuccess = () => {
        const db = open.result;
        const check = () => {
          const count = db.transaction('drafts').objectStore('drafts').count();
          count.onsuccess = () => {
            window.checkpointWritten = count.result === 1;
            if (window.checkpointWritten) db.close();
            else setTimeout(check,200);
          };
        };
        check();
      };
    }""")
    page.wait_for_function('window.checkpointWritten === true',timeout=12000)
    assert collection_count(page,['drafts','draftEvents'],owner=None) == {'drafts':1,'draftEvents':9}
    with page.expect_event('crash',timeout=10000):
        try:
            page.goto('chrome://crash',timeout=5000)
        except Error:
            pass
    page.close()
    restored = context.new_page()
    restored.goto(url)
    expect(restored.locator('#begin')).to_be_enabled()
    counts = collection_count(restored,['sessions','drafts','draftEvents'],owner=None)
    assert counts == {'sessions':1,'drafts':0,'draftEvents':0}, (counts,restored.evaluate('navigator.locks.query()'))
    go(restored,'completion')
    expect(restored.locator('#completion-data')).to_contain_text('途中終了率100')
    expect(restored.locator('#completion-data')).to_contain_text('復旧')
    restored.locator('[data-completion-play]').click()
    expect(restored.locator('#pb-japanese')).to_be_visible()
    go(restored,'grams')
    restored.locator('#analysis-status').select_option('interrupted')
    expect(restored.locator('#gram-count')).to_be_visible()
    restored.locator('#gram-count').fill('1')
    expect(restored.locator('#gram-table tbody tr').first).to_be_visible()
    go(restored,'settings')
    play, = export_backup(restored,folder/'checkpoint.json')['plays']
    assert play['session']['interruption']['kind'] == 'recovered'
    assert play['session']['k'] == 5 and play['session']['theoretical'] is None
    assert not play['results'][0]['complete'] and play['results'][0]['path']
    press = [event for event in play['events'] if event['judgment'] == 'correct'][-1]
    assert not any(event['type'] == 'keyup' and event['downId'] == press['id'] for event in play['events'])
    context.close()
    print('PASS countdown cancellation, Chromium renderer crash, checkpoint recovery, missing release, incomplete N-gram and replay')


def run(browser, url, folder):
    mock = MockCloud()
    mock.confirmed[A] = True
    mock.passwords[A] = 'local-test-account-A'
    mock.consent[A] = True
    errors = []

    def device():
        context = browser.new_context(accept_downloads=True)
        context.route(HOST + '/**', mock.handle)
        context.on('dialog', lambda dialog: dialog.accept())
        return context

    def app(context):
        page = context.new_page()
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(url)
        return page

    context = device()
    page = app(context)
    go(page, 'settings')
    page.locator('#countdown').select_option('0')
    page.locator('#settings-save').click()
    expect(page.locator('#notice')).to_contain_text('設定を保存しました')
    interrupted(page)
    assert not mock.records
    assert collection_count(page, ['sessions'], owner=None)['sessions'] == 1
    open_account(page,mock,A)
    expect(page.locator('#sync-summary')).to_contain_text('クラウド未同期')
    expect(page.locator('#sync-autoSave')).not_to_be_checked()
    expect(page.locator('#sync-autoSync')).not_to_be_checked()
    assert collection_count(page, ['sessions','syncQueue']) == {'sessions':0,'syncQueue':0}
    interrupted(page)
    assert collection_count(page,['syncQueue'])['syncQueue'] == 0

    go(page,'account')
    page.locator('#sync-autoSave').check()
    page.locator('#sync-autoSync').check()
    assert collection_count(page,['syncQueue'])['syncQueue'] == 0
    go(page,'home')
    select_competition(page,'words')
    page.locator('#begin').click()
    expect(page.locator('#current')).to_be_visible()
    page.keyboard.press('Escape')
    expect(page.locator('#notice')).to_contain_text('記録しませんでした')
    assert collection_count(page,['sessions'])['sessions'] == 1
    page.locator('#begin').click()
    expect(page.locator('#current')).to_be_visible()
    complete_fast(page)
    expect(page.locator('#result-cloud-state')).to_contain_text('クラウド保存完了',timeout=15000)
    key = next(key for key,row in mock.records.items() if row['session']['status'] == 'complete')
    points = mock.records[key]['session']['score']
    assert key[0] == A and points is not None
    go(page,'practice')
    page.locator('#practice-targets').fill('a')
    page.locator('#practice-count').fill('2')
    page.locator('#practice-start').click(timeout=12000)
    expect(page.locator('#current')).to_be_visible(timeout=12000)
    complete_fast(page)
    expect(page.locator('#result-cloud-state')).to_contain_text('クラウド保存完了',timeout=15000)
    assert any(row['session']['mode'] == 'practice' and row['session']['score'] is None for row in mock.records.values())

    context.set_offline(True)
    interrupted(page)
    expect(page.locator('#result-cloud-state')).to_contain_text('クラウド保存待ち')
    assert len(mock.files) == 2
    page.close()
    context.set_offline(False)
    mock.fail = 'upload'
    reload = context.new_page()
    reload.on('pageerror', lambda error: errors.append(str(error)))
    reload.goto(url + '#account')
    peer = context.new_page()
    peer.goto(url + '#account')
    cloud_count(reload,3)
    cloud_count(peer,3)
    peer.close()
    assert len(mock.files) == 3
    first_miss = next((k, row) for k,row in mock.records.items() if row['session']['status']=='interrupted')
    assert first_miss[1]['session']['m'] == 1 and first_miss[1]['session']['k'] == 0
    assert first_miss[1]['session']['interruption']['kind'] == 'explicit'
    assert sum(method == 'POST' and path.endswith(first_miss[0][1]+'.json.gz') for method,path,_ in mock.calls) == 2
    page = reload
    print('PASS opt-in, guest and missed-first-key handling, complete and practice automation, offline reload and interrupted connection retry')

    other_context = device()
    other = app(other_context)
    before = len([call for call in mock.calls if call[0] == 'GET' and '/storage/' in call[1]])
    open_account(other,mock,A)
    synchronize(other)
    cloud_count(other,3)
    expect(other.locator('#sync-summary')).to_contain_text('生ログ未取得3 件')
    assert len([call for call in mock.calls if call[0] == 'GET' and '/storage/' in call[1]]) == before
    go(other,'keys')
    expect(other.locator('#sync-coverage')).to_contain_text('クラウドのみの記録 3 件')
    go(other,'account')
    target = other.locator(f'#sync-catalog tr:has(button[data-id="{key[1]}"])')
    target.get_by_role('button',name='この端末に取得').click()
    expect(target).to_contain_text('取得済み',timeout=15000)
    go(other,'history')
    expect(other.locator('#filtered-best')).to_contain_text('種目自己ベスト')
    expect(other.locator('#history-table')).to_contain_text('完走')
    go(other,'account')
    target.get_by_role('button',name='端末のみ削除').click()
    expect(target).to_contain_text('未取得')
    assert key in mock.records
    target.get_by_role('button',name='この端末に取得').click()
    expect(target).to_contain_text('取得済み')
    target.get_by_role('button',name='クラウドのみ削除').click()
    cloud_count(other,2)
    assert collection_count(other,['sessions'])['sessions'] == 1
    synchronize(page)
    cloud_count(page,2)
    assert collection_count(page,['sessions'])['sessions'] == 4
    assert mock.markers[key]['state'] == 'deleted' and not mock.markers[key]['purge_local']
    partial = other.locator(f'#sync-catalog tr:has(button[data-id="{first_miss[0][1]}"])')
    partial.get_by_role('button',name='この端末に取得').click()
    expect(partial).to_contain_text('取得済み')
    mock.fail = 'delete-stuck'
    partial.get_by_role('button',name='両方から削除').click()
    expect(other.locator('#sync-queue')).to_contain_text('再試行待ち',timeout=12000)
    synchronize(page)
    wait_snapshot(page,A,lambda state:any(row['id']==first_miss[0][1] and row['state']=='deleting' for row in state['rows']))
    assert collection_count(page,['sessions'])['sessions'] == 4
    assert collection_count(other,['sessions'])['sessions'] == 2
    mock.fail = None
    other.get_by_role('button',name='失敗・再試行待ちを再試行').click()
    expect(other.locator('#sync-queue')).not_to_contain_text(first_miss[0][1],timeout=12000)
    synchronize(page)
    wait_snapshot(page,A,lambda state:any(row['id']==first_miss[0][1] and row['state']=='deleted' for row in state['rows']))
    cloud_count(page,1)
    assert collection_count(page,['sessions'])['sessions'] == 3
    assert collection_count(other,['sessions'])['sessions'] == 1

    action(other,'logout').click()
    expect(other.locator('#cloud-login')).to_be_visible()
    sign_in(other,mock.users[B]['email'],mock.passwords[B])
    expect(other.locator('#cloud-profile')).to_be_visible()
    synchronize(other)
    cloud_count(other,0)
    assert collection_count(other,['sessions','syncQueue'],owner=B) == {'sessions':0,'syncQueue':0}
    print('PASS incremental metadata, selected download, unified history, local/cloud/both removal, account separation')

    mock.fail = 'quota'
    interrupted(page)
    expect(page.locator('#result-cloud-state')).to_contain_text('容量上限',timeout=12000)
    interrupted(page)
    expect(page.locator('#result-cloud-state')).to_contain_text('クラウド保存待ち')
    assert len(mock.files) == 1
    go(page,'account')
    page.get_by_role('button', name='失敗・再試行待ちを再試行').click()
    cloud_count(page,3)
    mock.fail = 'auth'
    interrupted(page)
    expect(page.locator('#result-cloud-state')).to_contain_text('ログインし直してください',timeout=12000)
    go(page,'account')
    action(page,'logout').click()
    expect(page.locator('#cloud-login')).to_be_visible()
    sign_in(page,mock.users[A]['email'],mock.passwords[A])
    cloud_count(page,4)

    action(page,'consent').click()
    expect(page.locator('#cloud-message')).to_contain_text('無効にしました')
    interrupted(page)
    expect(page.locator('#result-cloud-state')).to_have_text('端末に保存')
    assert len(mock.files) == 4
    go(page,'account')
    action(page,'consent').click()
    expect(page.locator('#cloud-message')).to_contain_text('有効にしました')
    page.locator('#sync-source').select_option('guest')
    page.locator('#sync-include').check()
    page.locator('#sync-build-preview').click()
    expect(page.locator('#sync-preview')).to_contain_text(mock.users[A]['email'])
    expect(page.locator('#sync-preview')).to_contain_text('新規選択 1 件')
    page.get_by_role('button',name='選択した記録を送信').click()
    cloud_count(page,5)
    expect(page.locator('#sync-groups')).to_contain_text('成功 1')
    assert len(mock.files) == 5
    go(page,'settings')
    saved = export_backup(page,folder/'owned.json')
    assert len(saved['plays']) == 7, len(saved['plays'])
    assert all(p['session']['status']=='complete' or p['session']['theoretical'] is None for p in saved['plays'])
    context.set_offline(True)
    interrupted(page)
    expect(page.locator('#result-cloud-state')).to_contain_text('クラウド保存待ち')
    go(page,'account')
    pending = page.get_by_role('button',name='送信待ちを両方から削除')
    expect(pending).to_have_count(1)
    never_sent = pending.get_attribute('data-id')
    pending.click()
    expect(page.locator('#sync-queue')).to_contain_text('削除処理中')
    context.set_offline(False)
    wait_snapshot(page,A,lambda state:any(row['id']==never_sent and row['state']=='deleted' for row in state['rows']))
    assert (A,never_sent) in mock.markers and (A,never_sent) not in mock.prepare_ids
    assert collection_count(page,['sessions'])['sessions'] == 7

    # A device can first see a historical cloud ID during deletion, with no prior source_id.
    go(page,'settings')
    legacy_source = 'legacy-sync-json-A'
    canonical = source_key(legacy_source)
    sample = saved['plays'][0]
    old_backup = folder/'old-source.json'
    old_backup.write_text(json.dumps({**saved,'plays': [clone_play(sample,id,sample['session']['date'])
                                                      for id in (legacy_source,canonical)]}),encoding='utf8')
    page.locator('#restore-file').set_input_files(old_backup)
    expect(page.locator('#notice')).to_contain_text('復元 2 件')
    old_cloud_id = str(UUID(int=900,version=4))
    mock.mark((A,old_cloud_id),'deleting',True)
    mock.markers[(A,old_cloud_id)]['source_key'] = canonical
    go(page,'account')
    synchronize(page)
    wait_snapshot(page,A,lambda state:any(row['id']==old_cloud_id and row['state']=='deleting' for row in state['rows']))
    assert collection_count(page,['sessions'])['sessions'] == 9
    mock.mark((A,old_cloud_id),'deleted',True)
    synchronize(page)
    wait_snapshot(page,A,lambda state:any(row['id']==old_cloud_id and row['state']=='deleted' for row in state['rows']))
    assert collection_count(page,['sessions'])['sessions'] == 7
    assert not errors, errors
    print('PASS capacity pause, auth recovery, consent withdrawal, explicit guest bulk upload and tombstone for a never-uploaded job')
    other_context.close()
    context.close()


if __name__ == '__main__':
    assert 'typing-lab-test.supabase.co' in APP.read_text(encoding='utf8'), 'Build with the browser fixture first.'
    with sync_playwright() as pw, tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        (folder / 'typing-lab').mkdir()
        shutil.copyfile(APP, folder / 'typing-lab' / 'index.html')
        browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH'),headless=True,args=['--no-sandbox'])
        handler = functools.partial(StaticHandler,directory=tmp)
        with ThreadingHTTPServer(('127.0.0.1',0),handler) as server:
            thread = threading.Thread(target=server.serve_forever,daemon=True)
            thread.start()
            try:
                url = f'http://127.0.0.1:{server.server_port}/typing-lab/'
                run(browser,url,folder)
                check_cursor(browser,url)
                check_checkpoint(browser,url,folder)
            finally:
                server.shutdown()
                thread.join()
                browser.close()
