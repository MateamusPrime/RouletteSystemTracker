import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { browserStore } from '../localData'

class MemoryStorage {
  m = new Map<string, string>()
  getItem(k: string) {
    return this.m.get(k) ?? null
  }
  setItem(k: string, v: string) {
    this.m.set(k, v)
  }
  removeItem(k: string) {
    this.m.delete(k)
  }
}

let mem: MemoryStorage
beforeEach(() => {
  mem = new MemoryStorage()
  ;(globalThis as { localStorage?: unknown }).localStorage = mem
})
afterEach(() => {
  delete (globalThis as { localStorage?: unknown }).localStorage
})

describe('browserStore', () => {
  it('reads every kind of saved record in the app’s own formats', () => {
    mem.setItem('roulette-tracker:sessions', JSON.stringify([{ id: 's1', updatedAt: 42 }]))
    mem.setItem('roulette-tracker:custom-systems', JSON.stringify({ placements: [{ id: 'p1' }], moneys: [{ id: 'm1' }] }))
    mem.setItem('roulette-tracker:table-profiles', JSON.stringify([{ id: 'table-1' }]))
    expect(browserStore.read()).toEqual([
      { kind: 'session', id: 's1', data: { id: 's1', updatedAt: 42 }, stamp: 42 },
      { kind: 'placement', id: 'p1', data: { id: 'p1' } },
      { kind: 'money', id: 'm1', data: { id: 'm1' } },
      { kind: 'table-profile', id: 'table-1', data: { id: 'table-1' } },
    ])
  })

  it('writes changes back, replacing, adding and deleting by id', () => {
    mem.setItem('roulette-tracker:sessions', JSON.stringify([{ id: 's1', n: 1 }, { id: 's2' }]))
    mem.setItem('roulette-tracker:custom-systems', JSON.stringify({ placements: [{ id: 'p1' }], moneys: [] }))
    browserStore.write([
      { kind: 'session', id: 's1', data: { id: 's1', n: 2 } },
      { kind: 'session', id: 's2', data: null },
      { kind: 'session', id: 's3', data: { id: 's3' } },
      { kind: 'money', id: 'm9', data: { id: 'm9' } },
      { kind: 'table-profile', id: 't1', data: { id: 't1' } },
      // A record whose id does not match its key is ignored.
      { kind: 'placement', id: 'p2', data: { id: 'other' } },
    ])
    expect(JSON.parse(mem.getItem('roulette-tracker:sessions')!)).toEqual([{ id: 's1', n: 2 }, { id: 's3' }])
    expect(JSON.parse(mem.getItem('roulette-tracker:custom-systems')!)).toEqual({
      placements: [{ id: 'p1' }],
      moneys: [{ id: 'm9' }],
    })
    expect(JSON.parse(mem.getItem('roulette-tracker:table-profiles')!)).toEqual([{ id: 't1' }])
  })
})
