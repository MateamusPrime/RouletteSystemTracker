/// <reference lib="webworker" />
import { handleSimulationRequest } from '../domain/simulationJob'
import type { SimulationRequest } from '../domain/simulationJob'

/**
 * Runs the leaderboard off the page's main thread. Replaying every combo takes
 * long enough that doing it on the page froze spin entry for a moment after
 * each number; here it happens in the background while the page stays live.
 */
self.onmessage = (event: MessageEvent<SimulationRequest>) => {
  self.postMessage(handleSimulationRequest(event.data))
}
