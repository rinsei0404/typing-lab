import { GoTrueClient, type Session } from '@supabase/auth-js'
import { cloudApi, cloudFetch, type CloudConfig } from './cloud-api'

declare const __CLOUD_CONFIG__: CloudConfig | null
const config = __CLOUD_CONFIG__
export type EmailLink = { type: 'invite' | 'recovery' | 'email'; token: string }
export type AccountIdentity = { id: string; email: string; confirmed: boolean; needsPassword: boolean }

export function takeEmailLink(): EmailLink | undefined {
  if (!location.hash.startsWith('#account&')) return
  const params = new URLSearchParams(location.hash.slice('#account&'.length))
  const type = params.get('type'), token = params.get('token_hash')
  history.replaceState(null, '', location.pathname + location.search + '#account')
  if ((type === 'invite' || type === 'recovery' || type === 'email') && token && /^[a-zA-Z0-9_-]{16,256}$/.test(token)) return { type, token }
}

export function accountError(error: unknown) {
  const e = error as { code?: string; status?: number }
  const code = e?.code
  if (code === 'invalid_credentials') return 'メールアドレスまたはパスワードを確認してください。招待の承認が済んでいるかも確認してください。'
  if (code === 'email_not_confirmed') return 'メールの確認リンクを開いてください。'
  if (code === 'otp_expired' || code === 'access_denied') return 'リンクが期限切れか、使用済みです。新しいリンクを取得してください。'
  if (code === 'email_address_not_authorized') return '標準のメール送信先として許可されたテスト用メールアドレスを使ってください。'
  if (code === 'same_password') return '現在と異なるパスワードを指定してください。'
  if (code === 'weak_password' || code === 'validation_failed') return 'メールアドレスとパスワードの形式を確認してください。'
  if (e?.status === 429 || code?.startsWith('over_')) return '利用制限に達しました。時間をおいて再試行してください。'
  return '認証操作に失敗しました。接続か招待・復旧リンクを確認して再試行してください。'
}

class CloudAuth {
  private session: Session | null = null
  private controller = new AbortController()
  private listeners = new Set<(account: AccountIdentity | null) => void>()
  private leaving = false
  private verifying = false
  private key: string
  private client: GoTrueClient
  readonly ready: Promise<void>

  constructor(private configuration: CloudConfig) {
    this.key = 'typing-lab-auth-v1:' + new URL(configuration.url).hostname + ':' + location.pathname.replace(/index\.html$/, '')
    this.client = new GoTrueClient({ url: configuration.url + '/auth/v1', storageKey: this.key,
      headers: { apikey: configuration.key }, persistSession: true, autoRefreshToken: false, detectSessionInUrl: false,
      flowType: 'pkce', fetch: cloudFetch })
    this.client.onAuthStateChange((_event, session) => { if (!this.leaving && !this.verifying) this.set(session) })
    addEventListener('storage', event => { if (event.key === this.key && event.newValue === null) this.set(null) })
    this.ready = this.client.getSession().then(({ data, error }) => { if (!error) this.set(data.session) })
  }

  get identity(): AccountIdentity | null {
    const user = this.session?.user
    return user ? { id: user.id, email: user.email ?? '', confirmed: !!user.email_confirmed_at && !user.is_anonymous,
      needsPassword: sessionStorage.getItem(this.key + ':password') === user.id } : null
  }

  private set(session: Session | null) {
    if (this.session?.user.id !== session?.user.id) { this.controller.abort(); this.controller = new AbortController() }
    this.session = session
    for (const notify of this.listeners) notify(this.identity)
  }

  watch(notify: (account: AccountIdentity | null) => void) {
    this.listeners.add(notify)
    return () => { this.listeners.delete(notify) }
  }

  async signIn(email: string, password: string) {
    const { error } = await this.client.signInWithPassword({ email, password })
    if (error) throw new Error(accountError(error))
  }

  async signOut() {
    this.leaving = true
    this.set(null)
    sessionStorage.removeItem(this.key + ':password')
    try {
      const { error } = await this.client.signOut({ scope: 'local' })
      if (error) throw new Error('このブラウザからログアウトしました。サーバーには接続できませんでした。')
    } finally {
      localStorage.removeItem(this.key)
      localStorage.removeItem(this.key + '-code-verifier')
      this.leaving = false
    }
  }

  async sendReset(email: string) {
    const redirectTo = location.origin + location.pathname.replace(/index\.html$/, '')
    const { error } = await this.client.resetPasswordForEmail(email, { redirectTo })
    if (error) throw new Error(accountError(error))
  }

  async verify(link: EmailLink) {
    this.verifying = true
    try {
      const { data, error } = await this.client.verifyOtp({ type: link.type, token_hash: link.token })
      if (error || !data.session) throw new Error(accountError(error))
      if (link.type !== 'email') sessionStorage.setItem(this.key + ':password', data.session.user.id)
      this.set(data.session)
    } finally { this.verifying = false }
  }

  async changePassword(password: string) {
    const { error } = await this.client.updateUser({ password })
    if (error) throw new Error(accountError(error))
    sessionStorage.removeItem(this.key + ':password')
    this.set(this.session)
  }

  async api(expected: string, page?: AbortSignal) {
    const account = this.identity
    if (this.leaving || account?.id !== expected || !account.confirmed || account.needsPassword) throw new Error('確認済みのアカウントでログインしてください。')
    const guard = this.controller.signal
    const { data, error } = await this.client.getSession()
    const session = data.session
    if (error || !session || session.user.id !== expected || guard.aborted || this.identity?.id !== expected || page?.aborted)
      throw new Error('アカウントまたは画面が切り替わりました。ログイン状態を確認してください。')
    return cloudApi(this.configuration, { id: expected, token: session.access_token }, page ? AbortSignal.any([guard, page]) : guard)
  }
}

let instance: CloudAuth | undefined
export function getCloudAuth() {
  if (!config || !isSecureContext || !['http:', 'https:'].includes(location.protocol) ||
    typeof CompressionStream === 'undefined' || typeof DecompressionStream === 'undefined') return undefined
  return instance ??= new CloudAuth(config)
}
export type AccountClient = NonNullable<ReturnType<typeof getCloudAuth>>
