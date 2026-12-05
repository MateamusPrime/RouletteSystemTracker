import type { CloudConfig } from './config'
import type { RecordKind } from './localData'

/**
 * A small client for the two Supabase services sync needs, written against
 * their HTTP APIs with fetch so the app gains no dependency and the single-file
 * build stays small. Auth is passwordless: Supabase emails a one-time code,
 * the user types it in, and the session that comes back is kept in this
 * browser and refreshed before it expires.
 */

export interface AuthSession {
  accessToken: string
  refreshToken: string
  /** Seconds since the epoch. */
  expiresAt: number
  userId: string
  email: string
}

/** A row of the `records` table, as sync reads and writes it. */
export interface RemoteRow {
  kind: RecordKind
  id: string
  data: unknown | null
  deleted: boolean
  client_updated_at: number
  /** Set by the database; absent on rows being pushed. */
  updated_at?: string
}

/** What the sync engine needs from the backend, so tests can fake it. */
export interface CloudApi {
  pull(since: string | null): Promise<RemoteRow[]>
  push(rows: RemoteRow[]): Promise<void>
}

export class CloudError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

type Fetch = typeof fetch

const AUTH_KEY = 'roulette-tracker:cloud-auth'
const PAGE = 500

async function readError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as Record<string, unknown>
    const msg = body.msg ?? body.message ?? body.error_description ?? body.error
    if (typeof msg === 'string' && msg) return msg
  } catch {
    // Fall through to the status text.
  }
  return res.statusText || `Request failed (${res.status})`
}

function toSession(body: Record<string, unknown>, fallbackEmail: string): AuthSession {
  const user = (body.user ?? {}) as Record<string, unknown>
  const expiresIn = typeof body.expires_in === 'number' ? body.expires_in : 3600
  const expiresAt =
    typeof body.expires_at === 'number' ? body.expires_at : Math.floor(Date.now() / 1000) + expiresIn
  if (typeof body.access_token !== 'string' || typeof body.refresh_token !== 'string' || typeof user.id !== 'string') {
    throw new CloudError('The sign-in reply was not understood.', 0)
  }
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresAt,
    userId: user.id,
    email: typeof user.email === 'string' ? user.email : fallbackEmail,
  }
}

export class SupabaseAuth {
  private session: AuthSession | null
  private refreshing: Promise<AuthSession | null> | null = null
  private readonly config: CloudConfig
  private readonly fetchFn: Fetch
  private readonly storage: Storage | null

  constructor(config: CloudConfig, fetchFn: Fetch = (...a) => fetch(...a), storage: Storage | null = localStorage) {
    this.config = config
    this.fetchFn = fetchFn
    this.storage = storage
    this.session = this.load()
  }

  get current(): AuthSession | null {
    return this.session
  }

  private load(): AuthSession | null {
    try {
      const raw = this.storage?.getItem(AUTH_KEY)
      if (!raw) return null
      const s = JSON.parse(raw) as AuthSession & { url?: string }
      // A session belongs to the project that issued it.
      return s.url === this.config.url && typeof s.refreshToken === 'string' ? s : null
    } catch {
      return null
    }
  }

  private store(s: AuthSession | null): void {
    this.session = s
    if (!this.storage) return
    if (s) this.storage.setItem(AUTH_KEY, JSON.stringify({ ...s, url: this.config.url }))
    else this.storage.removeItem(AUTH_KEY)
  }

