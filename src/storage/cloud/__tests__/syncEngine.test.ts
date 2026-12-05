import { describe, expect, it } from 'vitest'
import type { LocalChange, LocalRecord, LocalStore } from '../localData'
import type { CloudApi, RemoteRow } from '../supabase'
import { SyncEngine, stableJson } from '../syncEngine'
import type { Ledger, LedgerStore } from '../syncEngine'

/** One user's rows, behaving like the table and its trigger. */
class FakeCloud implements CloudApi {
  rows = new Map<string, RemoteRow>()
  private tick = 0
  pushes = 0
  async pull(since: string | null) {
    return [...this.rows.values()]
      .filter(r => !since || (r.updated_at ?? '') >= since)
      .sort((a, b) => (a.updated_at! < b.updated_at! ? -1 : 1))
      .map(r => structuredClone(r))
  }
  async push(rows: RemoteRow[]) {
    this.pushes++
    for (const r of rows) {
      const key = `${r.kind}:${r.id}`
      const old = this.rows.get(key)
      // The trigger keeps the newer edit when an older one arrives late.
      if (old && old.client_updated_at > r.client_updated_at) continue
      this.tick++
      const updated_at = new Date(Date.UTC(2026, 0, 1, 0, 0, this.tick)).toISOString()
      this.rows.set(key, { ...structuredClone(r), updated_at })
    }
  }
}

/** One device's saved data and sync ledger. */
class Device implements LocalStore, LedgerStore {
  records = new Map<string, LocalRecord>()
  ledger: Ledger | null = null
  clock: number
  engine: SyncEngine
  constructor(cloud: CloudApi, start = 1000) {
    this.clock = start
    this.engine = new SyncEngine(this, cloud, this, () => this.clock)
  }
  read() {
    return [...this.records.values()].map(r => structuredClone(r))
  }
  write(changes: LocalChange[]) {
    for (const c of changes) {
      const key = `${c.kind}:${c.id}`
      if (c.data === null) this.records.delete(key)
      else this.records.set(key, { kind: c.kind, id: c.id, data: structuredClone(c.data) })
    }
  }
  load() {
    return this.ledger ? structuredClone(this.ledger) : null
  }
  save(l: Ledger) {
    this.ledger = structuredClone(l)
  }
  put(kind: LocalRecord['kind'], id: string, data: unknown, stamp?: number) {
    this.records.set(`${kind}:${id}`, { kind, id, data, stamp })
  }
  get(kind: LocalRecord['kind'], id: string) {
    return this.records.get(`${kind}:${id}`)?.data
  }
  sync() {
    this.clock += 10
    return this.engine.sync('user-1')
  }
}

