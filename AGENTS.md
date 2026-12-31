# AI Calorie — notes for agents

A local web app: an Express server (`server/`) serves a built React front end
(`src/` → `dist/`) and holds the AI and lookup calls. User data lives in
`~/.ai-calorie/data.json`. `npm start` builds the front end if `dist/` is missing (prestart hook), then
serves it. `npm run build` on its own still works.

Nutrition numbers come from three places, and only one of them costs anything:

- **Barcodes** → Open Food Facts (`server/offapi.mjs`). Open data, no key. Free.
- **Nutrition panels** → OCR in the browser (`src/ocr.ts`, `src/labelParse.ts`).
  Nothing is uploaded. Free. Falls back to the AI read when too little is legible.
- **Meal photos and descriptions** → a vision model (`server/ai.mjs`). Paid.

## publik API
- Base URL: https://publikhq.com/api/v1 (OpenAI Chat Completions, Responses, Anthropic Messages)
- Models: publik-fast, publik-balanced, publik-smart or a vendor/model name from GET /models; never a bare model name
- Sign in with publik: the publik module's gate runs at start-up, before the first screen; it also sends usage telemetry. The sign-in runs inside the app (embed_url), never in a browser
- Key: per-install `pk_` from POST /installs, stored at the publik credential path; env PUBLIK_API_KEY / PUBLIK_API_BASE_URL override
- App token: publik-app-token.txt (public by design, committed) or PUBLIK_APP_TOKEN
- 402: show error.message; Get a plan shows error.plan_embed_url (else error.embed_url) inside the app; error.top_up_url only for a command-line app or when neither is there
- Show use: GET /wallet used_percent or prepaid_remaining_percent, never money
- Never print or log a key
- Docs: https://publikhq.com/llms.txt, https://publikhq.com/developers, https://publikhq.com/skills/api.md

## How this app wires it
- `server/publik.ts` is the reference module, verbatim but for APP_SLUG / APP_VERSION. `npm run build:module` transpiles it to `server/publik.gen.mjs` (gitignored); the scan reads the .ts.
- The gate: `server/index.mjs` listens first so the page can load, then awaits `ensureSignedIn(webGateUI)`. Until it resolves every /api route but /status and /gate answers 503, and `src/components/PublikGate.tsx` draws the screens and runs the sign-in through https://publikhq.com/embed.js.
- The bug button: `src/publik-report.js` (keep that file name; the scan reads it), mounted into `.publik-slot` so it sits at the top right of the app's own column, on the gate too. `errors: false` — this app holds what people eat and weigh, so no system error text rides along.
