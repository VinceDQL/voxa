# Voxa — troubleshooting

## Setup / download

### "aria2c not found" / shell service unavailable
Voxa Setup attempts `luna://com.palm.service.shell/run` first. If your TV
build doesn't expose that service, the app prints the exact `aria2c` command
to run manually over SSH (Entware):

```sh
mkdir -p /opt/voxa/models && aria2c -c -x 4 -s 4 -o vosk-model-small-en-us-0.15.zip -d /opt/voxa/models \
  https://github.com/VinceDQL/voxa/releases/download/models-v1/vosk-model-small-en-us-0.15.zip && \
  unzip -o /opt/voxa/models/vosk-model-small-en-us-0.15.zip -d /opt/voxa/models && \
  rm /opt/voxa/models/vosk-model-small-en-us-0.15.zip
```

### Fallback: filemanager2
If neither the shell service nor `aria2c` is available, open **filemanager2** on
the TV, navigate to the GitHub Release asset URL shown on screen, download it
to `/opt/voxa/models`, then unzip into that directory.

### "vosk.js failed to load" / vosk.wasm 404
vosk-browser embeds its worker and WASM binary as base64 data URIs inside
`vendor/vosk.js` — there is **no separate `vosk.wasm` file**. A 404 means the
page tried to fetch `dist/vosk.wasm` from a CDN. Use the vendored `vendor/vosk.js`
self-contained copy (already in `voxa/vendor/`).

### Microphone permission denied
webOS prompts for `audio.capture` on first launch. Grant it. If you dismissed
the prompt, re-launch Voxa Setup or the Voxa app to re-trigger it.

### Downloaded model not found at runtime
`voice-worker-bridge.js` fetches `/opt/voxa/models/voxa.json` over `file://`
(the cross-app config written by setup and by `install.sh`) and falls back to
`assets/model/<lang>/`. webOS `localStorage` is scoped per app, so the setup
app cannot pass the model path via keys — the `voxa.json` file is the handoff.
Make sure setup ran and wrote `/opt/voxa/models/voxa.json`, or run
`scripts/download-model.sh <lang> <tier>` from the TV to regenerate it.

## Runtime / voice

### Overlay doesn't appear / app closes immediately
Check that SSAP is reachable at `ws://127.0.0.1:3000`. The app auto-mutes the
TV on capture; if `getMute`/`setMute` fail silently, capture still proceeds but
the TV may stay unmuted (echo). Verify the TV isn't already muted before
blaming Voxa — Voxa never un-mutes a TV it didn't mute.

### "I didn't understand that" / low confidence
Speak clearly, keep the mic close, and avoid background noise. The recognition
allows 3 strikes before closing. Make sure the downloaded model matches the
spoken language (setup picks `en-us` by default).

### TV stays muted after closing Voxa
Voxa restores mute on `visibilitychange`, cancel, and session close. If the TV
process was killed mid-session, unmute manually with the remote or via SSAP
`setMute(false)`.

## Magic Remote mic button

The mic button is handled by **LG Input Hook** (`org.webosbrew.inputhook`), not
by Voxa itself. See `docs/INPUT_HOOK_SETUP.md` for the log-discovery procedure
to find the button's ID and the `Execute` action string that launches
`com.vincedql.voxa`.

## webOS version notes

- **webOS 22–24**: wider filesystem access; `/mnt/USB/...` works if a USB stick
  is mounted.
- **webOS 25–26**: tightened FS access; prefer `/opt/voxa/models` (Entware).
  Some builds restrict `luna://com.palm.service.shell/run`; use the manual
  `aria2c` fallback.
