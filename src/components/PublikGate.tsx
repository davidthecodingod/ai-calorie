import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Icon } from './Icon'
import { uiBusy } from '../uiBusy'

declare const PublikReport: {
  mount(o: Record<string, unknown>): () => void
  step(o?: Record<string, unknown>): () => void
}

/** The gate's own words come from the publik module; the app only draws them. */
interface GateScreen {
  id: 'sign_in' | 'unreachable' | 'choose'
  title: string
  body: string
  note: string | null
  buttons: { action: string; label: string }[]
}

interface GateState {
  signedIn: boolean
  screen: GateScreen | null
  embedUrl: string | null
}

declare global {
  interface Window {
    Publik?: { signIn(opts: { embedUrl: string }): Promise<unknown> }
  }
}

const EMBED_SRC = 'https://publikhq.com/embed.js'

/** The sign-in view runs inside this page: no browser window opens. */
function loadEmbedScript(): Promise<void> {
  if (window.Publik) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${EMBED_SRC}"]`)
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true })
      existing.addEventListener('error', () => reject(new Error('load failed')), { once: true })
      return
    }
    const el = document.createElement('script')
    el.src = EMBED_SRC
    el.async = true
    el.onload = () => resolve()
    el.onerror = () => reject(new Error('publik’s sign-in view could not be loaded.'))
    document.head.appendChild(el)
  })
}

const post = (path: string, body?: unknown) =>
  fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })

export function PublikGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<GateState | null>(null)
  const signedIn = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const signingIn = useRef(false)

  // The bug button sits on every page, the gate included: someone who cannot
  // sign in must still be able to report that.
  useEffect(() => {
    if (typeof PublikReport === 'undefined') return
    const unmount = PublikReport.mount({
      app: 'AI Calorie',
      version: '1.0.3',
      target: '.publik-slot',
      // This app holds what people eat and what they weigh. Keep system error
      // text out of reports; they can still describe the problem themselves.
      errors: false,
      colors: {
        bg: 'var(--bg)',
        surface: 'var(--surface)',
        text: 'var(--ink)',
        muted: 'var(--muted)',
        line: 'var(--line)',
        font: 'var(--font)',
      },
    })
    const stop = PublikReport.step({ ready: () => signedIn.current && !uiBusy.value })
    return () => {
      stop()
      unmount()
    }
  }, [])

  // Poll the gate until the server says we are through it.
  useEffect(() => {
    let live = true
    let timer: number | undefined
    const tick = async () => {
      try {
        const res = await fetch('/api/gate')
        const next = (await res.json()) as GateState
        if (!live) return
        setState(next)
        signedIn.current = next.signedIn
        if (next.signedIn) return
      } catch {
        /* the server is still coming up; keep polling */
      }
      if (live) timer = window.setTimeout(tick, 700)
    }
    void tick()
    return () => {
      live = false
      if (timer) window.clearTimeout(timer)
    }
  }, [])

  // When the server hands us an embed URL, show it over this page.
  const runSignIn = useCallback(async (embedUrl: string) => {
    if (signingIn.current) return
    signingIn.current = true
    setError('')
    try {
      await loadEmbedScript()
      await window.Publik!.signIn({ embedUrl })
      await post('/api/gate/signed-in', { result: 'done' })
    } catch (e) {
      setError((e as Error).message)
      await post('/api/gate/signed-in', { result: 'closed' })
    } finally {
      signingIn.current = false
      setBusy(false)
    }
  }, [])

  useEffect(() => {
    if (state?.embedUrl) void runSignIn(state.embedUrl)
  }, [state?.embedUrl, runSignIn])

  // The slot is always in the tree: the button is there during the gate too.
  const slot = <div className="publik-slot" />

  if (state?.signedIn)
    return (
      <>
        {slot}
        {children}
      </>
    )

  const screen = state?.screen ?? null

  const press = async (action: string) => {
    setBusy(true)
    setError('')
    try {
      await post('/api/gate/action', { action })
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <>
      {slot}
      <div className="shell">
      <div
        className="scroll page-pad"
        style={{ display: 'grid', placeItems: 'center', paddingBottom: 32 }}
      >
        <div className="col" style={{ gap: 26, width: '100%', maxWidth: 360 }}>
          <div
            style={{
              width: 64,
              height: 64,
              borderRadius: 20,
              background: 'var(--ink)',
              color: 'var(--bg)',
              display: 'grid',
              placeItems: 'center',
            }}
          >
            <Icon name="camera" size={30} stroke={1.6} />
          </div>

          {screen ? (
            <>
              <div className="col" style={{ gap: 10 }}>
                <h1 className="h1">{screen.title}</h1>
                <p className="body">{screen.body}</p>
                {screen.note && (
                  <p className="small" style={{ color: 'var(--ink-2)' }}>
                    {screen.note}
                  </p>
                )}
              </div>

              {error && (
                <div className="banner">
                  <Icon name="info" size={16} stroke={1.9} />
                  <span>{error}</span>
                </div>
              )}

              <div className="col" style={{ gap: 10 }}>
                {screen.buttons.map((b, i) => (
                  <button
                    key={b.action}
                    className={i === 0 ? 'btn btn-block' : 'btn btn-ghost btn-block'}
                    disabled={busy}
                    onClick={() => void press(b.action)}
                  >
                    {busy && i === 0 ? <span className="spinner" /> : null}
                    {b.label}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <div className="col" style={{ gap: 12 }}>
              <h1 className="h1">Starting…</h1>
              <p className="body">Reaching publik.</p>
              <span className="spinner" style={{ color: 'var(--muted)' }} />
            </div>
          )}

          <p className="small">
            Barcode and nutrition-label scanning work without any AI credit once you are in.
          </p>
        </div>
      </div>
      </div>
    </>
  )
}
