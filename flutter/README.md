# PICOCEO Agent: Flutter and native Android client

A customer-facing AI employee for a PicoCEO company: a **reception** tablet or a
**restaurant orders** phone. It talks to people with **Firebase AI Logic hybrid
inference**: Gemini Nano on the device when available, and Gemini in the cloud
otherwise. It reports leads, visits, orders and hand-offs to the company over the
protocol in [`../docs/PROTOCOL.md`](../docs/PROTOCOL.md).

## How hybrid inference is wired

The Flutter `firebase_ai` package has no on-device mode, so on **Android** the
hybrid path is native Kotlin:

| Layer | File |
|---|---|
| Native Firebase AI Logic (`firebase-ai` 18.2.0 + `firebase-ai-ondevice` 16.0.0-beta08) | `android/app/src/main/kotlin/com/picoceo/agent/HybridAiPlugin.kt` |
| `MethodChannel("picoceo/hybrid_ai")`: `status`, `generate` | same |
| `EventChannel("picoceo/hybrid_ai/download")`: download progress | same |
| Dart interface `HybridAi` | `lib/src/ai/hybrid_ai.dart` |
| Android → channel | `lib/src/ai/android_hybrid_ai.dart` |
| iOS / web → `firebase_ai` cloud only (`useLimitedUseAppCheckTokens: true`), labelled `in_cloud` | `lib/src/ai/cloud_hybrid_ai.dart` |
| Deterministic offline `MockAi` (Settings toggle, or automatic when Firebase fails) | `lib/src/ai/mock_ai.dart` |

Native call:

```kotlin
Firebase.ai(backend = GenerativeBackend.googleAI()).generativeModel(
    modelName = "gemini-3.5-flash-lite",
    generationConfig = generationConfig { responseMimeType = "application/json"; responseSchema = schema },
    onDeviceConfig = OnDeviceConfig(mode = InferenceMode.PREFER_ON_DEVICE),   // ONLY_ON_DEVICE when privacy = on_device_only
)
// response.inferenceSource → ON_DEVICE / IN_CLOUD → the badge on every reply
FirebaseAIOnDevice.checkStatus()   // UNAVAILABLE / DOWNLOADABLE / DOWNLOADING / AVAILABLE
FirebaseAIOnDevice.download()      // Flow<DownloadStatus>; the app never downloads automatically
```

* Every call is **single-turn**. The client folds the last turns of the
  conversation into the prompt and keeps the whole request under about 3,500
  tokens (`lib/src/ai/prompts.dart`).
* Output is constrained JSON that uses the shared schemas in PROTOCOL.md. If the
  on-device model rejects the schema, the native layer retries without it, using
  JSON that the prompt asks for. Dart then extracts and repairs the JSON
  (`lib/src/ai/json_repair.dart`).
* When the on-device model returns BUSY, hits its quota or is not available
  under `PREFER_ON_DEVICE`, the call is retried in the cloud. Under
  `on_device_only` privacy, the app never uses the cloud.
* App Check is installed natively before the first AI call. Debug builds use
  `DebugAppCheckProviderFactory` and release builds use Play Integrity.

## Firebase setup (owner)

`lib/firebase_options.dart` reuses the `pico-ceo` project values from
`flutter_app/`. **Its Android `appId` currently belongs to `com.picoceo.app`.** To
use real inference:

1. In the Firebase console (project `pico-ceo`), add an Android app with the
   package **`com.picoceo.agent`**. Add its SHA-1 and SHA-256: run
   `cd android && ./gradlew signingReport`.
2. Replace `DefaultFirebaseOptions.android.appId` with the new app ID. You can
   also run `flutterfire configure`. Do the same for iOS (`com.picoceo.agent`)
   and web if you need them.
3. Enable **Firebase AI Logic** (Gemini Developer API) and **App Check**:
   * Debug builds print a debug token to logcat (`DebugAppCheckProvider`).
     Register it under App Check → Apps → Manage debug tokens.
   * Release builds use Play Integrity. Link the app to the Play Console.
4. Use a device that supports on-device Gemini Nano (AICore). Open
   Settings → AI → **Download on-device model**.

If Firebase initialisation fails, the app still launches. It shows a banner and
runs on the mock AI.

## Features

* **Pairing:** scan the console QR code (`mobile_scanner`), or paste
  `…/#pair=<token>&api=<origin>` or a bare `pca1.…` token. The app claims the
  pairing with `POST {api}/api/agent/v1/claim` and saves the result in
  shared_preferences. You can unpair in Settings.
* **Demo mode** when unpaired: built-in "Lantern Café" reception and "Saigon
  Street Kitchen" orders agents. Reports stay on the device, and a hand-off gets
  a simulated team reply.
* **Reception:** greeting, voice in (`speech_to_text`), voice out
  (`flutter_tts`) and a typing fallback. The model's lead and visit intents
  become `lead` and `visit` events. A hand-off sends a `handoff` event, the app
  polls the inbox every 4 s, and it speaks the company's reply. Inbox `task`
  items appear as banners that can be announced. The layout is
  landscape-friendly.
* **Orders:** an ordering chat grounded in the menu, with a live cart. Items
  not on the menu are rejected and canonicalised (`lib/src/orders/cart.dart`).
  You can also add items with menu chips or change quantities with +/-.
  **Confirm** sends an `order` event and shows "Sent to the kitchen".
* **Secretary:** shown as unsupported on mobile, because it is web-only.
* **Protocol client** (`lib/src/protocol/`): claim, config, events and inbox.
  The outbox persists across restarts, retries with exponential backoff, keeps
  idempotent UUIDs and sends batches of 20 or fewer. The client also keeps an
  inbox cursor, sends the `on_device=1|0` flag and shows whether it is online.
* Material 3 with light and dark themes and larger kiosk type. Every agent reply
  carries a badge with its source and latency, and there is a model status and
  download card.

## Build and test

```bash
flutter pub get
flutter analyze
flutter test
flutter build apk --debug
```

Toolchain pinned to match the other Android projects on this machine: AGP 9.0.1,
Kotlin 2.3.20, Gradle 9.1.0, NDK 28.2, minSdk 26.
