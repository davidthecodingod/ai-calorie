import express from 'express'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from './env.mjs'
import { store } from './store.mjs'
import {
  analyzeImage,
  analyzeLabel,
  analyzeText,
  refine,
  providerName,
  NeedsOwnKey,
  PaymentRequired,
} from './ai.mjs'
import {
  APP_SLUG,
  APP_VERSION,
  ensureSignedIn,
  readCredential,
  readWallet,
  setChoice,
} from './publik.gen.mjs'
import { lookupBarcode, NotFound } from './offapi.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
loadEnv(root)

// publik's builder check. ensureSignedIn prints one line and exits, after a
// real GET /wallet answers, so no server starts here.
if (process.env.PUBLIK_SELF_TEST) {
  await ensureSignedIn()
}

const app = express()
app.use(express.json({ limit: '25mb' }))

const fail = (res, err) => {
  const message = err instanceof Error ? err.message : String(err)
  console.error('[ai-calorie]', message)
  if (err instanceof NeedsOwnKey) {
    return res.status(409).json({ error: message, code: 'needs_own_key' })
  }
  if (err instanceof PaymentRequired) {
    return res.status(402).json({
      error: message,
      code: 'payment_required',
      // The page the app shows in its own window; the browser is a last resort.
      insideUrl: err.insideUrl,
      topUpUrl: err.topUpUrl,
      why: err.why,
      features: err.features,
    })
  }
  res.status(500).json({ error: message })
}

/* ------------------------------------------------------------------ *
 * Sign in with publik
 *
 * The module's gate drives this; the front end draws it. The server
 * listens first so the page can load, then ensureSignedIn() runs and
 * nothing of the app's own is served until it resolves.
 * ------------------------------------------------------------------ */

let gate = { signedIn: false, screen: null, embedUrl: null }
let pendingAction = null
let pendingSignIn = null

const webGateUI = {
  show(screen) {
    return new Promise((resolve) => {
      gate = { ...gate, screen, embedUrl: null }
      pendingAction = resolve
    })
  },
  // The sign-in runs inside the app, in the page's own frame: no browser opens.
  signIn(embedUrl) {
    return new Promise((resolve) => {
      gate = { ...gate, embedUrl }
      pendingSignIn = resolve
    })
  },
}

app.get('/api/gate', (_req, res) => res.json(gate))

app.post('/api/gate/action', (req, res) => {
  const resolve = pendingAction
  pendingAction = null
  if (resolve) resolve(req.body?.action ?? 'retry')
  res.json({ ok: true })
})

app.post('/api/gate/signed-in', (req, res) => {
  const resolve = pendingSignIn
  pendingSignIn = null
  if (resolve) resolve(req.body?.result === 'closed' ? 'closed' : 'done')
  res.json({ ok: true })
})

// Nothing the app owns is served before the gate resolves.
app.use('/api', (req, res, next) => {
  if (gate.signedIn || req.path === '/status' || req.path.startsWith('/gate')) return next()
  res.status(503).json({ error: 'Signing in with publik.', code: 'gate' })
})

/* ------------------------------------------------------------------ */

app.get('/api/status', (_req, res) =>
  res.json({
    app: APP_SLUG,
    version: APP_VERSION,
    aiProvider: providerName(),
    signedIn: gate.signedIn,
    dataFile: store.path,
  }),
)

/** What the account has left, as a percentage. Never an amount. */
app.get('/api/ai', async (_req, res) => {
  const c = readCredential()
  if (!c) return res.json({ provider: providerName(), wallet: null })
  try {
    const { wallet } = await readWallet(c.key)
    res.json({
      provider: providerName(),
      choice: c.choice ?? null,
      wallet: wallet
        ? {
            claimState: wallet.claim_state,
            handle: wallet.account?.handle ?? null,
            plan: wallet.plan,
            remainingPercent: wallet.remaining_percent ?? null,
            prepaidRemainingPercent: wallet.prepaid_remaining_percent ?? null,
            embedUrl: wallet.embed_url ?? null,
          }
        : null,
    })
  } catch {
    res.json({ provider: providerName(), choice: c.choice ?? null, wallet: null })
  }
})