describe('SyncEngine', () => {
  it('copies a new record from one device to another', async () => {
    const cloud = new FakeCloud()
    const phone = new Device(cloud)
    const laptop = new Device(cloud)
    phone.put('placement', 'p1', { id: 'p1', name: 'Ladder' })
    expect((await phone.sync()).pushed).toBe(1)
    const result = await laptop.sync()
    expect(result.pulled).toEqual([{ kind: 'placement', id: 'p1', data: { id: 'p1', name: 'Ladder' } }])
    expect(laptop.get('placement', 'p1')).toEqual({ id: 'p1', name: 'Ladder' })
  })

  it('pushes nothing when nothing changed', async () => {
    const cloud = new FakeCloud()
    const phone = new Device(cloud)
    phone.put('money', 'm1', { id: 'm1' })
    await phone.sync()
    const before = cloud.pushes
    const again = await phone.sync()
    expect(again.pushed).toBe(0)
    expect(again.pulled).toHaveLength(0)
    expect(cloud.pushes).toBe(before)
  })

  it('does not treat a reordered object as an edit', async () => {
    const cloud = new FakeCloud()
    const phone = new Device(cloud)
    phone.put('money', 'm1', { id: 'm1', a: 1, b: 2 })
    await phone.sync()
    phone.put('money', 'm1', { b: 2, id: 'm1', a: 1 })
    expect((await phone.sync()).pushed).toBe(0)
    expect(stableJson({ b: 1, a: { d: 1, c: 2 } })).toBe('{"a":{"c":2,"d":1},"b":1}')
  })

  it('spreads a deletion to the other devices', async () => {
    const cloud = new FakeCloud()
    const phone = new Device(cloud)
    const laptop = new Device(cloud)
    phone.put('table-profile', 't1', { id: 't1' })
    await phone.sync()
    await laptop.sync()
    laptop.records.clear()
    await laptop.sync()
    expect(cloud.rows.get('table-profile:t1')?.deleted).toBe(true)
    const result = await phone.sync()
    expect(result.pulled).toEqual([{ kind: 'table-profile', id: 't1', data: null }])
    expect(phone.get('table-profile', 't1')).toBeUndefined()
  })

  it('keeps the later edit when both devices changed the same record', async () => {
    const cloud = new FakeCloud()
    const phone = new Device(cloud, 1000)
    const laptop = new Device(cloud, 1000)
    phone.put('placement', 'p1', { id: 'p1', v: 0 })
    await phone.sync()
    await laptop.sync()
    // Both edit offline; the laptop's edit is made later.
    phone.clock = 5000
    laptop.clock = 9000
    phone.put('placement', 'p1', { id: 'p1', v: 'phone' })
    laptop.put('placement', 'p1', { id: 'p1', v: 'laptop' })
    await laptop.sync()
    await phone.sync() // pulls the laptop's newer edit instead of pushing its own
    await laptop.sync()
    expect(phone.get('placement', 'p1')).toEqual({ id: 'p1', v: 'laptop' })
    expect(laptop.get('placement', 'p1')).toEqual({ id: 'p1', v: 'laptop' })
    expect((cloud.rows.get('placement:p1')?.data as { v: string }).v).toBe('laptop')
  })

  it('lets a newer cloud session win over an older copy on a device first signing in', async () => {
    const cloud = new FakeCloud()
    const phone = new Device(cloud)
    phone.put('session', 's1', { id: 's1', spins: 40, updatedAt: 8000 }, 8000)
    await phone.sync()
    // A laptop that had an older copy of the same session before syncing.
    const laptop = new Device(cloud, 99_000)
    laptop.put('session', 's1', { id: 's1', spins: 10, updatedAt: 3000 }, 3000)
    await laptop.sync()
    expect(laptop.get('session', 's1')).toEqual({ id: 's1', spins: 40, updatedAt: 8000 })
    expect((cloud.rows.get('session:s1')?.data as { spins: number }).spins).toBe(40)
  })

  it('merges what each device had before they first synced', async () => {
    const cloud = new FakeCloud()
    const phone = new Device(cloud)
    const laptop = new Device(cloud)
    phone.put('session', 'a', { id: 'a', updatedAt: 1 }, 1)
    laptop.put('session', 'b', { id: 'b', updatedAt: 2 }, 2)
    await phone.sync()
    await laptop.sync()
    await phone.sync()
    expect([...phone.records.keys()].sort()).toEqual(['session:a', 'session:b'])
    expect([...laptop.records.keys()].sort()).toEqual(['session:a', 'session:b'])
  })

  it('starts afresh for a different account', async () => {
    const cloud = new FakeCloud()
    const phone = new Device(cloud)
    phone.put('money', 'm1', { id: 'm1' })
    await phone.sync()
    const other = new FakeCloud()
    const engine = new SyncEngine(phone, other, phone, () => 50_000)
    const result = await engine.sync('user-2')
    expect(result.pushed).toBe(1)
    expect(other.rows.has('money:m1')).toBe(true)
  })

  it('keeps local edits to push next time when the cloud cannot be reached', async () => {
    const cloud = new FakeCloud()
    const phone = new Device(cloud)
    phone.put('money', 'm1', { id: 'm1' })
    const down: CloudApi = {
      pull: () => Promise.reject(new Error('offline')),
      push: () => Promise.reject(new Error('offline')),
    }
    await expect(new SyncEngine(phone, down, phone, () => 2000).sync('user-1')).rejects.toThrow('offline')
    expect((await phone.sync()).pushed).toBe(1)
    expect(cloud.rows.has('money:m1')).toBe(true)
  })
})
