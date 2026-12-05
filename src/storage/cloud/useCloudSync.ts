import { useCallback, useEffect, useRef, useState } from 'react'
import { CloudSync } from './cloudSync'
import type { CloudState } from './cloudSync'
import { loadCloudConfig } from './config'
import type { CloudConfig } from './config'
import type { LocalChange } from './localData'

const PERIOD_MS = 60_000

export interface CloudSyncHandle {
  config: CloudConfig | null
  state: CloudState
  client: CloudSync | null
  /** Call after saving locally; syncs shortly after. */
  nudge: () => void
  /** Re-read the backend settings after they change in the app. */
  reloadConfig: () => void
}

/**
 * Wires cloud sync into the app. With no backend configured it does nothing
 * and the app stays purely local.
 */
export function useCloudSync(onPulled: (changes: LocalChange[]) => void): CloudSyncHandle {
  const [config, setConfig] = useState<CloudConfig | null>(loadCloudConfig)
  const [state, setState] = useState<CloudState>({ phase: 'off' })
  const [client, setClient] = useState<CloudSync | null>(null)
  const pulledRef = useRef(onPulled)
  pulledRef.current = onPulled

  useEffect(() => {
    if (!config) {
      setClient(null)
      setState({ phase: 'off' })
      return
    }
    const c = new CloudSync(config, setState, changes => pulledRef.current(changes))
    setClient(c)
    setState(c.current)
    void c.syncNow()
    const tick = () => {
      if (document.visibilityState === 'visible') void c.syncNow()
    }
    const timer = setInterval(tick, PERIOD_MS)
    window.addEventListener('online', tick)
    window.addEventListener('focus', tick)
    document.addEventListener('visibilitychange', tick)
    return () => {
      c.dispose()
      clearInterval(timer)
      window.removeEventListener('online', tick)
      window.removeEventListener('focus', tick)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [config])

  const nudge = useCallback(() => client?.nudge(), [client])
  const reloadConfig = useCallback(() => setConfig(loadCloudConfig()), [])

  return { config, state, client, nudge, reloadConfig }
}