/** The Settings switch between publik and the person's own key. */
app.post('/api/ai/choice', (req, res) => {
  const choice = req.body?.choice
  if (choice !== 'publik' && choice !== 'own_key' && choice !== null) {
    return res.status(400).json({ error: 'choice must be publik, own_key or null' })
  }
  setChoice(choice)
  res.json({ provider: providerName(), choice })
})

app.get('/api/data', (_req, res) => res.json(store.all()))

app.patch('/api/data', (req, res) => {
  const allowed = {}
  for (const key of ['profile', 'settings']) {
    if (key in req.body) allowed[key] = req.body[key]
  }
  res.json(store.patch(allowed))
})

app.post('/api/entries', (req, res) => res.json(store.addEntry(req.body)))

app.patch('/api/entries/:id', (req, res) => {
  const updated = store.updateEntry(req.params.id, req.body)
  if (!updated) return res.status(404).json({ error: 'no such entry' })
  res.json(updated)
})

app.delete('/api/entries/:id', (req, res) =>
  res.json({ removed: store.removeEntry(req.params.id) }),
)

app.post('/api/weights', (req, res) => res.json(store.addWeight(req.body)))

app.post('/api/reset', (_req, res) => {
  store.reset()
  res.json({ ok: true })
})

app.post('/api/analyze', async (req, res) => {
  try {
    const { image, mimeType, note, description, mode } = req.body || {}
    if (image) {
      const base64 = String(image).replace(/^data:[^;]+;base64,/, '')
      const type = mimeType || 'image/jpeg'
      res.json(
        mode === 'label'
          ? await analyzeLabel({ base64, mimeType: type })
          : await analyzeImage({ base64, mimeType: type, note }),
      )
    } else if (description) {
      res.json(await analyzeText({ description }))
    } else {
      res.status(400).json({ error: 'send either an image or a description' })
    }
  } catch (err) {
    fail(res, err)
  }
})

app.post('/api/barcode', async (req, res) => {
  try {
    const code = req.body?.code
    if (!code) return res.status(400).json({ error: 'a barcode is required' })
    res.json(await lookupBarcode(code))
  } catch (err) {
    if (err instanceof NotFound) return res.status(404).json({ error: err.message })
    fail(res, err)
  }
})

app.post('/api/refine', async (req, res) => {
  try {
    const { entry, instruction } = req.body || {}
    if (!entry || !instruction) {
      return res.status(400).json({ error: 'entry and instruction are both required' })
    }
    res.json(await refine({ entry, instruction }))
  } catch (err) {
    fail(res, err)
  }
})

// Serve the built front end. `npm start` builds it first (see prestart), so a
// missing dist means someone started the server directly; say so plainly rather
// than answering 404 for every page.
const dist = join(root, 'dist')
const built = existsSync(join(dist, 'index.html'))
if (built) {
  app.use(express.static(dist))
  app.get('*', (_req, res) => res.sendFile(join(dist, 'index.html')))
} else {
  console.error('[ai-calorie] dist/ is missing — run "npm run build" first, or start with "npm start".')
  app.get('*', (_req, res) =>
    res
      .status(503)
      .type('text/plain')
      .send(
        'AI Calorie has not been built yet.\n\nRun:\n\n  npm install\n  npm start\n\n' +
          'in the project folder, then reload this page.',
      ),
  )
}

const port = Number(process.env.PORT || 4273)
app.listen(port, async () => {
  console.log(`${APP_SLUG} ${APP_VERSION} - http://localhost:${port}`)
  console.log('Open that address and sign in with publik to start.')
  // The gate, on the start-up path: the app's own screens wait for it.
  await ensureSignedIn(webGateUI)
  gate = { signedIn: true, screen: null, embedUrl: null }
  console.log(`Signed in. (ai: ${providerName()})`)
})
