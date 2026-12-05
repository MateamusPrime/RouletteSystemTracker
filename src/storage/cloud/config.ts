/**
 * Where cloud sync talks to, if anywhere. Sync is off unless a Supabase project
 * URL and its publishable (anon) key are known, either baked in at build time
 * (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY) or entered in the app, which
 * lets the single-file build sync without a rebuild. Both values are public by
 * design: row-level security in the database is what keeps each person's data
 * their own.
 */
export interface CloudConfig {
  url: string
  anonKey: string
  /** True when the values came from the build rather than from this browser. */
  fromBuild: boolean
}

const KEY = 'roulette-tracker:cloud-config'

/** Accepts only an https origin, stripped of any trailing path or slash. */
export function normalizeUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim())
    if (u.protocol !== 'https:' || u.username || u.password) return null
    return u.origin
  } catch {
    return null
  }
}

function fromBuild(): CloudConfig | null {
  const env = import.meta.env as Record<string, string | undefined>
  const url = env.VITE_SUPABASE_URL ? normalizeUrl(env.VITE_SUPABASE_URL) : null
  const anonKey = env.VITE_SUPABASE_ANON_KEY?.trim()
  return url && anonKey ? { url, anonKey, fromBuild: true } : null
}

export function loadCloudConfig(): CloudConfig | null {
  const built = fromBuild()
  if (built) return built
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CloudConfig>
    const url = typeof parsed.url === 'string' ? normalizeUrl(parsed.url) : null
    const anonKey = typeof parsed.anonKey === 'string' ? parsed.anonKey.trim() : ''
    return url && anonKey ? { url, anonKey, fromBuild: false } : null
  } catch {
    return null
  }
}

/** Saves a backend entered in the app. Returns an error message, or null. */
export function saveCloudConfig(url: string, anonKey: string): string | null {
  const clean = normalizeUrl(url)
  if (!clean) return 'Enter the project URL, starting with https://'
  if (!anonKey.trim()) return 'Enter the publishable (anon) key.'
  localStorage.setItem(KEY, JSON.stringify({ url: clean, anonKey: anonKey.trim() }))
  return null
}

export function clearCloudConfig(): void {
  localStorage.removeItem(KEY)
}