  private async call(path: string, body: unknown, token?: string): Promise<Response> {
    const headers: Record<string, string> = {
      apikey: this.config.anonKey,
      'Content-Type': 'application/json',
    }
    if (token) headers.Authorization = `Bearer ${token}`
    return this.fetchFn(`${this.config.url}/auth/v1/${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    })
  }

  /** Asks Supabase to email a one-time sign-in code. */
  async sendCode(email: string): Promise<void> {
    const res = await this.call('otp', { email: email.trim(), create_user: true })
    if (!res.ok) throw new CloudError(await readError(res), res.status)
  }

  /** Exchanges the emailed code for a session. */
  async verifyCode(email: string, code: string): Promise<AuthSession> {
    const res = await this.call('verify', { type: 'email', email: email.trim(), token: code.trim() })
    if (!res.ok) throw new CloudError(await readError(res), res.status)
    const s = toSession((await res.json()) as Record<string, unknown>, email.trim())
    this.store(s)
    return s
  }

  /** A current access token, refreshed first if it is about to run out. */
  async accessToken(): Promise<string | null> {
    const s = this.session
    if (!s) return null
    if (s.expiresAt - Date.now() / 1000 > 60) return s.accessToken
    const fresh = await this.refresh()
    return fresh?.accessToken ?? null
  }

  /** Swaps the refresh token for a new session; one refresh at a time. */
  refresh(): Promise<AuthSession | null> {
    this.refreshing ??= (async () => {
      const s = this.session
      if (!s) return null
      try {
        const res = await this.call('token?grant_type=refresh_token', { refresh_token: s.refreshToken })
        if (res.status === 400 || res.status === 401 || res.status === 403) {
          // The refresh token was revoked or used up: the user must sign in again.
          this.store(null)
          return null
        }
        if (!res.ok) throw new CloudError(await readError(res), res.status)
        const next = toSession((await res.json()) as Record<string, unknown>, s.email)
        this.store(next)
        return next
      } finally {
        this.refreshing = null
      }
    })()
    return this.refreshing
  }

  async signOut(): Promise<void> {
    const token = this.session?.accessToken
    this.store(null)
    if (!token) return
    try {
      await this.call('logout', {}, token)
    } catch {
      // Signed out locally either way.
    }
  }
}

/** Reads and writes the `records` table through Supabase's REST API. */
export class SupabaseRecords implements CloudApi {
  private readonly config: CloudConfig
  private readonly auth: SupabaseAuth
  private readonly fetchFn: Fetch

  constructor(config: CloudConfig, auth: SupabaseAuth, fetchFn: Fetch = (...a) => fetch(...a)) {
    this.config = config
    this.auth = auth
    this.fetchFn = fetchFn
  }

  private async request(path: string, init: RequestInit, retried = false): Promise<Response> {
    const token = await this.auth.accessToken()
    if (!token) throw new CloudError('Signed out.', 401)
    const res = await this.fetchFn(`${this.config.url}/rest/v1/${path}`, {
      ...init,
      headers: {
        apikey: this.config.anonKey,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(init.headers as Record<string, string> | undefined),
      },
    })
    if (res.status === 401 && !retried) {
      // The token may have expired between the check and the request.
      if (await this.auth.refresh()) return this.request(path, init, true)
    }
    if (!res.ok) throw new CloudError(await readError(res), res.status)
    return res
  }

  async pull(since: string | null): Promise<RemoteRow[]> {
    const rows: RemoteRow[] = []
    for (let offset = 0; ; offset += PAGE) {
      const q = new URLSearchParams({
        select: 'kind,id,data,deleted,client_updated_at,updated_at',
        order: 'updated_at.asc,kind.asc,id.asc',
        limit: String(PAGE),
        offset: String(offset),
      })
      if (since) q.set('updated_at', `gte.${since}`)
      const res = await this.request(`records?${q}`, { method: 'GET' })
      const page = (await res.json()) as RemoteRow[]
      rows.push(...page)
      if (page.length < PAGE) return rows
    }
  }

  async push(rows: RemoteRow[]): Promise<void> {
    for (let i = 0; i < rows.length; i += PAGE) {
      const batch = rows.slice(i, i + PAGE).map(r => ({
        kind: r.kind,
        id: r.id,
        data: r.data,
        deleted: r.deleted,
        client_updated_at: r.client_updated_at,
      }))
      await this.request('records?on_conflict=user_id,kind,id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(batch),
      })
    }
  }
}
