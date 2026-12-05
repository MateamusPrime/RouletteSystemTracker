import { describe, expect, it } from 'vitest'
import { buildStepPlacementSystem } from '../custom/stepInterpreter'
import { moneySystems } from '../money'
import { placementSystems } from '../placement'
import type { PlacementSystem } from '../placement/types'
import { memoizePlacement, simulateAll, simulateCombo } from '../simulation'
import type { SessionConfig, Spin } from '../types'

const config: SessionConfig = { wheelType: 'european', startingBankroll: 500, baseUnit: 5 }

/** Deterministic pseudo-random spins, so a failure reproduces. */
function randomSpins(count: number, seed = 11): Spin[] {
  let s = seed
  const next = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648
  return Array.from({ length: count }, (_, i) => ({ n: Math.floor(next() * 37), ts: i }))
}

const ladder = buildStepPlacementSystem({
  variant: 'steps',
  id: 'ladder',
  name: 'Ladder',
  description: '',
  steps: [
    {
      name: 'Base',
      funding: { type: 'fixed' },
      bets: [{ target: { kind: 'fixed', bet: 'red' }, units: 1 }],
      next: ['restart', 1],
    },
    {
      name: 'Climb',
      funding: { type: 'fixed' },
      bets: [{ target: { kind: 'fixed', bet: 'red' }, units: 2 }],
      next: ['restart', 'restart'],
    },
  ],
})

describe('simulateAll placement cache', () => {
  it('gives exactly the results of simulating each combo on its own', () => {
    const spins = randomSpins(120)
    const placements = [...placementSystems(), ladder]
    const moneys = moneySystems()
    const cached = simulateAll(placements, moneys, spins, config)
    const direct = placements.flatMap(p => moneys.map(m => simulateCombo(p, m, spins, config)))
    expect(cached).toEqual(direct)
  })

  it('also matches with table limits capping the bets', () => {
    const spins = randomSpins(80, 3)
    const capped: SessionConfig = { ...config, tableMin: 5, tableMaxOutside: 40, tableMaxInside: 10, clampToLimits: true }
    const placements = placementSystems().slice(0, 12)
    const moneys = moneySystems()
    const cached = simulateAll(placements, moneys, spins, capped)
    const direct = placements.flatMap(p => moneys.map(m => simulateCombo(p, m, spins, capped)))
    expect(cached).toEqual(direct)
  })

  it('asks a placement once per spin however many money systems use it', () => {
    const spins = randomSpins(30)
    let calls = 0
    const counted: PlacementSystem = {
      ...ladder,
      bets: ctx => {
        calls++
        return ladder.bets(ctx)
      },
    }
    simulateAll([counted], moneySystems(), spins, config)
    // One question per spin played, plus one for the next-spin recommendation.
    expect(calls).toBe(spins.length + 1)
  })

  it('falls through to the real system for a history it was not built for', () => {
    const spins = randomSpins(10)
    const memo = memoizePlacement(ladder, spins)
    const other = randomSpins(10, 99)
    expect(memo.bets({ spins: other, config })).toEqual(ladder.bets({ spins: other, config }))
    expect(memo.cycleCount?.({ spins: other, config })).toBe(ladder.cycleCount?.({ spins: other, config }))
  })

  it('keeps everything else about the placement', () => {
    const memo = memoizePlacement(ladder, [])
    expect(memo.id).toBe(ladder.id)
    expect(memo.name).toBe(ladder.name)
    expect(memo.selfManaged).toBe(true)
  })
})
