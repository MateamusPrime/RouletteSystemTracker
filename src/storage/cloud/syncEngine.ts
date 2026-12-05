import type { LocalChange, LocalStore, RecordKind } from './localData'
import type { CloudApi, RemoteRow } from './supabase'

/**
 * Two-way sync between this browser's saved data and the user's rows in the
 * cloud, one record (a session, a custom system, a table profile) at a time.
 *
 * The ledger remembers, per record, what was last agreed with the cloud and
 * when it last changed. Each run:
 *  1. compares local storage with the ledger to find local edits and deletions
 *     (a deletion becomes a tombstone so other devices delete it too);
 *  2. pulls rows changed in the cloud since the last run and applies any that
 *     are newer than the local copy;
 *  3. pushes the local edits the cloud has not seen.
 * When both sides changed the same record, the later edit wins.
 */

export interface LedgerEntry {
  /** Stable JSON of the record as last seen; empty for a deletion. */
  json: string
  /** When this version was made (ms since the epoch), on whichever device. */
  at: number
  /** Changed here and not yet pushed. */
  dirty: boolean
  deleted: boolean
}

export interface Ledger {
  userId: string
  /** The newest cloud `updated_at` already pulled. */
  cursor: string | null
  entries: Record<string, LedgerEntry>
}

export interface LedgerStore {
  load(): Ledger | null
  save(ledger: Ledger): void
}

export interface SyncResult {
  /** Records changed here because of edits made elsewhere. */
  pulled: LocalChange[]
  pushed: number
}

/** Rows pulled again on purpose, in case two writes landed in the same instant. */
const OVERLAP_MS = 5000

const keyOf = (kind: RecordKind, id: string) => `${kind}:${id}`

function splitKey(key: string): { kind: RecordKind; id: string } {
  const i = key.indexOf(':')
  return { kind: key.slice(0, i) as RecordKind, id: key.slice(i + 1) }
}

/** JSON with object keys sorted, so the same record always compares equal. */
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  )
}

function rewind(cursor: string): string {
  const t = Date.parse(cursor)
  return Number.isNaN(t) ? cursor : new Date(t - OVERLAP_MS).toISOString()
}

export class SyncEngine {
  private readonly local: LocalStore
  private readonly api: CloudApi
  private readonly ledgers: LedgerStore
  private readonly now: () => number

  constructor(local: LocalStore, api: CloudApi, ledgers: LedgerStore, now: () => number = Date.now) {
    this.local = local
    this.api = api
    this.ledgers = ledgers
    this.now = now
  }

  async sync(userId: string): Promise<SyncResult> {
    const saved = this.ledgers.load()
    // A ledger describes one account's data; another account starts afresh.
    const ledger: Ledger =
      saved && saved.userId === userId ? saved : { userId, cursor: null, entries: {} }
    const entries = ledger.entries

    // 1. Local edits and deletions since the last run.
    const seen = new Set<string>()
    for (const rec of this.local.read()) {
      const key = keyOf(rec.kind, rec.id)
      seen.add(key)
      const json = stableJson(rec.data)
      const entry = entries[key]
      if (!entry) {
        // Unknown to the cloud as far as we know: date it by its own stamp so a
        // newer copy from another device still wins over an old local one.
        entries[key] = { json, at: rec.stamp ?? 1, dirty: true, deleted: false }
      } else if (entry.deleted || entry.json !== json) {
        entries[key] = { json, at: Math.max(this.now(), entry.at + 1, rec.stamp ?? 0), dirty: true, deleted: false }
      }
    }
    for (const [key, entry] of Object.entries(entries)) {
      if (!seen.has(key) && !entry.deleted) {
        entries[key] = { json: '', at: Math.max(this.now(), entry.at + 1), dirty: true, deleted: true }
      }
    }
    this.ledgers.save(ledger)

    // 2. Pull what changed in the cloud.
    const rows = await this.api.pull(ledger.cursor ? rewind(ledger.cursor) : null)
    const pulled: LocalChange[] = []
    let cursor = ledger.cursor
    for (const row of rows) {
      if (row.updated_at && (!cursor || row.updated_at > cursor)) cursor = row.updated_at
      const key = keyOf(row.kind, row.id)
      const entry = entries[key]
      const at = Number(row.client_updated_at) || 0
      const json = row.deleted ? '' : stableJson(row.data)
      if (entry) {
        if (entry.json === json && entry.deleted === row.deleted) {
          // Same version on both sides; nothing left to push if it is no newer here.
          if (entry.at <= at) entries[key] = { ...entry, at, dirty: false }
          continue
        }
        if (entry.at >= at) continue // ours is newer; it is pushed below
      } else if (row.deleted) {
        // Deleted elsewhere before this device ever had it.
        entries[key] = { json: '', at, dirty: false, deleted: true }
        continue
      }
      entries[key] = { json, at, dirty: false, deleted: row.deleted }
      pulled.push({ kind: row.kind, id: row.id, data: row.deleted ? null : row.data })
    }
    if (pulled.length) this.local.write(pulled)
    ledger.cursor = cursor
    this.ledgers.save(ledger)

    // 3. Push what the cloud has not seen.
    const dirty = Object.entries(entries).filter(([, e]) => e.dirty)
    const out: RemoteRow[] = dirty.map(([key, e]) => {
      const { kind, id } = splitKey(key)
      return { kind, id, data: e.deleted ? null : JSON.parse(e.json), deleted: e.deleted, client_updated_at: e.at }
    })
    if (out.length) {
      await this.api.push(out)
      // Saved fresh in case another run changed an entry meanwhile.
      const latest = this.ledgers.load() ?? ledger
      for (const [key, e] of dirty) {
        const now = latest.entries[key]
        if (now && now.at === e.at && now.json === e.json) now.dirty = false
      }
      this.ledgers.save(latest)
    }
    return { pulled, pushed: out.length }
  }
}

const LEDGER_KEY = 'roulette-tracker:cloud-ledger'

export const browserLedger: LedgerStore = {
  load() {
    try {
      const raw = localStorage.getItem(LEDGER_KEY)
      return raw ? (JSON.parse(raw) as Ledger) : null
    } catch {
      return null
    }
  },
  save(ledger) {
    localStorage.setItem(LEDGER_KEY, JSON.stringify(ledger))
  },
}

export function forgetLedger(): void {
  localStorage.removeItem(LEDGER_KEY)
}
