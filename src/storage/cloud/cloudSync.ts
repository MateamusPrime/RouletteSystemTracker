import type { CloudConfig } from './config'
import { browserStore } from './localData'
import type { LocalChange } from './localData'
import { CloudError, SupabaseAuth, SupabaseRecords } from './supabase'
import { SyncEngine, browserLedger, forgetLedger } from './syncEngine'

export type CloudState =
  | { phase: 'off' } // no backend configured: the app is local only
  | { phase: 'signed-out' }
  | { phase: 'syncing'; email: string; lastSync: number | null }
  | { phase: 'synced'; email: string; lastSync: number }
  | { phase: 'error'; email: string; lastSync: number | null; message: string }

const DEBOUNCE_MS = 2500

/**
 * Runs sync for the app: one run at a time, soon after local changes, when the
 * tab regains focus or the network returns, and on a timer. It never blocks
 * the app; when offline or signed out, everything keeps working locally.
 */
export class CloudSync {
  readonly auth: SupabaseAuth
  private readonly engine: SyncEngine
  private readonly onState: (s: CloudState) => void
  private readonly onPulled: (changes: LocalChange[]) => void
  private state: CloudState
  private running: Promise<void> | null = null
  private again = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private lastSync: number | null = null
  private disposed = false

  constructor(config: CloudConfig, onState: (s: CloudState) => void, onPulled: (changes: LocalChange[]) => void) {
    this.auth = new SupabaseAuth(config)
    this.engine = new SyncEngine(browserStore, new SupabaseRecords(config, this.auth), browserLedger)
    this.onState = onState
    this.onPulled = onPulled
    this.state = this.auth.current ? { phase: 'syncing', email: this.auth.current.email, lastSync: null } : { phase: 'signed-out' }
  }

  get current(): CloudState {
    return this.state
  }

  private set(s: CloudState) {
    this.state = s
    if (!this.disposed) this.onState(s)
  }

  /** Syncs now, or right after the run in progress. */
  syncNow(): Promise<void> {
    if (this.running) {
      this.again = true
      return this.running
    }
    this.running = this.run().finally(() => {
      this.running = null
      if (this.again && !this.disposed) {
        this.again = false
        void this.syncNow()
      }
    })
    return this.running
  }

  /** Syncs after a short pause, so a burst of spins makes one request. */
  nudge(): void {
    if (this.disposed || !this.auth.current) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.syncNow()
    }, DEBOUNCE_MS)
  }

  private async run(): Promise<void> {
    const session = this.auth.current
    if (!session || this.disposed) {
      this.set({ phase: 'signed-out' })
      return
    }
    this.set({ phase: 'syncing', email: session.email, lastSync: this.lastSync })
    try {
      const result = await this.engine.sync(session.userId)
      this.lastSync = Date.now()
      if (result.pulled.length && !this.disposed) this.onPulled(result.pulled)
      this.set({ phase: 'synced', email: session.email, lastSync: this.lastSync })
    } catch (err) {
      if (!this.auth.current) {
        this.set({ phase: 'signed-out' })
        return
      }
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false
      const message = offline
        ? 'Offline. Your changes are saved here and will sync when you are back online.'
        : err instanceof CloudError || err instanceof Error
          ? err.message
          : 'Sync failed.'
      this.set({ phase: 'error', email: session.email, lastSync: this.lastSync, message })
    }
  }

  async sendCode(email: string): Promise<void> {
    await this.auth.sendCode(email)
  }

  async verifyCode(email: string, code: string): Promise<void> {
    await this.auth.verifyCode(email, code)
    await this.syncNow()
  }

  async signOut(): Promise<void> {
    await this.auth.signOut()
    // Local data stays; the next sign-in compares it against the cloud afresh.
    forgetLedger()
    this.set({ phase: 'signed-out' })
  }

  dispose(): void {
    this.disposed = true
    if (this.timer) clearTimeout(this.timer)
  }
}
