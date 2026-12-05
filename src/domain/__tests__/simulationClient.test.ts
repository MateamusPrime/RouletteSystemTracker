import { describe, expect, it } from 'vitest'
import { handleSimulationRequest, runSimulation } from '../simulationJob'
import type { SimulationInput, SimulationRequest } from '../simulationJob'
import { SimulationClient } from '../../workers/simulationClient'
import type { SimulationUpdate, WorkerLike } from '../../workers/simulationClient'
import type { SessionConfig, Spin } from '../types'

const config: SessionConfig = { wheelType: 'european', startingBankroll: 500, baseUnit: 5 }
const noCustoms = { placements: [], moneys: [] }
const spins = (ns: number[]): Spin[] => ns.map((n, ts) => ({ n, ts }))
const input = (ns: number[]): SimulationInput => ({ customs: noCustoms, spins: spins(ns), config })

/** A worker stand-in that holds each job until the test lets it finish. */
class FakeWorker implements WorkerLike {
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  posted: SimulationRequest[] = []
  terminated = false
  postMessage(message: unknown) {
    this.posted.push(message as SimulationRequest)
  }
  terminate() {
    this.terminated = true
  }
  /** Run the oldest unanswered job the way the real worker would. */
  finish(index = this.posted.length - 1) {
    const response = handleSimulationRequest(this.posted[index])
    this.onmessage?.({ data: response } as MessageEvent)
  }
  fail() {
    this.onerror?.({} as ErrorEvent)
  }
}

function setup(withWorker = true) {
  const updates: SimulationUpdate[] = []
  const worker = new FakeWorker()
  const client = new SimulationClient(u => updates.push(u), withWorker ? () => worker : null)
  return { updates, worker, client }
}

describe('simulation job', () => {
  it('survives being sent to a worker and back', () => {
    // postMessage uses structured clone, which rejects functions; a result
    // that carried one would crash the worker on every spin.
    const results = runSimulation(input([1, 2, 3, 17, 0]))
    expect(structuredClone(results)).toEqual(results)
  })

  it('reports a failure instead of throwing inside the worker', () => {
    const bad = { id: 4, customs: { placements: [null as never], moneys: [] }, spins: [], config }
    const response = handleSimulationRequest(bad)
    expect(response.id).toBe(4)
    expect('error' in response).toBe(true)
  })
})

describe('SimulationClient', () => {
  it('computes in the worker and reports what the results describe', () => {
    const { updates, worker, client } = setup()
    const first = input([1, 2, 3])
    client.submit(first)
    expect(updates).toHaveLength(0)
    worker.finish()
    expect(updates).toHaveLength(1)
    expect(updates[0].input).toBe(first)
    expect(updates[0].pending).toBe(false)
    expect(updates[0].results).toEqual(runSimulation(first))
  })

  it('skips straight to the newest input when spins arrive faster than it computes', () => {
    const { updates, worker, client } = setup()
    client.submit(input([1]))
    client.submit(input([1, 2]))
    client.submit(input([1, 2, 3]))
    // Only the first job started; the middle one was overtaken before it ran.
    expect(worker.posted).toHaveLength(1)
    worker.finish(0)
    expect(updates[0].pending).toBe(true)
    expect(worker.posted).toHaveLength(2)
    expect(worker.posted[1].spins.map(s => s.n)).toEqual([1, 2, 3])
    worker.finish(1)
    expect(updates[1].pending).toBe(false)
    expect(updates[1].input.spins.map(s => s.n)).toEqual([1, 2, 3])
  })

  it('ignores an answer to a job it no longer waits on', () => {
    const { updates, worker, client } = setup()
    client.submit(input([5]))
    worker.onmessage?.({ data: { id: 999, results: [] } } as MessageEvent)
    expect(updates).toHaveLength(0)
  })

  it('computes on the page when no worker is available', () => {
    const { updates, client } = setup(false)
    expect(client.usingWorker).toBe(false)
    client.submit(input([7, 8]))
    expect(updates).toHaveLength(1)
    expect(updates[0].pending).toBe(false)
  })

  it('computes on the page when the worker cannot be created', () => {
    const updates: SimulationUpdate[] = []
    const client = new SimulationClient(u => updates.push(u), () => {
      throw new Error('workers are blocked here')
    })
    expect(client.usingWorker).toBe(false)
    client.submit(input([7]))
    expect(updates).toHaveLength(1)
  })

  it('falls back to the page and finishes the newest input if the worker dies', () => {
    const { updates, worker, client } = setup()
    client.submit(input([1]))
    client.submit(input([1, 2]))
    worker.fail()
    expect(worker.terminated).toBe(true)
    expect(client.usingWorker).toBe(false)
    expect(updates).toHaveLength(1)
    expect(updates[0].input.spins.map(s => s.n)).toEqual([1, 2])
    // Later spins keep working, now on the page.
    client.submit(input([1, 2, 3]))
    expect(updates).toHaveLength(2)
  })

  it('stops reporting once disposed', () => {
    const { updates, worker, client } = setup()
    client.submit(input([1]))
    client.dispose()
    worker.finish()
    client.submit(input([1, 2]))
    expect(updates).toHaveLength(0)
    expect(worker.terminated).toBe(true)
  })
})
