import { describe, expect, it } from 'vitest'
import { normalizeUrl } from '../config'
import type { CloudConfig } from '../config'
import { SupabaseAuth, SupabaseRecords } from '../supabase'

const config: CloudConfig = { url: 'https://abc.supabase.co', anonKey: 'pk', fromBuild: false }

class MemoryStorage {
  private m = new Map<string, string>()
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

interface Call {
  url: string
  init: RequestInit
}

function fakeFetch(respond: (call: Call) => { status?: number; body?: unknown }) {
  const calls: Call[] = []
  const fn = (async (url: string, init: RequestInit) => {
    const call = { url, init }
    calls.push(call)
    const { status = 200, body = {} } = respond(call)
    return new Response(JSON.stringify(body), { status })
  }) as unknown as typeof fetch
  return { fn, calls }
}

const sessionBody = (token: string, expiresIn = 3600) => ({
  access_token: token,
  refresh_token: `r-${token}`,
  expires_in: expiresIn,
  user: { id: 'u1', email: 'me@example.com' },
})

describe('cloud config', () => {
  it('accepts only an https origin', () => {
    expect(normalizeUrl('https://abc.supabase.co/')).toBe('https://abc.supabase.co')
    expect(normalizeUrl(' https://abc.supabase.co/rest/v1 ')).toBe('https://abc.supabase.co')
    expect(normalizeUrl('http://abc.supabase.co')).toBeNull()
    expect(normalizeUrl('https://user:pw@abc.supabase.co')).toBeNull()
    expect(normalizeUrl('not a url')).toBeNull()
  })
})

describe('SupabaseAuth', () => {
  it('signs in with an emailed code and keeps the session', async () => {
    const storage = new MemoryStorage() as unknown as Storage
    const { fn, calls } = fakeFetch(({ url }) => (url.endsWith('/verify') ? { body: sessionBody('a1') } : {}))
    const auth = new SupabaseAuth(config, fn, storage)
    await auth.sendCode(' me@example.com ')
    expect(calls[0].url).toBe('https://abc.supabase.co/auth/v1/otp')
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ email: 'me@example.com', create_user: true })
    expect((calls[0].init.headers as Record<string, string>).apikey).toBe('pk')
    await auth.verifyCode('me@example.com', '123456')
    expect(JSON.parse(String(calls[1].init.body))).toEqual({ type: 'email', email: 'me@example.com', token: '123456' })
    expect(await auth.accessToken()).toBe('a1')
    // A new page load finds the same session.
    expect(new SupabaseAuth(config, fn, storage).current?.email).toBe('me@example.com')
    // But not for a different project.
    expect(new SupabaseAuth({ ...config, url: 'https://other.supabase.co' }, fn, storage).current).toBeNull()
  })

  it('refreshes a token that is about to expire', async () => {
    const storage = new MemoryStorage() as unknown as Storage
    const { fn, calls } = fakeFetch(({ url }) =>
      url.endsWith('/verify') ? { body: sessionBody('old', 30) } : { body: sessionBody('new') },
    )
    const auth = new SupabaseAuth(config, fn, storage)
    await auth.verifyCode('me@example.com', '123456')
    expect(await auth.accessToken()).toBe('new')
    expect(calls[1].url).toBe('https://abc.supabase.co/auth/v1/token?grant_type=refresh_token')
    expect(JSON.parse(String(calls[1].init.body))).toEqual({ refresh_token: 'r-old' })
  })

  it('signs out when the refresh token is refused', async () => {
    const storage = new MemoryStorage() as unknown as Storage
    const { fn } = fakeFetch(({ url }) =>
      url.endsWith('/verify') ? { body: sessionBody('old', 30) } : { status: 400, body: { msg: 'revoked' } },
    )
    const auth = new SupabaseAuth(config, fn, storage)
    await auth.verifyCode('me@example.com', '123456')
    expect(await auth.accessToken()).toBeNull()
    expect(auth.current).toBeNull()
  })

  it('reports the server message when a code is wrong', async () => {
    const { fn } = fakeFetch(() => ({ status: 403, body: { msg: 'Token has expired or is invalid' } }))
    const auth = new SupabaseAuth(config, fn, null)
    await expect(auth.verifyCode('me@example.com', '000000')).rejects.toThrow('Token has expired or is invalid')
  })
})

describe('SupabaseRecords', () => {
  async function signedIn(respond: (call: Call) => { status?: number; body?: unknown }) {
    const f = fakeFetch(call => (call.url.endsWith('/verify') ? { body: sessionBody('tok') } : respond(call)))
    const auth = new SupabaseAuth(config, f.fn, null)
    await auth.verifyCode('me@example.com', '123456')
    return { records: new SupabaseRecords(config, auth, f.fn), calls: f.calls }
  }

  it('pulls changed rows page by page', async () => {
    const page = (n: number) => Array.from({ length: n }, (_, i) => ({ kind: 'money', id: `m${i}` }))
    let served = 0
    const { records, calls } = await signedIn(() => ({ body: page(served++ === 0 ? 500 : 3) }))
    const rows = await records.pull('2026-01-01T00:00:00.000Z')
    expect(rows).toHaveLength(503)
    const first = new URL(calls[1].url)
    expect(first.pathname).toBe('/rest/v1/records')
    expect(first.searchParams.get('updated_at')).toBe('gte.2026-01-01T00:00:00.000Z')
    expect(first.searchParams.get('offset')).toBe('0')
    expect(new URL(calls[2].url).searchParams.get('offset')).toBe('500')
    expect((calls[1].init.headers as Record<string, string>).Authorization).toBe('Bearer tok')
  })

  it('upserts rows without naming the user, which the database fills in', async () => {
    const { records, calls } = await signedIn(() => ({ status: 201 }))
    await records.push([{ kind: 'session', id: 's1', data: { id: 's1' }, deleted: false, client_updated_at: 5 }])
    const call = calls[1]
    expect(call.url).toBe('https://abc.supabase.co/rest/v1/records?on_conflict=user_id,kind,id')
    expect((call.init.headers as Record<string, string>).Prefer).toBe('resolution=merge-duplicates,return=minimal')
    expect(JSON.parse(String(call.init.body))).toEqual([
      { kind: 'session', id: 's1', data: { id: 's1' }, deleted: false, client_updated_at: 5 },
    ])
  })

  it('surfaces a database error', async () => {
    const { records } = await signedIn(() => ({ status: 404, body: { message: 'relation "public.records" does not exist' } }))
    await expect(records.pull(null)).rejects.toThrow('relation "public.records" does not exist')
  })
})
