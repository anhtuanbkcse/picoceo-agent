# PICOCEO Agent — design and feasibility

## The idea in one line

Until now PicoCEO was one-directional: the owner (the "CEO") gives goals to AI
roles. **PICOCEO Agent turns a role into an employee that faces customers** —
on a front-desk tablet, a restaurant phone, or in a meeting. The employee works
with *people*, on the device in front of them, with **Firebase AI Logic hybrid
inference**: Gemini Nano on the device when it has one, Gemini in the cloud
when it doesn't. What it learns (a lead, an order, meeting minutes, a question
it can't answer) flows back to the company, where the owner and the AI roles act
on it — and the company can talk back to the device.

## Why hybrid is the point, not a feature

| Agent | Why on-device | Why cloud fallback |
|---|---|---|
| Front-desk tablet | Always on, a model call per visitor sentence: free and instant on-device. Visitors' names and reasons stay on the tablet. | Cheap tablets without Gemini Nano still work. |
| Meeting secretary | A meeting transcript is the most confidential text a company has. With "keep on device", it never reaches a cloud model. | Long meetings: rolling notes are chunked to fit; cloud only when allowed. |
| Order phone | Restaurants have bad Wi-Fi at peak hours; ordering keeps working offline, orders queue and sync. | Older phones. |

The owner chooses per agent: **prefer on-device** or **on-device only**
(privacy). Every answer shows where it ran (`on-device` / `cloud`) and how long
it took, both on the device and on the card the company receives.

## Platforms

| Platform | Hybrid path | Status |
|---|---|---|
| Web (Chrome) — all three agents | Firebase JS SDK `InferenceMode.PREFER_ON_DEVICE` / `ONLY_ON_DEVICE`, Gemini Nano via the Prompt API | Primary platform |
| Android — front desk + orders | **Native Kotlin**: `firebase-ai` + `firebase-ai-ondevice` (`OnDeviceConfig`, `FirebaseAIOnDevice.checkStatus/download`), bridged to Flutter by a platform channel, because the Flutter `firebase_ai` package has no on-device mode | Built; needs a Gemini Nano device to show on-device |
| iOS | Flutter → `firebase_ai` cloud only today; Firebase's Swift `HybridModel(primary: SystemLanguageModel, secondary: gemini)` is the next step (needs a Mac to build) | Cloud |

Facts that shaped the design (Firebase docs, Nov 2026):
- On-device supports **single-turn** generation only (no chat) → every turn is a
  single prompt with the recent conversation folded in, kept under ~3500 tokens.
- On-device supports **structured output** → all three agents answer in a JSON
  schema (reply + intent + lead/visit/cart/minutes), identical on both paths.
- Web on-device has no audio input → speech is transcribed by the browser's
  speech recognition, then the text goes to the model. Android: platform speech.
- App Check is enforced for Firebase AI Logic (reCAPTCHA Enterprise on web,
  Play Integrity on Android; debug providers in development).

## How an agent connects to its company (PicoCEO Cloud)

Pairing, not accounts: the device never signs in as the owner.

1. In the PicoCEO console (Simple mode → **Agents → New**) the owner creates the
   agent: kind, name, which role it reports to, what it knows, its menu, privacy.
2. **Pair a device** shows a QR code / link valid once for 15 minutes. The device
   scans it and receives a device token.
3. Tokens are signed by the company's own container with its per-company IPC
   key. The public relay (`/api/agent/v1/*` on the control plane) recomputes the
   key, verifies the token, finds the company's container and forwards the call.
   **The relay stores nothing**; the container re-verifies and owns all state, so
   unpairing or deleting takes effect on the device's next call.
4. The device sends **events** and polls an **inbox** (see PROTOCOL.md).

What the company does with them:
- Each agent has **its own thread** in Simple mode. Events become **cards**:
  *New lead* (Hand to Sales/Support), *New order* (Confirm to customer — the
  message is spoken/shown on the device), *Meeting minutes* (Hand to a role to
  follow up on the action items), *Visitor arrived*, *A customer needs an
  answer* (type an answer → the device says it).
- A question the agent can't answer also goes through the **Customer Support
  pipeline**: company knowledge (RAG), guardrails (no refunds/pricing/legal
  promises), copilot/autopilot and human takeover. If Customer Support can
  answer, the reply goes straight back to the waiting customer.
- **Proactive work**: whatever the owner types in the agent's thread is sent to
  the device as an instruction ("Anna from Acme arrives at 3 pm — greet her and
  offer coffee"); the agent acts on it when it's relevant.
- "Hand to <role>" starts a goal that role leads, with its teammates and tools
  (email, social, the company browser) — the existing PicoCEO orchestration.

```
customer ⇄ Agent device ──events──► relay ──► company container ──► cards in the agent's thread
                ▲                                     │                   │ owner: confirm / answer / hand to role
                └───────── inbox (replies, tasks) ◄───┴── Customer Support pipeline, roles
```

## Fit with the judging criteria

| Criterion | What we show |
|---|---|
| Technological implementation | Hybrid inference on Web and **native Android** (on-device SDK + download flow), structured output on both paths, privacy mode with `ONLY_ON_DEVICE`, inference source per answer, App Check, offline outbox. |
| Design | A complete loop, not a demo prompt: pair → serve customers → company receives cards → owner/role answers → device speaks the answer. |
| Potential impact | Small businesses (cafés, clinics, restaurants, agencies) get a receptionist, a waiter and a secretary on hardware they already own, with no per-message cloud bill and no customer data leaving the counter. |
| Quality of the idea | On-device AI as an *employee that represents the company*, managed from the same place as the company's AI roles; hybrid chosen per agent by privacy policy. |

## Feasibility (deadline Dec 1, 2026 05:00 GMT+7)

| Piece | Risk | Mitigation |
|---|---|---|
| Web hybrid (Chrome + Gemini Nano) | Low — same SDK as the existing Front Desk entry | `?ai=mock` mode for recording/judging on machines without Nano |
| Android native on-device | Medium — `firebase-ai-ondevice` is beta; Gemini Nano only on supported devices | Compiles against the real SDK; falls back to cloud; status/download UI |
| Company connection | Low — reuses the fleet relay pattern and the CS pipeline; unit + integration tests | Mock company server for the demo when staging is down |
| Demo video (≤ 3 min) | Must show on-device | Record on Chrome with Gemini Nano; show the badge switching to cloud |
| Public repo + license | The `picoceo-hybrid` repo is ready to receive this folder | Apache-2.0 |
| Deploying the relay/console | Needs the owner's approval (production rules) | Demo works against the mock company if not deployed |

## Out of scope for the deadline
- iOS on-device (Swift `HybridModel`) — documented next step.
- Real-time voice (Gemini Live) on the device; today: speech-to-text → model → TTS.
- Agent analytics (visitors per day, conversion) — the events table already stores the data.
