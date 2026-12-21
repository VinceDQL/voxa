# Voxa — Offline Voice Assistant for Rooted LG webOS TVs

Voxa is a lightning-fast, fully offline voice assistant for rooted LG webOS TVs. It opens when the Magic Remote Microphone button is pressed, listens immediately without a wake word, transcribes speech locally using Vosk WebAssembly, resolves vague and chained voice commands using fuzzy matching (Fuse.js) with modded app prioritization, and executes actions through the local SSAP WebSocket (`ws://127.0.0.1:3000`).

---

## 1. Key Features & Architecture

- **100% Offline Runtime:** Zero network requests at runtime. All speech models are downloaded at install time.
- **Local Speech Recognition:** Powered by Vosk WebAssembly (`vosk-browser` v0.0.8, embedding both the worker and WASM binary as base64 data URIs).
- **Zero Wake Word:** Opens instantly and listens on launch.
- **Smart Intent Parser & Fuzzy Matching:** Automatically discovers all installed apps via SSAP `listLaunchPoints`. Matches vague names (e.g. "play youtube" → YouTube) using Fuse.js with modded app boost (+100 score) and usage-frequency tie-breaking.
- **Chained Commands:** Supports multi-intent commands like *"open youtube and search lofi"*.
- **Auto-Mute Lifecycle:** Automatically mutes TV audio during voice capture (storing baseline state to avoid unmuting a user who had explicitly muted) and unmutes upon completion or cancellation.
- **Gemini-Style Orb UI:** 5 blurred radial-gradient blobs with screen blend mode, smooth hue-rotate animation, and AnalyserNode RMS audio reactivity at 30 fps max.
- **Pure Vanilla JS & CSS:** No bloated frameworks.

---

## 2. Installation

### Prerequisites
- A rooted LG webOS TV with Developer Mode enabled.
- SSH access (`root@<tv-ip>`).

### Quick Install Script
Run the interactive installation script from your terminal:

```powershell
sh install.sh <tv-ip>
```

The script will prompt you to:
1. Select your preferred offline speech model language (English, French, German, Spanish, Italian — note: Filipino is excluded due to lack of standard Vosk small model support).
2. Choose storage location (internal TV storage or USB drive with bind-mount).
3. Push and install the `.ipk` package.
4. Download and unpack the Vosk speech model directly on the TV.

---

## 3. Remapping the Magic Remote Microphone Button

To bind the Magic Remote Mic button to launch Voxa, run this command over SSH:

```powershell
ssh root@<tv-ip> "luna-send -n 1 luna://com.webos.service.audio/micButton '{\"appId\":\"com.vincedql.voxa\"}'"
```

---

## 4. First-Run Pairing & Usage Notes

- **First-Run Pairing:** On the very first launch, the TV will display an SSAP pairing prompt asking to allow Voxa. Accept it using the Magic Remote. Voxa stores the returned `clientKey` in `localStorage` so subsequent launches are completely silent and instantaneous.
- **Overlay & In-App Limitation:** As a webOS web application, Voxa displays its visual overlay when launched. When executing actions that open full-screen apps (like Netflix or YouTube), webOS manages app lifecycle transitions natively.
- **Built-in Microphone Requirement:** Requires an LG Magic Remote equipped with a built-in microphone and proper audio capture permissions (`audio.capture`).
- **100 Hz Cancel Race Window:** Pressing **Back**, **Home**, or **Exit** instantly cancels any active voice session with zero side effects. Pressing **OK** or **Mic** during the 1.5-second confirmation window immediately skips the wait.

---

## 5. Size & Resource Honesty

- **App Package Size:** The standalone `.ipk` is lightweight (~60 KB excluding models).
- **Vendor Libraries:** `vosk.js` is ~5.8 MB (due to self-contained base64 WASM/worker embedding) and `fuse.basic.min.js` is ~15 KB.
- **Speech Models:** The English model (`vosk-model-small-en-us-0.15`) is **68 MB** uncompressed on disk. Other languages range from ~42 MB to ~68 MB.
- **Active Heap:** < 100 MB during speech recognition.

---

## 6. Voxa Setup (companion app)

`setup/` installs `com.vincedql.voxa.setup`, a small TV app that bootstraps the
offline voice model:

- Picks language (English, French, German, Spanish, Italian) and model size
  (small ~68 MB / medium ~900–1500 MB).
- Downloads the model from GitHub Releases (`models-v1`) via Entware `aria2c`
  (filemanager2 fallback) into `/opt/voxa/models/`.
- Writes `/opt/voxa/models/voxa.json` (`{"lang","tier","modelPath"}`) — the
  cross-app config `com.vincedql.voxa` reads at runtime, since webOS
  `localStorage` is scoped per app and cannot carry settings between apps.
- Launches Voxa when the download finishes.

Install it alongside Voxa:

```sh
ares-package setup/
ares-install -d <device> com.vincedql.voxa.setup_1.0.0_all.ipk
```

Or download the model manually over SSH instead of using the Setup app:

```sh
./scripts/download-model.sh en-us small
```

## 7. Docs

- `docs/ARCHITECTURE.md` — offline runtime, SSAP, audio pipeline, auto-mute,
  state machine, webOS 22–26 support, size budget.
- `docs/TROUBLESHOOTING.md` — download failures, vosk.wasm 404, mic permission,
  model not found, TV stays muted, webOS version notes.
- `docs/INPUT_HOOK_SETUP.md` — remap the Magic Remote mic button via LG Input
  Hook (`org.webosbrew.inputhook`) to launch `com.vincedql.voxa`.

## 8. Repository layout

```
voxa/
  setup/            # Voxa Setup app (language/model picker + downloader)
    appinfo.json
    index.html
    css/setup.css
    js/setup.js     # aria2c orchestration + SSAP launch client
    icon.png
  voxa/             # main voice assistant app
    appinfo.json
    index.html
    css/voice-overlay.css
    js/main.js
    js/ssap-client.js
    js/intent-parser.js
    js/voice-worker.js
    js/voice-worker-bridge.js
    js/voice-sound.js
    js/voice-overlay.js
    vendor/vosk.js
    vendor/fuse.basic.min.js
    assets/model/<lang>/   # downloaded model (NOT in repo)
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

## 9. Packaging

The `.ipk` must stay under 5 MB. The Vosk model (~50–150 MB) is deliberately
**not** bundled — it is downloaded once at setup time from GitHub Releases.

```sh
ares-package voxa/          # main app
ares-package setup/         # setup app
```

`appinfo.json` includes `"requiredACG": []` to silence the `ares-package`
`requiredACG` warning.

## Sizes

| Item | Size |
|---|---|
| `voxa` `.ipk` | ~100 KB |
| `setup` `.ipk` | ~70 KB |
| `vosk.js` (vendored) | 5.8 MB (in app) |
| small Vosk model | ~68 MB (downloaded at setup) |
| medium Vosk model | ~900–1500 MB |

## webOS versions

Supported: 22, 23, 24, 25, 26 (2022–2026). webOS 25/26 tightened filesystem
access — use `/opt/voxa/models` (Entware) rather than USB-mounted paths.

## License

MIT. Use at your own risk on rooted TVs.
