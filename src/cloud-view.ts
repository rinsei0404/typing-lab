import { cloudPageSize, type CloudList, type CloudRow } from './cloud-api'
import type { AccountClient, AccountIdentity, EmailLink } from './cloud-auth'
import type { CloudMetadata, CloudPrepared } from './cloud-format'
import { ghostEligible } from './ghost'
import { playModeLabels } from './research-view'
import type { Play, Session } from './types'
import { empty, esc, metric, num, table } from './view'
import { modeLabels } from './words'

type Hooks = {
  consent?: (owner:string,value:boolean)=>Promise<void> | undefined;
  sync?: () => void;
  home: () => void;
  local: (offset: number) => Promise<{ rows: Session[]; total: number }>;
  prepare: (id: string) => Promise<CloudPrepared>;
  decode: (id: string, metadata: CloudMetadata, file: Blob) => Promise<Play>;
  replay: (play: Play, account: string) => void;
  export: (play: Play) => void;
  ghost: (play: Play, id: string) => void;
  ghostLocal: (id: string) => Promise<void>;
}

const stateLabels = { pending: '保存途中', ready: '保存済み', deleting: '削除途中' }
const day = (time: number) => new Date(time).toLocaleString('ja-JP')
const action = (name: string, label: string, id?: string) =>
  `<button type="button" data-cloud="${name}"${id === undefined ? '' : ' data-id="' + esc(id) + '"'}>${label}</button>`
const labelMode = (mode: Session['mode'], discipline: Session['discipline']) => playModeLabels[mode] + (discipline ? ' · ' + modeLabels[discipline] : '')

