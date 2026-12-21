# Voxa — architecture

Offline voice assistant for rooted LG webOS TVs (webOS 22–26 / 2022–2026).
Zero network requests at runtime; the Vosk model is downloaded once at setup
from GitHub Releases and lives entirely on the TV.

## Repo layout

```
voxa/
  setup/                # Voxa Setup companion app (com.vincedql.voxa.setup)
    appinfo.json        # webOS manifest
    index.html          # language/model picker + downloader UI
    css/setup.css       # TV-optimized dark theme
    js/setup.js         # download orchestration + SSAP launch client
    icon.png
  voxa/                 # main voice assistant app (com.vincedql.voxa)
    appinfo.json        # webOS manifest (requiredACG: [])
    index.html          # Gemini-style orb overlay
    css/voice-overlay.css
    js/main.js          # orchestrator (SSAP, auto-mute, parse→confirm→execute)
    js/ssap-client.js   # ws://127.0.0.1:3000 client with client-key in localStorage
    js/intent-parser.js # Fuse.js app resolver + command parsing
    js/voice-worker.js  # mic → 16 kHz Int16 PCM resampler worker
    js/voice-worker-bridge.js # getUserMedia + Vosk KaldiRecognizer driver
    js/voice-sound.js   # Web Audio SFX
    js/voice-overlay.js # overlay state machine + key handling
    vendor/vosk.js      # vosk-browser v0.0.8 (WASM embedded as base64, no .wasm file)
    vendor/fuse.basic.min.js # Fuse.js v6.6.2
    assets/model/<lang>/   # downloaded Vosk model (NOT in the repo)
    icon.png
  scripts/
    download-model.sh   # TV-side aria2c / filemanager2 downloader
  docs/
    ARCHITECTURE.md
    TROUBLESHOOTING.md
    INPUT_HOOK_SETUP.md
  .github/workflows/release.yml
  README.md
```

## Core constraints (from spec)

| Constraint | How it's met |
|---|---|
| Fully offline runtime | No network calls after install; Vosk runs in-browser via WASM |
| Models downloaded at install time | `scripts/download-model.sh` over SSH/Entware, or via Voxa Setup UI |
| No Luna / PalmServiceBridge | Only `ws://127.0.0.1:3000` SSAP + `client-key` in `localStorage` |
| Active heap < 100 MB | vosk-browser v0.0.8, small model, immediate buffer drop after post |
| Lightweight `.ipk` | Model not bundled; app shell ~100 KB |
| Default model | `vosk-model-small-en-us-0.15` (~68 MB) |
| Overlay fade-in < 200 ms | CSS `voxa-fadein` keyframe, 250 ms |
| Zero wake word | Mic opens on launch; no hotword detection |

## SSAP (webOS service protocol)

The app connects to `ws://127.0.0.1:3000` with subprotocol `luna-websocket`,
sends a `register` handshake, and stores the returned `client-key` in
`localStorage` under `voxa.clientKey`. Subsequent connects are silent (no
pairing prompt on relaunch). All calls go through a serialized queue with an
8 s timeout.

Supported calls: `listLaunchPoints`, `launch`, `getMute`, `setMute`,
`getVolume`, `setVolume`, `switchInput`, `openUrl`.

## Audio pipeline

1. `navigator.mediaDevices.getUserMedia` with `echoCancellation`,
   `noiseSuppression`, `autoGainControl`, `channelCount: 1`.
2. Web Audio `ScriptProcessorNode` (webOS's older Chromium only exposes this)
   feeds 100 ms chunks to a dedicated Web Worker (`js/voice-worker.js`).
3. Worker resamples native rate → 16 kHz mono Int16 PCM and transfers
   ownership back to the main thread.
4. Vosk `KaldiRecognizer` consumes the PCM; the original buffer is dropped
   immediately after posting (no retention).
5. `AnalyserNode` drives orb RMS reactivity at a 30 fps cap.
6. SFX (open, think, confirm, cancel, error, timeout) are Web Audio synthesized
   through a shared `AudioContext` + master `GainNode` at ~30%.

## Auto-mute lifecycle

On session start: `getMute()` → if unmuted, `setMute(true)` and remember we
muted it. On session close / visibilitychange / cancel: `setMute(false)` **only**
if we muted it ourselves. A TV that was already muted is never un-muted by Voxa.

## State machine

`idle → listening → thinking → confirming → executing → idle`

- Confirmation window: 1.5 s with countdown ring.
- Back / Home / Exit cancel; OK / Mic skip the wait; D-pad ignored.
- 3 strikes max, then close. Low-confidence (< 3 chars) triggers a retry.

## webOS 22–26 support

| Version | Chromium (WebEngine) | Notes |
|---|---|---|
| 22 | ~94 | ScriptProcessorNode present, WASM OK |
| 23 | ~99 | same |
| 24 | ~109 | same |
| 25 | ~116 | tightened FS access — prefer `/opt/voxa/models` |
| 26 | ~120+ | same as 25 |

WASM compatibility verified across all: vosk-browser embeds its worker and
WASM binary as base64 data URIs inside `vosk.js`, so there is **no separate
`vosk.wasm`** to 404.

## Model storage paths

`scripts/download-model.sh` targets `/opt/voxa/models/<model-dir>/` (Entware,
writable, works on webOS 22–26). The model is not bundled in either `.ipk`.

**Cross-app config handoff:** webOS `localStorage` is scoped per app id, so
the setup app (`com.vincedql.voxa.setup`) cannot pass `voxa.lang` /
`voxa.modelPath` to the main app (`com.vincedql.voxa`) through it. Instead the
download step writes `/opt/voxa/models/voxa.json`:

```json
{"lang":"en-us","tier":"small","modelPath":"/opt/voxa/models/vosk-model-small-en-us-0.15"}
```

At startup `voice-worker-bridge.js` fetches that file over `file://` (the same
mechanism it uses to load the model — the app page itself is `file://`-served)
and mirrors it into the main app's own `localStorage`. If the file is absent
(no Setup app used), it falls back to `assets/model/<lang>/`, a model copied
into the app dir by `install.sh`.

## Size budget

- `.ipk`: under 5 MB (shell + vendors + icon only; model excluded)
- `vosk.js`: 5.8 MB (self-contained)
- `fuse.basic.min.js`: ~15 KB
- small Vosk model: ~68 MB (downloaded at setup, not in the package)
