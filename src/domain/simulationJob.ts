import { buildMoneySystem } from './custom/moneyInterpreter'
import { buildAnyPlacementSystem } from './custom/placementInterpreter'
import type { CustomSystems } from './custom/types'
import { moneySystems } from './money'
import type { MoneyManagementSystem } from './money/types'
import { placementSystems } from './placement'
import type { PlacementSystem } from './placement/types'
import { simulateAll } from './simulation'
import type { ComboResult } from './simulation'
import type { SessionConfig, Spin } from './types'

/**
 * Everything the leaderboard needs, as plain data. Systems themselves are code
 * and cannot cross into a worker, but the player's own systems are JSON
 * definitions, so the worker rebuilds them from the same definitions the page
 * uses and gets the identical systems.
 */
export interface SimulationInput {
  customs: CustomSystems
  spins: Spin[]
  config: SessionConfig
}

export interface SimulationRequest extends SimulationInput {
  id: number
}

export type SimulationResponse =
  | { id: number; results: ComboResult[] }
  | { id: number; error: string }

/** Built-in systems first, then the player's own, in leaderboard order. */
export function allPlacementSystems(customs: CustomSystems): PlacementSystem[] {
  return [...placementSystems(), ...customs.placements.map(buildAnyPlacementSystem)]
}

export function allMoneySystems(customs: CustomSystems): MoneyManagementSystem<any>[] {
  return [...moneySystems(), ...customs.moneys.map(buildMoneySystem)]
}

/** The whole leaderboard for one session, from plain data. */
export function runSimulation(input: SimulationInput): ComboResult[] {
  return simulateAll(
    allPlacementSystems(input.customs),
    allMoneySystems(input.customs),
    input.spins,
    input.config,
  )
}

/** What the worker does with one message; kept apart so it can be tested. */
export function handleSimulationRequest(request: SimulationRequest): SimulationResponse {
  try {
    return { id: request.id, results: runSimulation(request) }
  } catch (err) {
    return { id: request.id, error: err instanceof Error ? err.message : String(err) }
  }
}
