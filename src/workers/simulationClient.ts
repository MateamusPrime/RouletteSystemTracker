import { runSimulation } from '../domain/simulationJob'
import type { SimulationInput, SimulationResponse } from '../domain/simulationJob'
import type { ComboResult } from '../domain/simulation'

/** The slice of the Worker API the client uses, so tests can stand one in. */
export interface WorkerLike {
  postMessage(message: unknown): void
  terminate(): void
  onmessage: ((event: MessageEvent) => void) | null
  onerror: ((event: ErrorEvent) => void) | null
}

export interface SimulationUpdate {
  results: ComboResult[]
  /** The input these results were computed from. */
  input: SimulationInput
  /** True while a newer input is still being worked on. */
  pending: boolean
}

/**
 * Keeps the leaderboard computing in a worker without ever falling behind.
 *
 * At most one job runs at a time. Inputs that arrive while it runs are not
 * queued one by one — only the newest is kept, so typing five numbers quickly
 * costs two replays, not five, and the board always lands on the latest state.
 *
 * If the worker cannot be created or fails, the client quietly switches to
 * computing on the page, which is exactly what the app did before workers.
 */
export class SimulationClient {
  private worker: WorkerLike | null = null
  private nextId = 1
  private running: { id: number; input: SimulationInput } | null = null
  private queued: SimulationInput | null = null
  private disposed = false

  constructor(
    private readonly onUpdate: (update: SimulationUpdate) => void,
    createWorker: (() => WorkerLike) | null,
  ) {
    if (createWorker) {
      try {
        this.worker = createWorker()
        this.worker.onmessage = event => this.receive(event.data as SimulationResponse)
        this.worker.onerror = () => this.fallBack()
      } catch {
        this.worker = null
      }
    }
  }

  /** True while results are being computed in the background. */
  get usingWorker(): boolean {
    return this.worker !== null
  }

  submit(input: SimulationInput): void {
    if (this.disposed) return
    if (!this.worker) {
      this.onUpdate({ results: runSimulation(input), input, pending: false })
      return
    }
    if (this.running) {
      this.queued = input
      return
    }
    this.start(input)
  }

  dispose(): void {
    this.disposed = true
    this.worker?.terminate()
    this.worker = null
  }

  private start(input: SimulationInput): void {
    const id = this.nextId++
    this.running = { id, input }
    this.worker!.postMessage({ id, ...input })
  }

  private receive(response: SimulationResponse): void {
    if (this.disposed || !this.running || response.id !== this.running.id) return
    const { input } = this.running
    this.running = null
    if ('error' in response) {
      // A failure in the worker would fail on the page too, but surface it the
      // same way the page always has rather than leave the board frozen.
      this.fallBack(input)
      return
    }
    const next = this.queued
    this.queued = null
    this.onUpdate({ results: response.results, input, pending: next !== null })
    if (next) this.start(next)
  }

  /** Stop using the worker and finish whatever was outstanding on the page. */
  private fallBack(current?: SimulationInput): void {
    const outstanding = this.queued ?? current ?? this.running?.input ?? null
    this.worker?.terminate()
    this.worker = null
    this.running = null
    this.queued = null
    if (outstanding && !this.disposed) {
      this.onUpdate({ results: runSimulation(outstanding), input: outstanding, pending: false })
    }
  }
}