export function renderAccount(root: HTMLElement, account: AccountClient | undefined, link: EmailLink | undefined, hooks: Hooks) {
  if (!account) {
    root.innerHTML = `<section class="panel"><p>このページはローカル保存で利用できます。クラウド機能を使うには接続情報を設定した HTTPS 版、または localhost 版を開いてください。</p>
      <div class="controls">${action('home', 'ゲームに戻る')}</div></section>`
    root.querySelector('button')!.onclick = hooks.home
    return () => {}
  }
  const screen = new AbortController()
  let identity: AccountIdentity | null = null, initializing = true, busy = false, lastAccount = ''
  let status = '', failed = false, serial = 0, cloudOffset = 0, localOffset = 0
  let cloud: CloudList | undefined, local: Awaited<ReturnType<Hooks['local']>> | undefined
  let activeLink = link
  const signedIn = () => identity?.confirmed && !identity.needsPassword
  const emailField = '<label>メールアドレス<input type="email" name="email" autocomplete="email" maxlength="254" required></label>'
  const paging = (which: 'cloud' | 'local', offset: number, n: number, total: number) => `<div class="stripe cloud-paging">
    ${offset > 0 ? action(which + '-prev', '前へ') : ''}<span>${total ? (offset + 1) + '–' + (offset + n) + ' / ' + total : '0 件'}</span>
    ${offset + n < total ? action(which + '-next', '次へ') : ''}</div>`

  const remoteRows = (rows: CloudRow[]) => table(['プレー日時', 'モード', '参考 Score', '状態', '操作'], rows.map(row => [
    esc(day(row.played_ms)), esc(labelMode(row.mode, row.discipline)), num(row.score), stateLabels[row.state],
    (row.state === 'ready' ? action('replay', '再生', row.id) + ' ' + action('export', 'JSON', row.id) +
      (row.mode === 'competition' && row.status === 'complete' && row.discipline ? ' ' + action('ghost', 'ゴーストを作成', row.id) : '') :
      row.state === 'pending' && cloud?.cloud_enabled ? action('upload', '保存を再試行', row.source_id) : '') + ' ' +
      action('delete', row.state === 'deleting' ? '削除を再試行' : 'クラウドから削除', row.id)
  ]))

  function paint() {
    if (screen.signal.aborted) return
    const login = `<section class="panel"><h2>メールアドレスでログイン</h2>
      <form id="cloud-login" class="controls">${emailField}<label>パスワード<input type="password" name="password" autocomplete="current-password" required></label>
      <button class="primary">ログイン</button></form>
      <p class="hint">新規登録は招待されたテスト用アカウントが対象です。案内メールから登録してください。</p>
      <details><summary>パスワード再設定</summary><form id="cloud-recover" class="controls">${emailField}<button>再設定メールを送信</button></form></details></section>`
    const person = identity ? `<section class="panel"><h2>ログイン情報</h2><p id="cloud-identity">${esc(identity.email)} · ${identity.confirmed ? 'メール確認済み' : 'メール未確認'}</p>
      <div class="controls">${action('logout', 'ログアウト')}</div></section>` : ''
    const password = identity?.needsPassword ? `<section class="panel"><h2>パスワードの設定</h2>
      <form id="cloud-password" class="controls"><label>新しいパスワード（8文字以上）<input type="password" name="password" minlength="8" autocomplete="new-password" required></label>
      <button class="primary">パスワードを保存</button></form></section>` : ''
    const prompt = activeLink ? `<section class="panel"><h2>${activeLink.type === 'invite' ? '招待を承認して登録' : activeLink.type === 'recovery' ? 'パスワード再設定' : 'メールの確認'}</h2>
      <p>このリンクを使うと、リンクに対応するアカウントにログインします。</p><div class="controls">${action('verify', 'リンクを確認')}</div></section>` : ''
    const cloudSection = signedIn() ? `<section class="panel"><h2>クラウド保存</h2>
      <div class="controls">${action('refresh', '一覧を更新')}</div>${cloud ? `<form class="controls" id="cloud-profile">
        <label>表示名<input name="displayName" maxlength="40" value="${esc(cloud.display_name ?? '')}" required></label><button>表示名を保存</button></form>
      <div class="metrics">${metric('クラウド保存', cloud.cloud_enabled ? '有効' : '無効')}${metric('保存済みプレー数', String(cloud.saved))}
        ${metric('最終保存日時', cloud.last_saved ? esc(day(Date.parse(cloud.last_saved))) : '—')}</div>
      <p class="hint">選んだプレーの問題・成績・全打鍵ログをこのアカウントにバックアップします。研究用の提供は無効です。</p>
      <div class="controls">${action('consent', cloud.cloud_enabled ? 'クラウド保存を無効にする' : 'クラウド保存に同意して有効にする')}</div>
      <h3>クラウドのプレー</h3>${cloud.rows.length ? remoteRows(cloud.rows) : empty('クラウドのプレーはありません。')}
      ${paging('cloud', cloudOffset, cloud.rows.length, cloud.total)}
      <h3>この端末のゲスト記録</h3>${!local ? empty('端末の記録を読み込み中…') : !local.rows.length ? empty('端末にプレーがありません。') :
        table(['プレー日時', 'モード', 'Score', '操作'], local.rows.map(s => [esc(day(s.date)), esc(labelMode(s.mode, s.discipline)), num(s.score),
          (cloud?.cloud_enabled ? action('upload', 'このプレーをクラウドへ保存', s.id) : 'クラウド保存は無効') +
          (ghostEligible(s) ? ' ' + action('ghost-local', 'ゴーストを作成', s.id) : '')]))}
      ${local ? paging('local', localOffset, local.rows.length, local.total) : ''}` : empty('一覧を更新すると保存状態を確認できます。')}</section>` : ''
    root.innerHTML = `<div class="controls">${action('home', 'ローカル保存で遊ぶ')}</div>
      <p id="cloud-message" ${failed ? 'class="danger" role="alert"' : 'role="status"'}>${esc(status || (busy ? '処理中…' : ''))}</p>
      ${initializing ? empty('認証状態を確認中…') : prompt + (identity ? person + password + (!activeLink ? cloudSection : '') : login)}`
    if (busy) for (const element of root.querySelectorAll<HTMLButtonElement>('button:not([data-cloud=home])')) element.disabled = true
  }

  async function loadCloud(id: string) {
    const api = await account!.api(id, screen.signal)
    const [remote, device] = await Promise.all([api.list(cloudOffset), hooks.local(localOffset)])
    if (identity?.id !== id || screen.signal.aborted) return
    if (!remote.rows.length && cloudOffset) { cloudOffset = Math.max(0, cloudOffset - cloudPageSize); return loadCloud(id) }
    await hooks.consent?.(id,remote.cloud_enabled)
    if (identity?.id !== id || screen.signal.aborted) return
    cloud = remote; local = device
    await hooks.consent?.(id,remote.cloud_enabled)
  }

  async function run(callback: () => Promise<string | void>, progress = '') {
    if (busy || screen.signal.aborted) return
    const token = ++serial
    busy = true; failed = false; status = progress; paint()
    try {
      const done = await callback()
      if (token === serial) status = done ?? ''
    } catch (error) {
      if (token === serial) { failed = true; status = error instanceof Error ? error.message : '操作に失敗しました。' }
    } finally {
      if (token === serial) { busy = false; paint() }
    }
  }

  function refreshIdentity(next: AccountIdentity | null) {
    if (screen.signal.aborted) return
    const key = next ? next.id + ':' + next.confirmed + ':' + next.needsPassword : ''
    const changed = key !== lastAccount
    lastAccount = key
    identity = next
    if (!changed) return
    cloud = undefined; local = undefined; cloudOffset = 0; localOffset = 0
    if (!initializing) {
      paint()
      // SDK callbacks run inside its auth lock. Do not call getSession from the callback.
      if (next && signedIn() && !activeLink) setTimeout(() => {
        if (!busy && identity?.id === next.id && !cloud) void run(() => loadCloud(next.id))
      }, 0)
    }
  }

  const stop = account.watch(refreshIdentity)
  void account.ready.then(() => {
    if (screen.signal.aborted) return
    refreshIdentity(account.identity); initializing = false; paint()
    if (identity && signedIn() && !activeLink) void run(() => loadCloud(identity!.id))
  }, () => { initializing = false; failed = true; status = '認証状態を確認できませんでした。'; paint() })

  root.onsubmit = event => {
    event.preventDefault()
    const form = event.target as HTMLFormElement
    const data = new FormData(form)
    form.reset()
    const email = String(data.get('email') ?? '').trim(), password = String(data.get('password') ?? '')
    if (form.id === 'cloud-login') void run(async () => {
      await account.signIn(email, password)
      if (identity && signedIn()) await loadCloud(identity.id)
      return 'ログインしました。'
    })
    if (form.id === 'cloud-recover') void run(async () => {
      await account.sendReset(email)
      return '利用可能なアカウントの場合、再設定メールが届きます。'
    })
    if (form.id === 'cloud-password') void run(async () => {
      await account.changePassword(password)
      if (identity && signedIn()) await loadCloud(identity.id)
      return 'パスワードを保存しました。'
    })
    if (form.id === 'cloud-profile' && identity) {
      const id = identity.id, name = String(data.get('displayName') ?? '').trim()
      if (!name || Array.from(name).length > 40 || /[\x00-\x1f\x7f]/.test(name)) {
        failed = true; status = '表示名は1〜40文字で指定してください。'; paint(); return
      }
      void run(async () => { await (await account.api(id, screen.signal)).profile(name); await loadCloud(id); return '表示名を保存しました。' })
    }
  }

  root.onclick = event => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-cloud]')
    if (!button) return
    const { cloud: name, id = '' } = button.dataset
    if (name === 'home') { hooks.home(); return }
    if (busy) return
    if (name === 'verify' && activeLink) {
      const selected = activeLink
      if (identity && !confirm('現在のセッションから、リンクのアカウントに切り替えますか？')) return
      void run(async () => {
        await account.verify(selected)
        activeLink = undefined
        if (identity && signedIn()) await loadCloud(identity.id)
        return selected.type === 'invite' ? 'メールを確認しました。パスワードを設定してください。' : 'リンクを確認しました。'
      })
      return
    }
    if (name === 'logout') { void run(async () => { await account.signOut(); activeLink = undefined; return 'ログアウトしました。' }); return }
    if (!identity || !signedIn()) return
    const owner = identity
    if (name === 'refresh') void run(() => loadCloud(owner.id))
    if (name === 'cloud-prev' || name === 'cloud-next' || name === 'local-prev' || name === 'local-next') {
      const step = name.endsWith('-prev') ? -cloudPageSize : cloudPageSize
      if (name.startsWith('cloud')) cloudOffset = Math.max(0, cloudOffset + step)
      else localOffset = Math.max(0, localOffset + step)
      void run(() => loadCloud(owner.id))
    }
    if (name === 'consent' && cloud) {
      const enabled = !cloud.cloud_enabled
      if (enabled && !confirm('選んだプレーの問題・成績・打鍵生ログをこのアカウントへ送信できるようにします。クラウド保存に同意しますか？')) return
      void run(async () => { if (!enabled) await hooks.consent?.(owner.id,false); await (await account.api(owner.id, screen.signal)).consent(enabled); await loadCloud(owner.id);
        return enabled ? 'クラウド保存を有効にしました。' : 'クラウド保存を無効にしました。保存済みの記録はこの画面から管理できます。' })
    }
    if (name === 'upload' && cloud?.cloud_enabled && confirm('選択したプレーを「' + owner.email + '」のクラウドへ保存しますか？')) {
      void run(async () => {
        const upload = async () => {
          const api = await account.api(owner.id, screen.signal)
          return api.save(await hooks.prepare(id),hooks.decode)
        }
        const outcome = navigator.locks ? await navigator.locks.request('typing-lab:sync:' + owner.id,{signal:screen.signal},upload) : await upload()
        hooks.sync?.()
        await loadCloud(owner.id)
        return outcome === 'exists' ? 'このプレーは保存済みです。' : 'クラウドに保存しました。'
      }, 'ログを圧縮して保存中…')
    }
    if (name === 'delete' && confirm('このプレーのクラウドにある成績とログを削除しますか？')) void run(async () => {
      const remove = async () => (await account.api(owner.id, screen.signal)).remove(id)
      if (navigator.locks) await navigator.locks.request('typing-lab:sync:' + owner.id,{signal:screen.signal},remove)
      else await remove()
      hooks.sync?.(); await loadCloud(owner.id); return 'クラウドから削除しました。'
    })
    if (name === 'ghost-local') { void run(() => hooks.ghostLocal(id)); return }
    if (name === 'replay' || name === 'export' || name === 'ghost') void run(async () => {
      const { metadata, file } = await (await account.api(owner.id, screen.signal)).get(id)
      const play = await hooks.decode(id, metadata, file)
      if (identity?.id !== owner.id || screen.signal.aborted) return
      if (name === 'replay') hooks.replay(play, owner.id)
      else if (name === 'ghost') hooks.ghost(play, id)
      else { hooks.export(play); return 'バックアップ JSON を出力しました。' }
    }, 'ログを取得して検証中…')
  }

  paint()
  return () => { screen.abort(); stop(); root.onclick = root.onsubmit = null }
}
