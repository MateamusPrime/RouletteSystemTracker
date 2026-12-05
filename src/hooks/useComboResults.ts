import { useEffect, useRef, useState } from 'react'
import { runSimulation } from '../domain/simulationJob'
import type { SimulationInput } from '../domain/simulationJob'
import type { ComboResult } from '../domain/simulation'
import type { CustomSystems } from '../domain/custom/types'
import type { SessionConfig, Spin } from '../domain/types'
import { SimulationClient } from '../workers/simulationClient'
import SimulationWorker from '../workers/simulation.worker?worker&inline'

export interface ComboResults {
  results: ComboResult[]
  /** The spins and config the results describe — may trail the live session. */
  basis: SimulationInput
  /** True while the board is catching up with the latest spin. */
  pending: boolean
}

function createWorker() {
  if (typeof Worker === 'undefined') return null
  return () => new SimulationWorker()
}

/**
 * The leaderboard for the current session, computed in a background worker.
 *
 * Results arrive a moment after each spin. Until they do, the previous board
 * stays on screen with `pending` set, and `basis` says exactly which spins it
 * covers, so nothing ever pairs a board with spins it did not see.
 */
export function useComboResults(
  customs: CustomSystems,
  spins: Spin[],
  config: SessionConfig,
): ComboResults {
  const [state, setState] = useState<ComboResults>(() => {
    const basis = { customs, spins, config }
    // The first board is computed on the spot. On load that is an empty
    // session, which is quick, and it means the page never starts blank.
    return { results: runSimulation(basis), basis, pending: false }
  })
  const clientRef = useRef<SimulationClient | null>(null)
  const latestRef = useRef<SimulationInput>(state.basis)

  useEffect(() => {
    const client = new SimulationClient(update => {
      setState({
        results: update.results,
        basis: update.input,
        pending: update.pending || update.input !== latestRef.current,
      })
    }, createWorker())
    clientRef.current = client
    return () => {
      client.dispose()
      clientRef.current = null
    }
  }, [])

  useEffect(() => {
    const input = { customs, spins, config }
    if (
      input.customs === latestRef.current.customs &&
      input.spins === latestRef.current.spins &&
      input.config === latestRef.current.config
    ) {
      return
    }
    latestRef.current = input
    setState(s => ({ ...s, pending: true }))
    clientRef.current?.submit(input)
  }, [customs, spins, config])

  return state
}
