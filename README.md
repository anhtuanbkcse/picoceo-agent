# PICOCEO Agent — customer-facing AI employees, on-device first

![PICOCEO Agent: AI employees that face your customers, on Firebase AI Logic hybrid inference](docs/media/banner-1920x1080.jpg)

**#BuildHybridAI 2026 entry.** [PicoCEO](https://picoceo.com) runs a small company with AI
roles. PICOCEO Agent gives that company **employees that face customers**: a front-desk
tablet, a phone that takes restaurant orders, a secretary that sits in your meetings.
They talk to people with **Firebase AI Logic hybrid inference** — Gemini Nano on the
device when it has one, Gemini in the cloud when it doesn't — and report to the company,
which can answer them and give them work.

| Folder | What |
|---|---|
| [`web/`](web/) | Chrome web app: front desk, order taker, meeting secretary (Firebase JS SDK, `PREFER_ON_DEVICE` / `ONLY_ON_DEVICE`) |
| [`flutter/`](flutter/) | Flutter app for tablets and phones; on Android the hybrid model is **native Kotlin** (`firebase-ai` + `firebase-ai-ondevice`) behind a platform channel, because Flutter's `firebase_ai` has no on-device mode |
| [`tools/mock-company.mjs`](tools/mock-company.mjs) | A local stand-in for a PicoCEO company, for development and demos |
| [`docs/PROTOCOL.md`](docs/PROTOCOL.md) | Device ⇄ company protocol: pairing, events, inbox, model output schemas |
| [`docs/DESIGN.md`](docs/DESIGN.md) | Why hybrid, platform choices, how it connects to PicoCEO Cloud, feasibility |

The company side runs inside PicoCEO Cloud (agents, devices, signed device tokens, events →
cards, the inbox, and a stateless public relay at `/api/agent/v1/*`), managed from the
**Agents** section of the PicoCEO console. This repo is the device side; it speaks the open
protocol in [`docs/PROTOCOL.md`](docs/PROTOCOL.md), and [`tools/mock-company.mjs`](tools/mock-company.mjs)
implements that protocol locally so everything here runs without a PicoCEO account.

**Live:** <https://picoceo-agent.web.app> (try `?demo=reception`, `?demo=orders`, `?demo=secretary`).

## Voice mode and faces

The front desk opens in **voice mode**: the agent's face fills the top of the screen and
the conversation runs as captions underneath. Tap the face (or the mic) and talk; the
face listens, thinks and speaks — its mouth follows the words — then listens again by
itself. "Chat mode" switches back to the classic chat layout.

The **company chooses the face** in the PicoCEO console (Simple mode → Agents → Edit →
Face): Friendly, Orb, Robot, Minimal, or its own photo or mascot, in any color. Paired
devices pick the change up from their inbox and redraw the face without interrupting a
conversation. In the mock company, type `face robot #f59e0b`.

![The company picks its agent's face: Friendly, Orb, Robot, Minimal, any color](docs/media/faces.png)

## Screenshots

| | |
|---|---|
| ![Front desk in voice mode](docs/media/gallery-01-front-desk.jpg) | ![Answers from Firebase AI Logic](docs/media/gallery-02-hybrid-answer.jpg) |
| ![A lead, sent to the company](docs/media/gallery-03-lead.jpg) | ![Hybrid policy](docs/media/gallery-04-hybrid-policy.jpg) |
| ![Order taker](docs/media/gallery-05-orders.jpg) | ![Meeting secretary, on-device only](docs/media/gallery-06-secretary-on-device.jpg) |
| ![Managed from the PicoCEO console](docs/media/gallery-07-console-face.jpg) | ![Part of PicoCEO](docs/media/gallery-08-picoceo.jpg) |

## Android app

A ready-to-install build is in [`releases/`](releases/):
[`picoceo-agent-0.1.0-android.apk`](releases/picoceo-agent-0.1.0-android.apk) (Android 8.0+,
universal, sideload; SHA-256 in the `.sha256` file next to it). It is signed with a
development key, so Android asks you to allow installs from your browser or file manager.

Open it and pick a demo agent, or pair it with a PicoCEO company by scanning the QR code
from the console. On devices with Gemini Nano (AICore) the hybrid model runs on the device
through the native `firebase-ai-ondevice` bridge; elsewhere it uses Gemini in the cloud.
Build it yourself with `cd flutter && flutter build apk --release`.

## Try it in two minutes (no Firebase needed)

```bash
node tools/mock-company.mjs          # serves web/ and a mock company; prints pairing links
```
Open a printed link in Chrome. Add `?ai=mock` to run without a model, or create
`web/firebase-config.js` from the example to use Firebase AI Logic (Gemini Nano on Chrome
with the Prompt API, cloud otherwise). Each answer shows where it ran.

## Tests

```bash
node --test web/test/*.test.mjs tools/*.test.mjs     # web + mock company (44)
cd flutter && flutter test && flutter build apk --debug   # Flutter + native Android (51)
```

## Firebase setup (owner)
1. Project `pico-ceo`: enable **Firebase AI Logic** (Gemini Developer API).
2. **App Check**: reCAPTCHA Enterprise for the web app; register Android app
   `com.picoceo.agent` with its SHA-1 and Play Integrity; add debug tokens for development.
3. Web: copy `web/firebase-config.example.js` → `web/firebase-config.js`.
   Hosting: `firebase deploy --only hosting` (config in `firebase.json`).
4. Console pairing links use `AGENT_APP_URL` on the control plane (where `web/` is hosted).

## License
MIT — see [LICENSE](LICENSE).
