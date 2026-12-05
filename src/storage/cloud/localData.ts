import type { CustomSystems } from '../../domain/custom/types'
import type { Session } from '../../domain/types'
import { loadCustomSystems, saveCustomSystems } from '../customStore'
import { loadTableProfiles, saveTableProfiles } from '../tableProfiles'
import type { TableProfile } from '../tableProfiles'

/** The kinds of thing that sync, matching the database's check constraint. */
export type RecordKind = 'session' | 'placement' | 'money' | 'table-profile'

export interface LocalRecord {
  kind: RecordKind
  id: string
  data: unknown
  /** The record's own last-changed time, when it carries one. */
  stamp?: number
}

/** A change to make locally: data null means the record was deleted elsewhere. */
export interface LocalChange {
  kind: RecordKind
  id: string
  data: unknown | null
}

/** What the sync engine needs from local storage, so tests can fake it. */
export interface LocalStore {
  read(): LocalRecord[]
  write(changes: LocalChange[]): void
}

const SESSIONS_KEY = 'roulette-tracker:sessions'

function readSessions(): Session[] {
  try {
    const raw = localStorage.getItem(SESSIONS_KEY)
    const parsed = raw ? (JSON.parse(raw) as Session[]) : []
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function hasId(x: unknown): x is { id: string } {
  return typeof x === 'object' && x !== null && typeof (x as { id?: unknown }).id === 'string'
}

/** Applies upserts and deletions to a list of records keyed by id. */
function patch<T extends { id: string }>(list: T[], changes: LocalChange[]): T[] {
  const byId = new Map(list.map(item => [item.id, item]))
  for (const c of changes) {
    if (c.data === null) byId.delete(c.id)
    else if (hasId(c.data) && c.data.id === c.id) byId.set(c.id, c.data as T)
  }
  return [...byId.values()]
}

/** The browser's localStorage, read and written in the app's own formats. */
export const browserStore: LocalStore = {
  read() {
    const records: LocalRecord[] = []
    for (const s of readSessions()) {
      if (hasId(s)) records.push({ kind: 'session', id: s.id, data: s, stamp: s.updatedAt })
    }
    const customs = loadCustomSystems()
    for (const p of customs.placements) if (hasId(p)) records.push({ kind: 'placement', id: p.id, data: p })
    for (const m of customs.moneys) if (hasId(m)) records.push({ kind: 'money', id: m.id, data: m })
    for (const t of loadTableProfiles()) if (hasId(t)) records.push({ kind: 'table-profile', id: t.id, data: t })
    return records
  },

  write(changes) {
    const of = (kind: RecordKind) => changes.filter(c => c.kind === kind)
    if (of('session').length) {
      localStorage.setItem(SESSIONS_KEY, JSON.stringify(patch(readSessions(), of('session'))))
    }
    if (of('placement').length || of('money').length) {
      const customs = loadCustomSystems()
      const next: CustomSystems = {
        placements: patch(customs.placements, of('placement')),
        moneys: patch(customs.moneys, of('money')),
      }
      saveCustomSystems(next)
    }
    if (of('table-profile').length) {
      saveTableProfiles(patch<TableProfile>(loadTableProfiles(), of('table-profile')))
    }
  },
}
