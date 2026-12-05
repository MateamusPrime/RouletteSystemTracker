import { useEffect, useState } from 'react'
import type { CloudState } from '../storage/cloud/cloudSync'
import { clearCloudConfig, saveCloudConfig } from '../storage/cloud/config'
import type { CloudSyncHandle } from '../storage/cloud/useCloudSync'

interface Props {
  cloud: CloudSyncHandle
  onClose(): void
}

function when(ms: number | null): string {
  if (!ms) return 'not yet'
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

/** A one-line summary for the top bar's button. */
export function cloudLabel(state: CloudState): string {
  switch (state.phase) {
    case 'off':
      return 'Sync off'
    case 'signed-out':
      return 'Sign in to sync'
    case 'syncing':
      return 'Syncing…'
    case 'synced':
      return 'Synced'
    case 'error':
      return 'Sync paused'
  }
}

/**
 * Turns on saving across devices. Optional: with no backend set the app keeps
 * everything in this browser, exactly as before.
 */
export function CloudSyncDialog({ cloud, onClose }: Props) {
  const { config, state, client } = cloud
  const [url, setUrl] = useState('')
  const [key, setKey] = useState('')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [codeSent, setCodeSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const attempt = async (work: () => Promise<void>) => {
    setBusy(true)
    setMessage(null)
    try {
      await work()
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }

  const signedIn = state.phase === 'syncing' || state.phase === 'synced' || state.phase === 'error'

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal settings-modal cloud-modal" onClick={e => e.stopPropagation()}>
        <div className="modal-head">
          <strong>Sync across devices</strong>
          <button className="btn btn-small" onClick={onClose}>Done</button>
        </div>
        <div className="settings-body">
          {!config && (
            <section className="settings-section">
              <p className="settings-note muted">
                Sessions, custom systems and table profiles are saved in this browser. To see them
                on your other devices, connect a Supabase project (the free plan is enough). The
                setup steps are in the project's <code>docs/cloud-sync.md</code>.
              </p>
              <form
                className="cloud-form"
                onSubmit={e => {
                  e.preventDefault()
                  const err = saveCloudConfig(url, key)
                  if (err) setMessage(err)
                  else cloud.reloadConfig()
                }}
              >
                <label className="cloud-field">
                  <span>Project URL</span>
                  <input value={url} onChange={e => setUrl(e.target.value)} placeholder="https://xxxx.supabase.co" />
                </label>
                <label className="cloud-field">
                  <span>Publishable (anon) key</span>
                  <input value={key} onChange={e => setKey(e.target.value)} placeholder="sb_publishable_… or eyJ…" />
                </label>
                <button className="btn" type="submit">Connect</button>
              </form>
            </section>
          )}

          {config && state.phase === 'signed-out' && client && (
            <section className="settings-section">
              <p className="settings-note muted">
                Sign in with your email. You'll get a one-time code; nothing to remember. Your data
                here stays put and is merged with what's already in your account.
              </p>
              {!codeSent ? (
                <form
                  className="cloud-form"
                  onSubmit={e => {
                    e.preventDefault()
                    void attempt(async () => {
                      await client.sendCode(email)
                      setCodeSent(true)
                    })
                  }}
                >
                  <label className="cloud-field">
                    <span>Email</span>
                    <input type="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} required />
                  </label>
                  <button className="btn" type="submit" disabled={busy || !email.trim()}>Email me a code</button>
                </form>
              ) : (
                <form
                  className="cloud-form"
                  onSubmit={e => {
                    e.preventDefault()
                    void attempt(() => client.verifyCode(email, code))
                  }}
                >
                  <label className="cloud-field">
                    <span>Code sent to {email}</span>
                    <input
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      value={code}
                      onChange={e => setCode(e.target.value.replace(/\D/g, ''))}
                      maxLength={10}
                      required
                    />
                  </label>
                  <button className="btn" type="submit" disabled={busy || code.length < 6}>Sign in</button>
                  <button className="btn btn-small link" type="button" onClick={() => setCodeSent(false)}>
                    Use another email
                  </button>
                </form>
              )}
            </section>
          )}

          {config && signedIn && client && (
            <section className="settings-section">
              <p className="settings-note">
                Signed in as <strong>{state.email}</strong>. Last synced {when(state.lastSync)}.
              </p>
              {state.phase === 'error' && <p className="settings-note cloud-error">{state.message}</p>}
              <div className="cloud-actions">
                <button className="btn" disabled={state.phase === 'syncing'} onClick={() => void client.syncNow()}>
                  {state.phase === 'syncing' ? 'Syncing…' : 'Sync now'}
                </button>
                <button className="btn" onClick={() => void attempt(() => client.signOut())}>Sign out</button>
              </div>
              <p className="settings-note muted">
                Signing out keeps everything on this device; it just stops syncing.
              </p>
            </section>
          )}

          {config && !config.fromBuild && (
            <section className="settings-section">
              <p className="settings-note muted">Connected to {config.url}</p>
              <button
                className="btn btn-small"
                onClick={() =>
                  void attempt(async () => {
                    if (client && signedIn) await client.signOut()
                    clearCloudConfig()
                    cloud.reloadConfig()
                  })
                }
              >
                Disconnect this project
              </button>
            </section>
          )}

          {message && <p className="settings-note cloud-error" role="alert">{message}</p>}
        </div>
      </div>
    </div>
  )
}
