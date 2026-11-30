# PICOCEO Agent ⇄ Company protocol (v1)

A **PICOCEO Agent** is a customer-facing employee that runs on a device — a
reception tablet, a meeting-secretary web app, a phone that takes restaurant
orders. It talks to *people* with Firebase AI Logic (on-device Gemini Nano when
available, Gemini in the cloud otherwise) and reports to the company that runs
on PicoCEO Cloud. The company can answer it and give it work.

```
 customer ─► Agent device ──HTTPS──► PicoCEO Cloud control plane ──VPC──► company container (daemon)
             (Firebase AI Logic       /api/agent/v1/*                      /agent-bridge
              hybrid inference)       verifies the device token            agents, devices, inbox,
                                      (stateless HMAC), routes by company  events → roles & cards
```

## Tokens (stateless at the control plane)

Both tokens are minted by the **company daemon** and signed with the company's
own IPC token `K = ipcauth.TokenFor(root, companyID)`, which the control plane
can recompute. The control plane keeps no agent state.

```
token   = "pca1." + base64url(payload_json) + "." + hex(HMAC_SHA256(K, "pcagent1|" + base64url(payload_json)))
pairing payload = {"t":"pair","c":<companyID>,"a":"<agentID>","n":"<nonce>","exp":<unix seconds>}   (15 min)
device  payload = {"t":"dev", "c":<companyID>,"a":"<agentID>","d":"<deviceID>"}
```

The daemon also checks on every call that the agent is active and the device is
not revoked, so revoking in the console takes effect immediately. A pairing
nonce can be claimed once.

## Pairing

The owner creates an agent in the PicoCEO console (Simple mode → Agents → New
agent). The console shows a QR code and a link:

```
<AGENT_APP_URL>/#pair=<pairing token>&api=<control plane origin>
```

The device opens the link (or scans the QR, or pastes the token) and claims it.

## Endpoints (control plane, CORS-enabled, JSON)

All calls after `claim` send `Authorization: Bearer <device token>`.

### `POST /api/agent/v1/claim`
```json
{ "pair_token": "pca1....", "device_name": "Lobby tablet", "platform": "web|android|ios" }
```
→ `200 { "device_token": "pca1....", "agent": <AgentConfig> }`
`401` bad/expired token · `409` already claimed · `410` agent deleted · `503` company container not running.

### `GET /api/agent/v1/config`
→ `200 <AgentConfig>`

### `POST /api/agent/v1/events`
```json
{ "events": [ <Event>, ... ] }        // ≤ 20 per call
```
→ `200 { "accepted": 2 }` — idempotent by `Event.id` (the device may retry).

### `GET /api/agent/v1/inbox?after=<seq>&on_device=<0|1>`
Long-poll friendly (returns immediately; poll every 3–5 s while a handoff is open,
every 30 s otherwise). Also records `last_seen` and whether the device has an
on-device model, shown in the console.
→ `200 { "items": [ <InboxItem>, ... ], "seq": <latest seq> }`

## Types

```ts
type AgentConfig = {
  id: string; name: string;
  kind: "reception" | "secretary" | "orders";
  company: { name: string };
  reports_to: string;          // PicoCEO role that owns this agent's work, e.g. "Customer Support"
  persona: string;             // how it should speak
  greeting: string;            // first line it says
  knowledge: string;           // facts it may use (≤ 6000 chars): hours, address, FAQ, policies
  menu: { name: string; price: string; desc?: string }[];   // kind=orders
  language: string;            // BCP-47, e.g. "en-US", "vi-VN"
  privacy: "on_device_only" | "prefer_on_device";           // on_device_only: never send conversation text to the cloud model
  face: Face;                  // how the agent looks in voice mode (set in the console)
};

type Face = {
  style: "friendly" | "orb" | "robot" | "minimal" | "photo";  // built-in animated faces, or "photo"
  color: string;               // accent, "#rrggbb"
  image?: string;              // style=photo only: data:image/(png|jpeg|webp|gif);base64,… (≤ 200 KB) or https:// URL
};
// Devices normalize defensively: an unknown style or bad color falls back to
// { style: "friendly", color: "#2dd4bf" }, and "photo" without a valid image
// falls back to "friendly".

type Event = {
  id: string;                  // client-generated uuid (dedup)
  kind: "lead" | "order" | "minutes" | "visit" | "handoff" | "note";
  session: string;             // client conversation/meeting id
  text: string;                // human-readable summary (what a manager would read)
  data?: object;               // structured payload, see below
  at: string;                  // RFC3339
  inference?: "on_device" | "in_cloud";
};
// data by kind:
//  lead:    { name, contact, need }
//  order:   { items: [{ name, qty, notes? }], total?, table?, customer? }
//  minutes: { title, summary, decisions: string[], action_items: [{ owner, task, due? }] }
//  visit:   { visitor, host?, purpose }
//  handoff: { question }      — the agent cannot answer; the company replies via the inbox
//  note:    {}

type InboxItem = {
  seq: number;
  kind: "reply" | "task" | "config";  // reply: answer to a handoff (has session); task: proactive instruction;
                                      // config: the company edited the agent — re-fetch GET /config
                                      // (a face change is applied in place, without ending the conversation)
  session?: string;
  text: string;
  at: string;
};
```

## What the company does with events

| Event | In the company |
|---|---|
| `handoff` | Goes through the Customer Support pipeline (company knowledge, guardrails, human takeover in the Inbox). The reply lands in the agent's inbox as `reply` for that `session`. |
| `lead`, `order`, `visit`, `minutes`, `note` | Posted as a card in the `reports_to` role's thread in Simple mode, so the owner and the role see it and can act on it. |
| Owner → agent | "Send instruction" on the agent's card or page queues a `task` in the inbox (proactive work: "greet Anna from Acme at 3 pm and offer coffee"). |

## Model output schemas (shared by the web and Flutter clients)

Every model call is **single-turn** (on-device models do not support chat):
the client folds the last turns of the conversation into the prompt and keeps
the whole request under ~3500 tokens. Output is constrained JSON on both paths
(`responseConstraint` on-device, `responseSchema`/`responseJsonSchema` in the cloud).

```ts
// reception — one turn with a visitor
{ reply: string,
  intent: "answer" | "smalltalk" | "lead" | "visit" | "handoff",
  lead?:  { name: string, contact: string, need: string },
  visit?: { visitor: string, host: string, purpose: string } }

// orders — one turn with a diner/caller; the cart is the full current cart
{ reply: string,
  intent: "ordering" | "question" | "confirm" | "handoff",
  cart: { name: string, qty: number, notes: string }[],
  table: string }

// secretary — rolling notes for a transcript chunk, then the final minutes
{ title: string, summary: string, decisions: string[],
  action_items: { owner: string, task: string, due: string }[] }
```

Rules the prompts enforce: answer only from `knowledge`/`menu`; when unsure,
`intent:"handoff"` with a polite holding reply ("Let me check with the team");
cart items must be names from the menu; never invent prices.

## Container endpoint (inside the fleet, not public)

`POST /agent-bridge?token=<company IPC token>` with
`{ "op": "claim|config|events|inbox", "agent_id", "device_id", "nonce", "body": {...} }`.
The control plane forwards only after verifying the device or pairing token.
