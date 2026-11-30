# PICOCEO Agent — web client

A customer-facing AI employee that runs in the browser: a **reception kiosk**, a
**meeting secretary**, or a **phone order-taker**. It talks to people using
**Firebase AI Logic hybrid inference**: Gemini Nano on the device when Chrome
has it, and Gemini (`gemini-3.5-flash-lite`) in the cloud when it doesn't. It
reports leads, visits, orders, minutes and handoffs to a PicoCEO company using
the protocol in [`../docs/PROTOCOL.md`](../docs/PROTOCOL.md).

Plain ES modules. There is no build step and nothing to install.

## Run it locally (whole demo, no Firebase needed)

```bash
cd picoceo-agent-client
node tools/mock-company.mjs          # serves web/ and a mock company on http://localhost:8787
```

The console prints a single-use pairing link for each agent kind (reception,
orders, secretary). Open one in Chrome. Links end in `?ai=mock`, which uses the
deterministic rule-based model, so you need no Firebase project. In the mock
company console:

- type a line and press Enter to send it as a **task** to every agent (e.g. `Greet Anna from Acme and offer coffee`);
- `pair` prints fresh links; `events` lists what the agents reported.

HTTP equivalents: `POST /mock/task {"text"}`, `GET /mock/pair`, `GET /mock/events`, `GET /mock/state`.
Handoffs are answered with a canned reply after 3 s (`--reply-ms` changes this).

**Demo mode without pairing:** open `http://localhost:8787/?ai=mock` and pick a
Pico Brew scenario. Events stay on the device (menu → Outbox), a simulated team
answers handoffs, and the menu has a "Company console" for sending tasks.

## Use real Gemini (Firebase AI Logic)

1. `cp web/firebase-config.example.js web/firebase-config.js` (this file is git-ignored) and fill in the web app of project `pico-ceo`.
2. App Check: on localhost the app sets `FIREBASE_APPCHECK_DEBUG_TOKEN`. Register the debug token it prints in the console under App Check → Manage debug tokens. Elsewhere, use a reCAPTCHA Enterprise key.
3. Open the app **without** `?ai=mock`. For on-device inference use desktop Chrome 139+ with the Prompt API. When Gemini Nano is downloadable, menu → *Download Gemini Nano* starts the download, with a progress bar.

If `firebase-config.js` is missing, the app falls back to the mock model and shows a banner saying so.

How the hybrid inference is used (`ai.js`):

- `getGenerativeModel(ai, { mode, inCloudParams, onDeviceParams })`, with `mode` = `PREFER_ON_DEVICE`, or `ONLY_ON_DEVICE` when the agent's `privacy` is `on_device_only` (conversation text never reaches the cloud).
- Structured output on both paths, from the same JSON schema: `responseConstraint` on the device and `responseJsonSchema` in the cloud. The orders schema enumerates the menu.
- On-device has no chat, so every call is single-turn: the last turns are folded into one prompt kept under ~3500 tokens (`lib/prompts.js`).
- Every answer is badged with `response.inferenceSource` and its latency. Events carry `inference: on_device | in_cloud`, and inbox polls send `on_device=1|0`.
- Secretary: rolling notes every 8 caption lines, then a map-reduce into the final minutes, with each prompt kept within budget.

## Tests

```bash
cd picoceo-agent-client
node --test          # web/test/*.test.mjs + tools/mock-company.test.mjs
```

The tests cover:

- prompt builders and token budgeting;
- JSON parse, validation and repair (truncated or fenced output);
- pairing link and token parsing;
- outbox retry, backoff and idempotency;
- transcript chunking and reduce grouping;
- cart validation against the menu, including totals;
- task time parsing and the mock model;
- an end-to-end run of `protocol.js` against the mock company.

## Files

| Path | What |
|---|---|
| `index.html`, `styles.css`, `app.js` | Shell, theming (light/dark), the three modes, the drawer (pairing, AI, outbox) |
| `ai.js` | Hybrid model wrapper (`{json, source, ms}`), device capability and download, mock provider |
| `protocol.js` | claim / config / events / inbox client, inbox poller, pairing storage |
| `speech.js` | SpeechRecognition (voice in) and speechSynthesis (voice out) |
| `lib/` | Pure logic: `prompts`, `parse`, `cart`, `transcript`, `outbox`, `pairing`, `tasks`, `demo`, `mock-ai`, `uuid` |
| `../tools/mock-company.mjs` | Mock company server (Node, no dependencies) |

Notes:

- The microphone and `crypto.randomUUID` need a secure context: use `localhost` or HTTPS. Over plain-HTTP LAN addresses, voice is unavailable (typing still works).
- uuids fall back to `getRandomValues`.
